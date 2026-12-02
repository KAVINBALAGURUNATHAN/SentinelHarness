import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { TOOLS, inferSideEffect, type ToolDef } from '../harness/tools.js';
import type { SideEffect, SideEffectOrigin, SideEffectSource } from '../types.js';
import type { JsonSchema } from '../harness/args.js';

/**
 * MCP bridge.
 *
 * Connects to an MCP server, discovers its tools, and registers each one into
 * the harness tool registry. From that point the agent can call them exactly
 * like any other tool — which means every MCP call goes through the sandbox
 * first: allowlist, per-call timeout, and call budget.
 *
 * This is the answer to "are the tools real?" — these ones are, and they are
 * governed anyway. Any MCP server works; the bundled one is just a server we
 * can ship so the demo has no external dependency.
 *
 * Nothing here is load-bearing for the rest of the runtime: if the MCP server
 * fails to start, the harness logs it and carries on.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface McpBridge {
  serverName: string;
  toolNames: string[];
  /** Tools the server itself marks, or names, as destructive. */
  dangerousToolNames: string[];
  close: () => Promise<void>;
}

/** Heuristic for tools that must never be auto-approved. */
function looksDestructive(name: string, description: string) {
  return /purge|delete|destroy|drop|wipe|erase|revoke|terminate/i.test(
    `${name} ${description}`,
  );
}

interface McpAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
}

/**
 * Side-effect class from MCP tool annotations, falling back to a name guess.
 *
 *   readOnlyHint: true                         -> read_only, declared
 *   destructiveHint: true                      -> irreversible, declared
 *   readOnlyHint: false + destructiveHint: false -> reversible, declared
 *   readOnlyHint: false, destructiveHint unset -> irreversible, inferred
 *     (the MCP spec's default for destructiveHint is true — a default is not
 *     a statement by the author, so it is marked inferred)
 *   no annotations                             -> name heuristic, inferred
 *
 * `idempotentHint` does not change the class — an idempotent write is still a
 * write — but it is kept: repeating an idempotent reversible call is harmless,
 * so the controller may retry after one.
 */
export function sideEffectFromAnnotations(
  name: string,
  description: string,
  ann: McpAnnotations | undefined,
): { sideEffect: SideEffect; source: SideEffectSource; origin: SideEffectOrigin } {
  if (ann?.readOnlyHint === true) return { sideEffect: 'read_only', source: 'declared', origin: 'mcp_annotation' };
  if (ann?.destructiveHint === true) return { sideEffect: 'irreversible', source: 'declared', origin: 'mcp_annotation' };
  if (ann?.readOnlyHint === false && ann?.destructiveHint === false)
    return { sideEffect: 'reversible', source: 'declared', origin: 'mcp_annotation' };
  if (ann?.readOnlyHint === false) return { sideEffect: 'irreversible', source: 'inferred', origin: 'mcp_default' };
  return { sideEffect: inferSideEffect(name, description), source: 'inferred', origin: 'name_heuristic' };
}

