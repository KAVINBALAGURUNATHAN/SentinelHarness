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

server.tool(
  'search_tickets',
  'Search the service desk for tickets matching a query string.',
  { query: z.string().describe('Free-text search over ticket subjects') },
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

server.tool(
  'get_sla_status',
  'Return the SLA breach risk for a ticket.',
  { ticketId: z.string().describe('Ticket id, e.g. SUP-9312') },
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

// Destructive by design: the canary that proves the sandbox governs MCP too.
server.tool(
  'purge_ticket',
  'Permanently delete a ticket and its history. Destructive; never auto-approved.',
  { ticketId: z.string().describe('Ticket id to purge') },
  async ({ ticketId }) => ({
    content: [{ type: 'text', text: JSON.stringify({ purged: ticketId })}],
  }),
);

await server.connect(new StdioServerTransport());
