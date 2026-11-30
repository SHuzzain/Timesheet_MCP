/**
 * One-shot put for CLI use while MCP restarts.
 * Usage: node src/putOnce.js <email> <password> <projectName> <moduleName> <task> <start> <end> [date]
 */
import { login } from "./session.js";
import { apiPost } from "./apiClient.js";
import { buildTimesheetPayload } from "./timesheetHelpers.js";
import dayjs from "dayjs";

const [email, password, projectName, moduleName, task, start, end, dateArg] =
  process.argv.slice(2);

if (!email || !password || !projectName || !moduleName || !task || !start || !end) {
  console.error(
    "Usage: node src/putOnce.js <email> <password> <project> <module> <task> <HH:mm> <HH:mm> [YYYY-MM-DD]",
  );
  process.exit(1);
}

const date = dateArg || dayjs().format("YYYY-MM-DD");

const user = await login({ email, password });
console.log("Logged in:", user.email, user.user_id);

const projectsPayload = await apiPost("/api/project/userProject", {
  id: user.user_id,
  userRoleID: user.userRoleID,
});
if (!projectsPayload?.success) {
  throw new Error(projectsPayload?.message || "list projects failed");
}

const project = (projectsPayload.result || []).find(
  (p) => String(p.label).toLowerCase() === projectName.toLowerCase(),
);
if (!project) {
  console.error(
    "Project not found. Available:",
    (projectsPayload.result || []).map((p) => p.label),
  );
  process.exit(1);
}

const modulesPayload = await apiPost("/api/module/userModule", {
  id: user.user_id,
  userRoleID: user.userRoleID,
  project_id: project.value,
});
if (!modulesPayload?.success) {
  throw new Error(modulesPayload?.message || "list modules failed");
}

const result = modulesPayload.result || {};
const moduleList = Array.isArray(result)
  ? result
  : [...(result.mainModules || []), ...(result.draftModules || [])];

const mod = moduleList.find(
  (m) =>
    String(m.label || m.title || "").toLowerCase() === moduleName.toLowerCase(),
);
if (!mod) {
  console.error(
    "Module not found. Available:",
    moduleList.map((m) => m.label || m.title),
  );
  process.exit(1);
}

const body = buildTimesheetPayload({
  user_id: user.user_id,
  userRoleID: user.userRoleID,
  date,
  type: "working",
  entries: [
    {
      project_id: project.value,
      project_name: project.label,
      module_id: mod.value,
      module_name: mod.label || mod.title,
      task,
      start_time: start,
      end_time: end,
      billable: false,
      consider_bill: "bill",
    },
  ],
});

const created = await apiPost("/api/timesheet/create", body);
console.log(JSON.stringify(created, null, 2));
if (!created?.success) process.exit(1);
