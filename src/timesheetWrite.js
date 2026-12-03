import { apiPost } from "./apiClient.js";
import {
  assertDateNotFuture,
  assertSaneTimesheetEntries,
  assertWritableTimesheetRow,
  buildTimesheetPayload,
  calendarDateInTz,
  collectScheduleWarnings,
  compareTimesheetEntries,
  entryFromStored,
  findTimesheetById,
  findTimesheetForDate,
  monthNameFromDate,
  normalizeTimesheetRows,
  yearFromDate,
} from "./timesheetHelpers.js";

function flattenModules(modulesPayload) {
  if (Array.isArray(modulesPayload)) return modulesPayload;
  return [
    ...(modulesPayload?.mainModules || []),
    ...(modulesPayload?.draftModules || []),
  ];
}

export async function assertEntriesBelongToUser(session, entries = []) {
  const projectsPayload = await apiPost("/api/project/userProject", {
    id: session.user_id,
    userRoleID: session.userRoleID,
  });
  if (!projectsPayload?.success) {
    throw new Error(projectsPayload?.message || "Failed to verify projects");
  }
  const allowedProjects = new Set(
    (projectsPayload.result || []).map((p) => Number(p.value)),
  );
  const moduleCache = new Map();

  for (const entry of entries) {
    const project_id = Number(entry.project_id);
    const module_id = Number(entry.module_id);
    if (!allowedProjects.has(project_id)) {
      throw new Error(
        `project_id ${project_id} is not assigned to this user. Call list_my_projects.`,
      );
    }
    if (!moduleCache.has(project_id)) {
      const modPayload = await apiPost("/api/module/userModule", {
        id: session.user_id,
        userRoleID: session.userRoleID,
        project_id,
      });
      if (!modPayload?.success) {
        throw new Error(
          modPayload?.message ||
            `Failed to verify modules for project ${project_id}`,
        );
      }
      const mods = flattenModules(modPayload.result).map((m) =>
        Number(m.value),
      );
      moduleCache.set(project_id, new Set(mods));
    }
    if (!moduleCache.get(project_id).has(module_id)) {
      throw new Error(
        `module_id ${module_id} is not valid for project ${project_id}. Call list_my_modules.`,
      );
    }
  }
}

export async function fetchMonthRows(session, dateStr) {
  const month = monthNameFromDate(dateStr);
  const year = yearFromDate(dateStr);
  const payload = await apiPost("/api/timesheet/get", {
    user_id: session.user_id,
    month,
    year,
  });
  return {
    month,
    year,
    rows: normalizeTimesheetRows(payload?.result),
    payload,
  };
}

export async function resolveExistingRow(session, { date, id } = {}) {
  const { month, year, rows } = await fetchMonthRows(session, date);
  let existing =
    id != null
      ? findTimesheetById(rows, id)
      : findTimesheetForDate(rows, date);

  if (id != null && !existing?.id) {
    const byDate = findTimesheetForDate(rows, date);
    throw new Error(
      byDate?.id
        ? `id ${id} not found for ${calendarDateInTz(date)}; that date's id is ${byDate.id}. Retry with id=${byDate.id}.`
        : `id ${id} not found for ${month} ${year}. Call prepare_timesheet_put first.`,
    );
  }

  if (existing?.id) {
    assertWritableTimesheetRow(existing, {
      user_id: session.user_id,
      id: existing.id,
      date,
    });
  }

  return { month, year, rows, existing: existing?.id ? existing : null };
}

export async function requireOwnedWritableRow(session, { id, date }) {
  const { month, year, rows } = await fetchMonthRows(session, date);
  let row = findTimesheetById(rows, id);
  if (!row?.id) {
    const byDate = findTimesheetForDate(rows, date);
    if (byDate?.id) {
      throw new Error(
        `Timesheet id ${id} was not found for ${date}. That date's id is ${byDate.id}. Prefer put_timesheet.`,
      );
    }
    const ids = rows.map((r) => r?.id).filter(Boolean).slice(0, 20);
    throw new Error(
      `Timesheet id ${id} not found for ${month} ${year}. Available ids: ${ids.join(", ") || "none"}.`,
    );
  }
  return assertWritableTimesheetRow(row, { user_id: session.user_id, id, date });
}

async function editOrCreate(session, body, existing) {
  if (existing?.id) {
    body.id = existing.id;
    const payload = await apiPost("/api/timesheet/edit", body);
    if (!payload?.success) {
      throw Object.assign(new Error(payload?.message || "Update failed"), {
        payload,
      });
    }
    return { action: "updated", payload, timesheet_id: body.id };
  }

  const payload = await apiPost("/api/timesheet/create", body);
  if (payload?.success) {
    return {
      action: "created",
      payload,
      timesheet_id: payload.result?.id || body.id,
    };
  }

  const msg = String(payload?.message || "");
  if (!/already exist/i.test(msg)) {
    throw Object.assign(new Error(payload?.message || "Create failed"), {
      payload,
    });
  }

  const { rows } = await fetchMonthRows(session, body.date);
  const again = findTimesheetForDate(rows, body.date);
  if (!again?.id) {
    const sample = rows.slice(0, 10).map((r) => ({ id: r?.id, date: r?.date }));
    throw Object.assign(
      new Error(
        `Timesheet already exists for ${body.date} but id lookup failed. Sample: ${JSON.stringify(sample)}.`,
      ),
      { payload },
    );
  }
  assertWritableTimesheetRow(again, {
    user_id: session.user_id,
    date: body.date,
  });
  body.id = again.id;
  const editPayload = await apiPost("/api/timesheet/edit", body);
  if (!editPayload?.success) {
    throw Object.assign(new Error(editPayload?.message || "Update failed"), {
      payload: editPayload,
    });
  }
  return { action: "updated", payload: editPayload, timesheet_id: body.id };
}

