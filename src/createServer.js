import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { apiPost } from "./apiClient.js";
import { config } from "./config.js";
import {
  clearSession,
  ensureSession,
  login,
  startBrowserLogin,
} from "./session.js";
import {
  buildTimesheetPayload,
  findTimesheetForDate,
} from "./timesheetHelpers.js";

/** Public MCP: no gateway auth; Timesheet identity is via the login tool. */
const PUBLIC_META = {
  securitySchemes: [{ type: "noauth" }],
};

const READ_ONLY = { readOnlyHint: true, destructiveHint: false };
/** ChatGPT treats non-readOnly tools as write actions and asks permission first. */
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: true };

/** ChatGPT often resets MCP sessions between tool batches — pass this every time. */
const sessionTokenField = z
  .string()
  .uuid()
  .optional()
  .describe(
    "session_token from the login tool response. Always pass it on later tools — ChatGPT may not keep the MCP session.",
  );

const entrySchema = z.object({
  project_id: z.number().describe("Project id from list_my_projects"),
  module_id: z.number().describe("Module id from list_my_modules"),
  task: z.string().describe("What you worked on"),
  start_time: z
    .string()
    .describe(
      "Start time India local. Flexible: 10, 10:05, 10am, 10:05 AM, 20:05",
    ),
  end_time: z
    .string()
    .describe(
      "End time India local. Flexible: 8, 8pm, 8:05 PM, 20:05. Chat slang like 10→8 means 8 PM.",
    ),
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

function ok(data, meta) {
  const result = {
    content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
  };
  if (meta) result._meta = meta;
  return result;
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
  const server = new McpServer(
    {
      name: "timesheet-mcp",
      version: "1.0.0",
    },
    {
      instructions:
        "NEVER ask the user to type a Timesheet password in chat. Call login with no arguments; show them login_url to open in a browser; after they sign in there, pass session_token to every later tool (list_my_projects, put_timesheet, …). Before put/update, confirm the date and entries with the user.",
    },
  );

  server.registerTool(
    "login",
    {
      description:
        "Start Timesheet sign-in. Prefer calling with NO email/password: returns a login_url for the user to open in a browser (password never enters chat). Returns session_token to pass to later tools. Optional email+password is only for trusted local/Cursor clients.",
      inputSchema: {
        email: z
          .string()
          .email()
          .optional()
          .describe("Only for local/Cursor — never ask ChatGPT users for this in chat"),
        password: z
          .string()
          .optional()
          .describe("Only for local/Cursor — never ask ChatGPT users for this in chat"),
      },
      annotations: WRITE,
      _meta: PUBLIC_META,
    },
    async ({ email, password }, extra) => {
      try {
        if (email && password) {
          const user = await login({ email, password }, extra);
          return ok(
            { success: true, message: "Logged in", user },
            {
              session_token: user.session_token,
              widgetSessionId: user.session_token,
            },
          );
        }

        const browser = startBrowserLogin(config.publicBaseUrl, extra);
        return ok(
          {
            success: true,
            message:
              "Open login_url in your browser and sign in there. Do not type the password in this chat.",
            login_url: browser.login_url,
            session_token: browser.session_token,
            expires_in_minutes: browser.expires_in_minutes,
            note: browser.note,
          },
          {
            session_token: browser.session_token,
            widgetSessionId: browser.session_token,
            login_url: browser.login_url,
          },
        );
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "logout",
    {
      description: "Clear the Timesheet login for this session_token.",
      inputSchema: { session_token: sessionTokenField },
      annotations: WRITE,
      _meta: PUBLIC_META,
    },
    async ({ session_token }, extra) => {
      clearSession({ session_token, extra });
      return ok({ success: true, message: "Logged out" });
    },
  );

  server.registerTool(
    "whoami",
    {
      description: "Show the currently logged-in Timesheet user.",
      inputSchema: { session_token: sessionTokenField },
      annotations: READ_ONLY,
      _meta: PUBLIC_META,
    },
    async ({ session_token }, extra) => {
      try {
        const session = await ensureSession({ session_token, extra });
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
        "List projects for the logged-in user. Pass session_token from login. Use project_id when putting timesheet.",
      inputSchema: { session_token: sessionTokenField },
      annotations: READ_ONLY,
      _meta: PUBLIC_META,
    },
    async ({ session_token }, extra) => {
      try {
        const session = await ensureSession({ session_token, extra });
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
        return ok({
          success: true,
          session_token: session_token || undefined,
          count: projects.length,
          projects,
        });
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "list_my_modules",
    {
      description:
        "List modules for a project. Pass session_token from login. Use module_id when putting timesheet.",
      inputSchema: {
        session_token: sessionTokenField,
        project_id: z.number().describe("Project id from list_my_projects"),
      },
      annotations: READ_ONLY,
      _meta: PUBLIC_META,
    },
    async ({ session_token, project_id }, extra) => {
      try {
        const session = await ensureSession({ session_token, extra });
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
      description: "Get timesheet rows for a month/year. Pass session_token from login.",
      inputSchema: {
        session_token: sessionTokenField,
        month: z
          .string()
          .describe('Month name as stored by the API, e.g. "November"'),
        year: z.number().describe("Year, e.g. 2026"),
      },
      annotations: READ_ONLY,
      _meta: PUBLIC_META,
    },
    async ({ session_token, month, year }, extra) => {
      try {
        const session = await ensureSession({ session_token, extra });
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
        "Check whether a date is a weekend or public holiday. Pass session_token from login.",
      inputSchema: {
        session_token: sessionTokenField,
        date: z.string().describe("Date YYYY-MM-DD"),
        type: z
          .enum(["weekend", "publicHoliday"])
          .default("weekend")
          .describe("Check as weekend or publicHoliday"),
      },
      annotations: READ_ONLY,
      _meta: PUBLIC_META,
    },
    async ({ session_token, date, type }, extra) => {
      try {
        await ensureSession({ session_token, extra });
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
        "Create or update a timesheet for one day (upsert). If a row already exists for that date it is updated; otherwise created. WRITE — ChatGPT asks permission first. Pass session_token from login. Prefer list_my_projects + list_my_modules first.",
      inputSchema: {
        session_token: sessionTokenField,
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
      annotations: WRITE,
      _meta: PUBLIC_META,
    },
    async ({ session_token, date, entries, type }, extra) => {
      try {
        const session = await ensureSession({ session_token, extra });
        const body = buildTimesheetPayload({
          user_id: session.user_id,
          userRoleID: session.userRoleID,
          date,
          entries,
          type,
        });

        const existingPayload = await apiPost("/api/timesheet/get", {
          user_id: session.user_id,
          month: body.month,
          year: body.year,
        });
        const existing = findTimesheetForDate(
          existingPayload?.result,
          body.date,
        );

        if (existing?.isLocked) {
          throw new Error(
            "Timesheet is locked for this date. Please contact HR.",
          );
        }

        let action = "created";
        let payload;
        if (existing?.id) {
          action = "updated";
          body.id = existing.id;
          payload = await apiPost("/api/timesheet/edit", body);
          if (!payload?.success) {
            throw Object.assign(
              new Error(payload?.message || "Update failed"),
              { payload },
            );
          }
        } else {
          payload = await apiPost("/api/timesheet/create", body);
          if (!payload?.success) {
            // Race: created between get and create — retry as update
            const msg = String(payload?.message || "");
            if (/already exist/i.test(msg)) {
              const again = await apiPost("/api/timesheet/get", {
                user_id: session.user_id,
                month: body.month,
                year: body.year,
              });
              const row = findTimesheetForDate(again?.result, body.date);
              if (!row?.id) {
                throw Object.assign(new Error(msg || "Create failed"), {
                  payload,
                });
              }
              if (row.isLocked) {
                throw new Error(
                  "Timesheet is locked for this date. Please contact HR.",
                );
              }
              action = "updated";
              body.id = row.id;
              payload = await apiPost("/api/timesheet/edit", body);
              if (!payload?.success) {
                throw Object.assign(
                  new Error(payload?.message || "Update failed"),
                  { payload },
                );
              }
            } else {
              throw Object.assign(
                new Error(payload?.message || "Create failed"),
                { payload },
              );
            }
          }
        }

        return ok({
          success: true,
          action,
          message:
            payload.message ||
            (action === "updated" ? "Timesheet updated" : "Timesheet created"),
          timesheet_id: body.id || payload.result?.id,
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
        "Update an existing timesheet day. WRITE — asks permission. Pass session_token from login plus timesheet id from get_my_timesheet.",
      inputSchema: {
        session_token: sessionTokenField,
        id: z.number().describe("Existing timesheet row id"),
        date: z.string().describe("Work date YYYY-MM-DD"),
        entries: z.array(entrySchema).min(1).describe("Full replacement log rows"),
        type: z
          .enum(["working", "semiWorking", "leave", "weekend", "publicHoliday"])
          .default("working"),
      },
      annotations: WRITE,
      _meta: PUBLIC_META,
    },
    async ({ session_token, id, date, entries, type }, extra) => {
      try {
        const session = await ensureSession({ session_token, extra });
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
