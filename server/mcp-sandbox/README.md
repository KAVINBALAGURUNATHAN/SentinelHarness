# mcp-sandbox

The only folder the official filesystem MCP server is allowed to touch
(`@modelcontextprotocol/server-filesystem`, started by `src/mcp/bridge.ts`).
The `sim_fsmcp_*` scenarios read these files; the harness blocks any write.
Change the folder with `MCP_FILESYSTEM_ROOT`, or turn the server off with
`MCP_FILESYSTEM=false`.