export async function verifySavedDay(session, date, requestedTimesheetData) {
  const { rows } = await fetchMonthRows(session, date);
  const savedRow = findTimesheetForDate(rows, date);
  if (!savedRow) {
    return {
      verified: false,
      mismatches: [
        {
          type: "missing_day",
          message: `No timesheet found for ${calendarDateInTz(date)} after save.`,
        },
      ],
      saved: null,
    };
  }
  const comparison = compareTimesheetEntries(
    requestedTimesheetData,
    savedRow.timesheet_data,
  );
  return {
    ...comparison,
    timesheet_id: savedRow.id,
    saved_total_hours: savedRow.total_hours,
    saved_entries: (savedRow.timesheet_data || []).map(entryFromStored),
  };
}

/**
 * Shared prepare path: validate + resolve id + soft schedule warnings.
 */
export async function prepareTimesheetDay(
  session,
  { date, entries, type = "working", expected_hours } = {},
) {
  assertDateNotFuture(date);
  await assertEntriesBelongToUser(session, entries);
  const body = buildTimesheetPayload({
    user_id: session.user_id,
    userRoleID: session.userRoleID,
    date,
    entries,
    type,
  });
  assertSaneTimesheetEntries(body.timesheet_data);
  const schedule_warnings = collectScheduleWarnings(body.timesheet_data, {
    expected_hours,
  });

  const { rows } = await fetchMonthRows(session, date);
  const existing = findTimesheetForDate(rows, body.date);
  let writable = true;
  let block_reason = null;
  if (existing?.id) {
    try {
      assertWritableTimesheetRow(existing, {
        user_id: session.user_id,
        id: existing.id,
        date: body.date,
      });
    } catch (error) {
      writable = false;
      block_reason = error.message;
    }
  }

  return {
    body,
    existing: existing?.id ? existing : null,
    writable,
    block_reason,
    schedule_warnings,
  };
}

/**
 * Full-day upsert with post-save verification.
 * Always checks project/module membership (no silent skip).
 */
export async function putTimesheetDay(
  session,
  { date, entries, type = "working", id, expected_hours } = {},
) {
  assertDateNotFuture(date);
  await assertEntriesBelongToUser(session, entries);
  const body = buildTimesheetPayload({
    user_id: session.user_id,
    userRoleID: session.userRoleID,
    date,
    entries,
    type,
  });
  assertSaneTimesheetEntries(body.timesheet_data);
  const schedule_warnings = collectScheduleWarnings(body.timesheet_data, {
    expected_hours,
  });

  const { existing } = await resolveExistingRow(session, { date, id });
  const saved = await editOrCreate(session, body, existing);
  const verification = await verifySavedDay(
    session,
    body.date,
    body.timesheet_data,
  );

  return {
    ...saved,
    body,
    schedule_warnings,
    verification,
  };
}

/**
 * Patch one entry by index on an existing day, then full-day save + verify.
 */
export async function patchTimesheetEntry(
  session,
  {
    date,
    entry_index,
    patch = {},
    id,
    expected_hours,
  } = {},
) {
  assertDateNotFuture(date);
  const { existing } = await resolveExistingRow(session, { date, id });
  if (!existing?.id) {
    throw new Error(
      `No timesheet for ${calendarDateInTz(date)} to patch. Use put_timesheet to create the day first.`,
    );
  }

  const current = Array.isArray(existing.timesheet_data)
    ? existing.timesheet_data.map(entryFromStored)
    : [];
  if (
    !Number.isInteger(entry_index) ||
    entry_index < 0 ||
    entry_index >= current.length
  ) {
    throw new Error(
      `entry_index ${entry_index} out of range (0..${Math.max(0, current.length - 1)}).`,
    );
  }

  const next = current.map((e, i) => {
    if (i !== entry_index) return e;
    return {
      ...e,
      ...(patch.project_id != null ? { project_id: patch.project_id } : {}),
      ...(patch.module_id != null ? { module_id: patch.module_id } : {}),
      ...(patch.project_name != null
        ? { project_name: patch.project_name }
        : {}),
      ...(patch.module_name != null ? { module_name: patch.module_name } : {}),
      ...(patch.task != null ? { task: patch.task } : {}),
      ...(patch.start_time != null ? { start_time: patch.start_time } : {}),
      ...(patch.end_time != null ? { end_time: patch.end_time } : {}),
      ...(patch.billable != null ? { billable: patch.billable } : {}),
      ...(patch.consider_bill != null
        ? { consider_bill: patch.consider_bill }
        : {}),
    };
  });

  return putTimesheetDay(session, {
    date,
    entries: next,
    type: existing.type || "working",
    id: existing.id,
    expected_hours,
  });
}
