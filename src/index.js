#!/usr/bin/env node
/**
 * Timesheet MCP server (stdio).
 * Lets Claude / ChatGPT / Cursor put timesheet entries via your Timesheet API.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { apiPost } from "./apiClient.js";
import {
  clearSession,
  ensureSession,
  getSession,
  login,
} from "./session.js";
import { buildTimesheetPayload } from "./timesheetHelpers.js";

const entrySchema = z.object({
  project_id: z.number().describe("Project id from list_my_projects"),
  module_id: z.number().describe("Module id from list_my_modules"),
  task: z.string().describe("What you worked on"),
  start_time: z.string().describe("Start time HH:mm (24h), e.g. 09:30"),
  end_time: z.string().describe("End time HH:mm (24h), e.g. 12:00"),
  project_name: z.string().optional(),
  module_name: z.string().optional(),
  billable: z
    .boolean()
    .optional()
    .describe("Whether this row is billable (default false)"),
  consider_bill: z
    .enum(["bill", "nonbill"])
    .optional()
    .describe("bill or nonbill; default bill when omitted"),
});

function ok(data) {
  return {
    content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
  };
}

function fail(error) {
  const message = error?.message || String(error);
  const extra = error?.payload ? { api: error.payload } : {};
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify({ success: false, error: message, ...extra }, null, 2),
      },
    ],
    isError: true,
  };
}

const server = new McpServer({
  name: "timesheet-mcp",
  version: "1.0.0",
});

server.tool(
  "login",
  "Log in as any Timesheet employee with their email and password. Required before put/update/list tools. Shared MCP — each user logs in with their own account.",
  {
    email: z.string().email().describe("Employee Timesheet email"),
    password: z.string().describe("Employee Timesheet password"),
  },
  async ({ email, password }) => {
    try {
      const user = await login({ email, password });
      return ok({ success: true, message: "Logged in", user });
    } catch (error) {
      return fail(error);
    }
  },
);

server.tool(
  "logout",
  "Clear the current Timesheet login so another user can log in on this MCP session.",
  {},
  async () => {
    clearSession();
    return ok({ success: true, message: "Logged out" });
  },
);

server.tool(
  "whoami",
  "Show the currently logged-in Timesheet user for this MCP session.",
  {},
  async () => {
    try {
      const session = await ensureSession();
      return ok({
        success: true,
        user: {
          user_id: session.user_id,
          userRoleID: session.userRoleID,
          email: session.email,
          name: session.name,
        },
      });
    } catch (error) {
      return fail(error);
    }
  },
);

server.tool(
  "list_my_projects",
  "List projects available to the logged-in user. Use project value as project_id when putting timesheet.",
  {},
  async () => {
    try {
      const session = await ensureSession();
      const payload = await apiPost("/api/project/userProject", {
        id: session.user_id,
        userRoleID: session.userRoleID,
      });
      if (!payload?.success) {
        throw new Error(payload?.message || "Failed to list projects");
      }
      const projects = (payload.result || []).map((p) => ({
        project_id: p.value,
        project_name: p.label,
        customModule: p.customModule,
        customer_name: p.customer_name,
      }));
      return ok({ success: true, count: projects.length, projects });
    } catch (error) {
      return fail(error);
    }
  },
);

server.tool(
  "list_my_modules",
  "List modules for a project available to the logged-in user. Use module value as module_id when putting timesheet.",
  {
    project_id: z.number().describe("Project id from list_my_projects"),
  },
  async ({ project_id }) => {
    try {
      const session = await ensureSession();
      const payload = await apiPost("/api/module/userModule", {
        id: session.user_id,
        userRoleID: session.userRoleID,
        project_id,
      });
      if (!payload?.success) {
        throw new Error(payload?.message || "Failed to list modules");
      }
      const result = payload.result || {};
      const mapMod = (m) => ({
        module_id: m.value,
        module_name: m.label || m.title,
        project_id: m.project_id ?? project_id,
        isDraft: m.isDraft,
      });
      const modules = Array.isArray(result)
        ? result.map(mapMod)
        : {
            mainModules: (result.mainModules || []).map(mapMod),
            draftModules: (result.draftModules || []).map(mapMod),
          };
      return ok({ success: true, project_id, modules });
    } catch (error) {
      return fail(error);
    }
  },
);

server.tool(
  "get_my_timesheet",
  "Get the logged-in user's timesheet rows for a month/year.",
  {
    month: z
      .string()
      .describe('Month name as stored by the API, e.g. "November"'),
    year: z.number().describe("Year, e.g. 2026"),
  },
  async ({ month, year }) => {
    try {
      const session = await ensureSession();
      const payload = await apiPost("/api/timesheet/get", {
        user_id: session.user_id,
        month,
        year,
      });
      if (!payload?.success) {
        throw new Error(payload?.message || "Failed to get timesheet");
      }
      return ok({ success: true, month, year, data: payload.result });
    } catch (error) {
      return fail(error);
    }
  },
);

server.tool(
  "check_holiday",
  "Check whether a date is a weekend or public holiday. Useful before putting a working-day timesheet.",
  {
    date: z.string().describe("Date YYYY-MM-DD"),
    type: z
      .enum(["weekend", "publicHoliday"])
      .default("weekend")
      .describe("Check as weekend or publicHoliday"),
  },
  async ({ date, type }) => {
    try {
      await ensureSession();
      const payload = await apiPost("/api/timesheet/checkHoliday", {
        date,
        type,
      });
      return ok({
        success: payload?.success ?? false,
        message: payload?.message,
        result: payload?.result,
      });
    } catch (error) {
      return fail(error);
    }
  },
);

server.tool(
  "put_timesheet",
  "Create (put) a timesheet for one day for the logged-in user. Prefer list_my_projects + list_my_modules first to resolve ids. Fails if a timesheet already exists for that date (use update_timesheet).",
  {
    date: z.string().describe("Work date YYYY-MM-DD"),
    entries: z
      .array(entrySchema)
      .min(1)
      .describe("One or more work log rows for the day"),
    type: z
      .enum(["working", "semiWorking", "leave", "weekend", "publicHoliday"])
      .default("working")
      .describe("Day type; usually working"),
  },
  async ({ date, entries, type }) => {
    try {
      const session = await ensureSession();
      const body = buildTimesheetPayload({
        user_id: session.user_id,
        userRoleID: session.userRoleID,
        date,
        entries,
        type,
      });
      const payload = await apiPost("/api/timesheet/create", body);
      if (!payload?.success) {
        throw Object.assign(new Error(payload?.message || "Create failed"), {
          payload,
        });
      }
      return ok({
        success: true,
        message: payload.message || "Timesheet created",
        request: {
          date: body.date,
          month: body.month,
          year: body.year,
          total_hours: body.total_hours,
          entries: body.timesheet_data.map((e) => ({
            project_id: e.project_id,
            module_id: e.module_id,
            task: e.task,
            individual_hours: e.individual_hours,
          })),
        },
        result: payload.result,
      });
    } catch (error) {
      return fail(error);
    }
  },
);

server.tool(
  "update_timesheet",
  "Update an existing timesheet day. Pass the timesheet id from get_my_timesheet plus the full entries for that day.",
  {
    id: z.number().describe("Existing timesheet row id"),
    date: z.string().describe("Work date YYYY-MM-DD"),
    entries: z.array(entrySchema).min(1).describe("Full replacement log rows"),
    type: z
      .enum(["working", "semiWorking", "leave", "weekend", "publicHoliday"])
      .default("working"),
  },
  async ({ id, date, entries, type }) => {
    try {
      const session = await ensureSession();
      const body = buildTimesheetPayload({
        user_id: session.user_id,
        userRoleID: session.userRoleID,
        date,
        entries,
        type,
        id,
      });
      const payload = await apiPost("/api/timesheet/edit", body);
      if (!payload?.success) {
        throw Object.assign(new Error(payload?.message || "Update failed"), {
          payload,
        });
      }
      return ok({
        success: true,
        message: payload.message || "Timesheet updated",
        result: payload.result,
      });
    } catch (error) {
      return fail(error);
    }
  },
);

async function main() {
  // Never log to stdout — MCP uses stdio for JSON-RPC.
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(
    `timesheet-mcp ready (api=${process.env.TIMESHEET_API_URL || "http://localhost:3004"})`,
  );
  // Touch getSession so unused-import lint stays quiet if tree-shaken elsewhere
  void getSession;
}

main().catch((error) => {
  console.error("timesheet-mcp failed to start:", error);
  process.exit(1);
});
