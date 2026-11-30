#!/usr/bin/env node
/**
 * Timesheet MCP server (stdio) — local Cursor / Claude Desktop.
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createTimesheetServer } from "./createServer.js";
import { config } from "./config.js";

async function main() {
  const server = createTimesheetServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`timesheet-mcp stdio ready (api=${config.apiUrl})`);
}

main().catch((error) => {
  console.error("timesheet-mcp failed to start:", error);
  process.exit(1);
});
