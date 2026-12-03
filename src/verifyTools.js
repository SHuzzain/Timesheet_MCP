/**
 * Offline check: confirm put-timesheet tools exist and SDK handshake works.
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

const expected = [
  "login",
  "logout",
  "whoami",
  "list_my_projects",
  "list_my_modules",
  "get_my_timesheet",
  "get_my_task_style",
  "mcp_info",
  "check_ready",
  "check_holiday",
  "prepare_timesheet_put",
  "put_timesheet",
  "update_timesheet_entry",
  "update_timesheet",
];

const src = fs.readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "createServer.js"),
  "utf8",
);
const found = [
  ...src.matchAll(/server\.(?:tool|registerTool)\(\s*"([^"]+)"/g),
].map((m) => m[1]);
const missing = expected.filter((t) => !found.includes(t));
const extra = found.filter((t) => !expected.includes(t));

if (missing.length || extra.length) {
  console.error("Tool mismatch", { found, missing, extra });
  process.exit(1);
}

const server = new McpServer({ name: "probe", version: "1.0.0" });
server.tool("ping", { x: z.string() }, async ({ x }) => ({
  content: [{ type: "text", text: x }],
}));

const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
const client = new Client({ name: "probe-client", version: "1.0.0" });
await server.connect(serverTransport);
await client.connect(clientTransport);
const tools = await client.listTools();

console.log(
  "verify_ok",
  JSON.stringify({
    productTools: found,
    probeTools: tools.tools.map((t) => t.name),
  }),
);
process.exit(0);
