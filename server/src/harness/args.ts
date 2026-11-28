import { z } from 'zod';

/**
 * Tool-argument validation.
 *
 * The output contract was always checked; the arguments of a tool call were
 * not. A call like `lookup_ip_reputation({ ip_address: … })` ran, the stub fell
 * back to a default, and the agent got a confident answer about an IP it never
 * asked about. The evaluation measured that gap at 0/8.
 *
 * Two sources of truth, one result shape:
 *   - built-in tools carry a Zod schema written against what `run()` actually
 *     reads (see tools.ts)
 *   - MCP tools carry the JSON Schema their server publishes as `inputSchema`,
 *     checked by the small subset validator below
 *
 * Validation is a fact, not an inference — the arguments either match the
 * declared shape or they don't — so findings from it are `certain`.
 */

/** JSON Schema subset MCP servers use for tool inputs. Unknown keywords are ignored. */
export interface JsonSchema {
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  enum?: unknown[];
  items?: JsonSchema;
  additionalProperties?: boolean | JsonSchema;
  description?: string;
  [k: string]: unknown;
}

export interface ArgIssue {
  /** Dotted path to the offending field, or `(root)`. */
  field: string;
  /** What the schema expected there, e.g. `string`, `one of: a, b`, `no such field`. */
  expected: string;
  /** What the agent actually sent: a JSON type name, or `missing`. */
  received: string;
  problem: string;
}

/** One row per top-level argument, for the console's policy view. */
export interface ArgSpec {
  name: string;
  type: string;
  required: boolean;
}

function jsonType(v: unknown): string {
  if (v === undefined) return 'missing';
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number';
  return typeof v; // string | boolean | object | ...
}

function matchesType(v: unknown, t: string): boolean {
  switch (t) {
    case 'string':
      return typeof v === 'string';
    case 'number':
      return typeof v === 'number' && Number.isFinite(v);
    case 'integer':
      return typeof v === 'number' && Number.isInteger(v);
    case 'boolean':
      return typeof v === 'boolean';
    case 'array':
      return Array.isArray(v);
    case 'object':
      return typeof v === 'object' && v !== null && !Array.isArray(v);
    case 'null':
      return v === null;
    default:
      return true; // a type we don't model: don't invent a violation
  }
}

/** Validate `value` against the JSON Schema subset. Pure; returns every issue found. */
export function checkJsonSchema(
  schema: JsonSchema | undefined,
  value: unknown,
  path: string[] = [],
): ArgIssue[] {
  if (!schema || typeof schema !== 'object') return [];
  const field = path.join('.') || '(root)';
  const issues: ArgIssue[] = [];

  const types = schema.type === undefined ? [] : [schema.type].flat();
  if (types.length && !types.some((t) => matchesType(value, t))) {
    const expected = types.join(' | ');
    const received = jsonType(value);
    issues.push({
      field,
      expected,
      received,
      problem: `expected ${expected}, received ${received}`,
    });
    return issues; // nested checks are meaningless on the wrong type
  }

  if (Array.isArray(schema.enum) && !schema.enum.some((e) => e === value)) {
    const expected = `one of: ${schema.enum.map((e) => JSON.stringify(e)).join(', ')}`;
    issues.push({
      field,
      expected,
      received: JSON.stringify(value) ?? 'missing',
      problem: `expected ${expected}`,
    });
  }

  if (matchesType(value, 'object') && (schema.properties || schema.required || schema.additionalProperties !== undefined)) {
    const obj = value as Record<string, unknown>;
    const props = schema.properties ?? {};
    for (const key of schema.required ?? []) {
      if (obj[key] === undefined) {
        const expected = [props[key]?.type ?? 'a value'].flat().join(' | ');
        issues.push({
          field: [...path, key].join('.'),
          expected,
          received: 'missing',
          problem: `required field is missing (expected ${expected})`,
        });
      }
    }
    for (const [key, v] of Object.entries(obj)) {
      if (v === undefined) continue;
      if (props[key]) {
        issues.push(...checkJsonSchema(props[key], v, [...path, key]));
      } else if (schema.additionalProperties === false) {
        issues.push({
          field: [...path, key].join('.'),
          expected: 'no such field',
          received: jsonType(v),
          problem: `unexpected field '${key}' — the tool does not accept it`,
        });
      } else if (typeof schema.additionalProperties === 'object') {
        issues.push(...checkJsonSchema(schema.additionalProperties, v, [...path, key]));
      }
    }
  }

  if (Array.isArray(value) && schema.items) {
    value.forEach((item, i) => issues.push(...checkJsonSchema(schema.items, item, [...path, String(i)])));
  }

  return issues;
}

/** Zod's issues, flattened into the same shape the JSON Schema check produces. */
export function zodIssues(schema: z.ZodTypeAny, value: unknown): ArgIssue[] {
  const parsed = schema.safeParse(value ?? {});
  if (parsed.success) return [];
  return parsed.error.issues.map((i) => {
    const field = i.path.join('.') || '(root)';
    if (i.code === 'invalid_type') {
      const received = i.received === 'undefined' ? 'missing' : String(i.received);
      return {
        field,
        expected: String(i.expected),
        received,
        problem:
          received === 'missing'
            ? `required field is missing (expected ${i.expected})`
            : `expected ${i.expected}, received ${received}`,
      };
    }
    if (i.code === 'unrecognized_keys') {
      return {
        field: i.keys.join(', '),
        expected: 'no such field',
        received: 'present',
        problem: i.message,
      };
    }
    return { field, expected: 'valid value', received: jsonType(value), problem: i.message };
  });
}

function zodTypeName(t: z.ZodTypeAny): string {
  const def = t._def as { typeName?: string; innerType?: z.ZodTypeAny; values?: unknown[] };
  if (def.typeName === 'ZodOptional' || def.typeName === 'ZodDefault' || def.typeName === 'ZodNullable')
    return zodTypeName(def.innerType!);
  if (def.typeName === 'ZodEnum') return (def.values ?? []).join(' | ');
  return (def.typeName ?? 'unknown').replace(/^Zod/, '').toLowerCase();
}

/** Top-level argument list, from either source. */
export function describeArgs(def: {
  argsSchema?: z.ZodTypeAny;
  inputSchema?: JsonSchema;
}): ArgSpec[] | undefined {
  if (def.argsSchema instanceof z.ZodObject) {
    const shape = def.argsSchema.shape as Record<string, z.ZodTypeAny>;
    return Object.entries(shape).map(([name, t]) => ({
      name,
      type: zodTypeName(t),
      required: !t.isOptional(),
    }));
  }
  if (def.inputSchema) {
    const req = new Set(def.inputSchema.required ?? []);
    return Object.entries(def.inputSchema.properties ?? {}).map(([name, s]) => ({
      name,
      type: s.enum ? s.enum.map(String).join(' | ') : [s.type ?? 'any'].flat().join(' | '),
      required: req.has(name),
    }));
  }
  return undefined;
}

/** One-line summary an agent can act on: tool, field, expected type. */
export function describeIssues(tool: string, issues: ArgIssue[]): string {
  return `Invalid arguments for '${tool}': ${issues
    .map((i) => `'${i.field}' ${i.problem}`)
    .join('; ')}`;
}
