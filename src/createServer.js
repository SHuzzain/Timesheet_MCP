import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { apiPost } from "./apiClient.js";
import {
  clearSession,
  ensureSession,
  login,
} from "./session.js";
import { buildTimesheetPayload } from "./timesheetHelpers.js";

/** ChatGPT mixed/OAuth: tools require OAuth; initialize/list stay public. */
const OAUTH_META = {
  securitySchemes: [{ type: "oauth2", scopes: ["mcp:tools"] }],
};

/** Optional password login for Cursor API-key sessions. */
const LOGIN_META = {
  securitySchemes: [
    { type: "noauth" },
    { type: "oauth2", scopes: ["mcp:tools"] },
  ],
};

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

/**
 * Build a new McpServer with all Timesheet tools registered.
 */
export function createTimesheetServer() {
  const server = new McpServer({
    name: "timesheet-mcp",
    version: "1.0.0",
  });

  server.registerTool(
    "login",
    {
      description:
        "Log in as any Timesheet employee with their email and password. Required for Cursor API-key auth. ChatGPT OAuth users are already signed in after the login page.",
      inputSchema: {
        email: z.string().email().describe("Employee Timesheet email"),
        password: z.string().describe("Employee Timesheet password"),
      },
      _meta: LOGIN_META,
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

  server.registerTool(
    "logout",
    {
      description:
        "Clear the current Timesheet login so another user can log in on this MCP session.",
      inputSchema: {},
      _meta: OAUTH_META,
    },
    async () => {
      clearSession();
      return ok({ success: true, message: "Logged out" });
    },
  );

  server.registerTool(
    "whoami",
    {
      description:
        "Show the currently logged-in Timesheet user for this MCP session.",
      inputSchema: {},
      _meta: OAUTH_META,
    },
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

  server.registerTool(
    "list_my_projects",
    {
      description:
        "List projects available to the logged-in user. Use project value as project_id when putting timesheet.",
      inputSchema: {},
      _meta: OAUTH_META,
    },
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

  server.registerTool(
    "list_my_modules",
    {
      description:
        "List modules for a project available to the logged-in user. Use module value as module_id when putting timesheet.",
      inputSchema: {
        project_id: z.number().describe("Project id from list_my_projects"),
      },
      _meta: OAUTH_META,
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

  server.registerTool(
    "get_my_timesheet",
    {
      description:
        "Get the logged-in user's timesheet rows for a month/year.",
      inputSchema: {
        month: z
          .string()
          .describe('Month name as stored by the API, e.g. "November"'),
        year: z.number().describe("Year, e.g. 2026"),
      },
      _meta: OAUTH_META,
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

  server.registerTool(
    "check_holiday",
    {
      description:
        "Check whether a date is a weekend or public holiday. Useful before putting a working-day timesheet.",
      inputSchema: {
        date: z.string().describe("Date YYYY-MM-DD"),
        type: z
          .enum(["weekend", "publicHoliday"])
          .default("weekend")
          .describe("Check as weekend or publicHoliday"),
      },
      _meta: OAUTH_META,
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

  server.registerTool(
    "put_timesheet",
    {
      description:
        "Create (put) a timesheet for one day for the logged-in user. Prefer list_my_projects + list_my_modules first to resolve ids. Fails if a timesheet already exists for that date (use update_timesheet).",
      inputSchema: {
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
      annotations: { readOnlyHint: false, destructiveHint: false },
      _meta: OAUTH_META,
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

  server.registerTool(
    "update_timesheet",
    {
      description:
        "Update an existing timesheet day. Pass the timesheet id from get_my_timesheet plus the full entries for that day.",
      inputSchema: {
        id: z.number().describe("Existing timesheet row id"),
        date: z.string().describe("Work date YYYY-MM-DD"),
        entries: z.array(entrySchema).min(1).describe("Full replacement log rows"),
        type: z
          .enum(["working", "semiWorking", "leave", "weekend", "publicHoliday"])
          .default("working"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
      _meta: OAUTH_META,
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

  return server;
}