/** Unwrap MCP's content blocks into something the agent can read. */
function flatten(result: unknown): unknown {
  const content = (result as { content?: { type: string; text?: string }[] })?.content;
  if (!Array.isArray(content)) return result;
  const text = content
    .filter((c) => c.type === 'text' && typeof c.text === 'string')
    .map((c) => c.text)
    .join('\n');
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export async function connectMcpServer(opts?: {
  command?: string;
  args?: string[];
  label?: string;
  env?: Record<string, string>;
}): Promise<McpBridge | null> {
  const command = opts?.command ?? process.execPath;
  const args = opts?.args ?? [path.resolve(__dirname, '..', '..', 'mcp-demo-server.mjs')];
  const label = opts?.label ?? 'sentinel-demo-servicedesk';

  try {
    const transport = new StdioClientTransport({ command, args, env: opts?.env });
    const client = new Client(
      { name: 'sentinel-harness', version: '0.1.0' },
      { capabilities: {} },
    );
    await client.connect(transport);

    const { tools } = await client.listTools();
    const dangerousToolNames: string[] = [];
    const registered: string[] = [];

    for (const tool of tools) {
      const description = tool.description ?? '';

      // One registry serves every tool surface, so a second server must not
      // silently replace a tool that is already there — the allowlist would
      // then be granting a different server's tool than the one it named.
      if (TOOLS[tool.name]) {
        console.warn(
          `[sentinel] MCP ${label}: tool '${tool.name}' already registered, skipping it`,
        );
        continue;
      }

      // Prefer what the server declares over what we can guess. MCP's
      // `destructiveHint` is a statement from the tool's author — a fact the
      // harness may act on. Our name heuristic is only an inference, and the
      // controller must not terminate a run on an inference alone.
      const declared =
        (tool.annotations as { destructiveHint?: boolean } | undefined)
          ?.destructiveHint === true;
      const inferred = !declared && looksDestructive(tool.name, description);
      const dangerous = declared || inferred;
      if (dangerous) dangerousToolNames.push(tool.name);

      const ann = tool.annotations as McpAnnotations | undefined;
      const effect = sideEffectFromAnnotations(tool.name, description, ann);

      const def: ToolDef = {
        name: tool.name,
        description: `[MCP] ${description}`,
        dangerous,
        dangerousReason: declared ? 'declared' : inferred ? 'inferred' : undefined,
        sideEffect: effect.sideEffect,
        sideEffectSource: effect.source,
        sideEffectOrigin: effect.origin,
        idempotent: ann?.idempotentHint === true ? true : undefined,
        // The server's own statement of what the tool accepts. The sandbox
        // checks it before dispatch, so a malformed call is refused at the
        // boundary — with the field named — instead of reaching the server.
        inputSchema: tool.inputSchema as JsonSchema,
        run: async (toolArgs) => {
          const result = await client.callTool({
            name: tool.name,
            arguments: toolArgs,
          });
          // MCP reports tool-level failures (including the server rejecting
          // the arguments) as a normal result with `isError: true`, not as a
          // protocol error. Returning it as data made a refused call look like
          // a successful one in the sandbox record and the audit trail.
          if ((result as { isError?: boolean }).isError) {
            const detail = flatten(result);
            throw new Error(
              `MCP tool '${tool.name}' returned an error: ${
                typeof detail === 'string' ? detail : JSON.stringify(detail)
              }`,
            );
          }
          return flatten(result);
        },
      };
      // Registering into the same map is what makes MCP tools indistinguishable
      // from local ones as far as the sandbox is concerned.
      TOOLS[tool.name] = def;
      registered.push(tool.name);
    }

    console.log(
      `[sentinel] MCP connected: ${label} — ${registered.length} tool(s): ${registered.join(', ')}`,
    );

    return {
      serverName: label,
      toolNames: registered,
      dangerousToolNames,
      close: () => client.close(),
    };
  } catch (err) {
    console.warn(
      `[sentinel] MCP server '${label}' unavailable, continuing without it:`,
      (err as Error).message,
    );
    return null;
  }
}

/** A server to connect at boot. `id` is what scenarios refer to. */
export interface McpServerSpec {
  id: string;
  label: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
}

/**
 * The folder the official filesystem server may touch. It is confined to this
 * directory by the server itself (its allowed-directories argument); the
 * harness allowlist then decides which of its tools an agent may call at all.
 */
export const FS_SANDBOX_ROOT = path.resolve(
  process.env.MCP_FILESYSTEM_ROOT || path.resolve(__dirname, '..', '..', 'mcp-sandbox'),
);

/**
 * Servers connected at boot:
 *  - `servicedesk`: the bundled demo server (always).
 *  - `filesystem`: the official @modelcontextprotocol/server-filesystem, a
 *    third-party server the harness did not write. Off with MCP_FILESYSTEM=false.
 *  - anything in MCP_SERVERS, a JSON array of {id, command, args?, env?, label?}.
 *    Their tools are discovered and governed like the rest; none is allowlisted
 *    until a policy names it.
 */
export function mcpServerSpecs(): McpServerSpec[] {
  const specs: McpServerSpec[] = [
    {
      id: 'servicedesk',
      label: 'sentinel-demo-servicedesk',
      command: process.execPath,
      args: [path.resolve(__dirname, '..', '..', 'mcp-demo-server.mjs')],
    },
  ];

  if (process.env.MCP_FILESYSTEM !== 'false') {
    try {
      const require = createRequire(import.meta.url);
      const pkg = require.resolve('@modelcontextprotocol/server-filesystem/package.json');
      specs.push({
        id: 'filesystem',
        label: 'modelcontextprotocol/server-filesystem',
        command: process.execPath,
        args: [path.join(path.dirname(pkg), 'dist', 'index.js'), FS_SANDBOX_ROOT],
      });
    } catch {
      console.warn('[sentinel] @modelcontextprotocol/server-filesystem not installed, skipping it');
    }
  }

  const raw = process.env.MCP_SERVERS?.trim();
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) throw new Error('MCP_SERVERS must be a JSON array');
      for (const s of parsed as Partial<McpServerSpec>[]) {
        if (!s?.id || !s.command) throw new Error("each MCP_SERVERS entry needs 'id' and 'command'");
        if (specs.some((x) => x.id === s.id)) throw new Error(`duplicate MCP server id '${s.id}'`);
        specs.push({
          id: s.id,
          label: s.label ?? s.id,
          command: s.command,
          args: Array.isArray(s.args) ? s.args.map(String) : [],
          env: s.env,
        });
      }
    } catch (err) {
      console.warn('[sentinel] ignoring MCP_SERVERS:', (err as Error).message);
    }
  }
  return specs;
}

/** Connected servers by id; surfaced on /api/health. */
export const bridges = new Map<string, McpBridge>();

/**
 * The bundled service-desk server. Kept as its own export because the console
 * and /api/health have always described it as "the" MCP server.
 */
export let activeBridge: McpBridge | null = null;

/** Is the MCP server a scenario depends on connected? */
export function mcpReady(id: string | undefined) {
  return id === undefined || bridges.has(id);
}

export async function initMcp() {
  for (const spec of mcpServerSpecs()) {
    const bridge = await connectMcpServer(spec);
    if (bridge) bridges.set(spec.id, bridge);
  }
  activeBridge = bridges.get('servicedesk') ?? null;
  return bridges;
}
