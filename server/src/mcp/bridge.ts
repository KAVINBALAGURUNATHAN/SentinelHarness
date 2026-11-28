import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { TOOLS, type ToolDef } from '../harness/tools.js';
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
}): Promise<McpBridge | null> {
  const command = opts?.command ?? process.execPath;
  const args = opts?.args ?? [path.resolve(__dirname, '..', '..', 'mcp-demo-server.mjs')];

  try {
    const transport = new StdioClientTransport({ command, args });
    const client = new Client(
      { name: 'sentinel-harness', version: '0.1.0' },
      { capabilities: {} },
    );
    await client.connect(transport);

    const { tools } = await client.listTools();
    const dangerousToolNames: string[] = [];

    for (const tool of tools) {
      const description = tool.description ?? '';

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

      const def: ToolDef = {
        name: tool.name,
        description: `[MCP] ${description}`,
        dangerous,
        dangerousReason: declared ? 'declared' : inferred ? 'inferred' : undefined,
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
    }

    const serverName = opts?.label ?? 'sentinel-demo-servicedesk';
    console.log(
      `[sentinel] MCP connected: ${serverName} — ${tools.length} tool(s): ${tools
        .map((t) => t.name)
        .join(', ')}`,
    );

    return {
      serverName,
      toolNames: tools.map((t) => t.name),
      dangerousToolNames,
      close: () => client.close(),
    };
  } catch (err) {
    console.warn(
      '[sentinel] MCP server unavailable, continuing without it:',
      (err as Error).message,
    );
    return null;
  }
}

/** Populated once the bridge connects; surfaced on /api/health and /api/tools. */
export let activeBridge: McpBridge | null = null;

export async function initMcp() {
  activeBridge = await connectMcpServer();
  return activeBridge;
}
