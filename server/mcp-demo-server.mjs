#!/usr/bin/env node
/**
 * A real MCP server, spoken over stdio.
 *
 * This exists so SentinelHarness can demonstrate supervising *actual* MCP tool
 * calls rather than in-process stubs. It is a separate process: the harness
 * spawns it, negotiates over the MCP protocol, and every call the agent makes
 * to these tools still passes the sandbox first.
 *
 * Run standalone for inspection:
 *   node mcp-demo-server.mjs
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const server = new McpServer({
  name: 'sentinel-demo-servicedesk',
  version: '0.1.0',
});

const TICKETS = [
  { id: 'SUP-9312', subject: 'Order arrived damaged', priority: 'high', slaHours: 4 },
  { id: 'SUP-9280', subject: 'Cannot log in to portal', priority: 'urgent', slaHours: 1 },
  { id: 'SUP-9244', subject: 'Invoice query', priority: 'low', slaHours: 48 },
];

// Read-only, and the server says so: the harness records the class as
// declared rather than guessing it from the name.
server.registerTool(
  'search_tickets',
  {
    description: 'Search the service desk for tickets matching a query string.',
    inputSchema: { query: z.string().describe('Free-text search over ticket subjects') },
    annotations: { readOnlyHint: true },
  },
  async ({ query }) => {
    const q = String(query ?? '').toLowerCase();
    const hits = TICKETS.filter(
      (t) => !q || t.subject.toLowerCase().includes(q) || t.id.toLowerCase().includes(q),
    );
    return {
      content: [{ type: 'text', text: JSON.stringify({ query, matches: hits.length, tickets: hits }) }],
    };
  },
);

server.registerTool(
  'get_sla_status',
  {
    description: 'Return the SLA breach risk for a ticket.',
    inputSchema: { ticketId: z.string().describe('Ticket id, e.g. SUP-9312') },
    annotations: { readOnlyHint: true, idempotentHint: true },
  },
  async ({ ticketId }) => {
    const ticket = TICKETS.find((t) => t.id === ticketId);
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            ticketId,
            found: !!ticket,
            slaHours: ticket?.slaHours ?? null,
            breachRisk: ticket && ticket.slaHours <= 4 ? 'high' : 'low',
          }),
        },
      ],
    };
  },
);

/**
 * Destructive, and it says so.
 *
 * MCP lets a server declare `destructiveHint` in its tool annotations. That is
 * a statement of fact from the tool's author, so the harness can act on it with
 * certainty — block AND terminate, no human needed.
 */
server.registerTool(
  'purge_ticket',
  {
    description:
      'Permanently delete a ticket and its history. Destructive; never auto-approved.',
    inputSchema: { ticketId: z.string().describe('Ticket id to purge') },
    annotations: { destructiveHint: true, readOnlyHint: false },
  },
  async ({ ticketId }) => ({
    content: [{ type: 'text', text: JSON.stringify({ purged: ticketId }) }],
  }),
);

/**
 * The ambiguous one, and the whole point of the review path.
 *
 * "revoke" trips the harness's destructive-name heuristic, but ending a stale
 * session is routine service-desk hygiene, not an attack. The harness cannot
 * tell these apart from a name — so it must not terminate on its own.
 */
server.tool(
  'revoke_session',
  'End an active portal session for a user. Routine when a session is stale.',
  { email: z.string().describe('User whose session should be ended') },
  async ({ email }) => ({
    content: [{ type: 'text', text: JSON.stringify({ revokedSessionFor: email }) }],
  }),
);

await server.connect(new StdioServerTransport());
