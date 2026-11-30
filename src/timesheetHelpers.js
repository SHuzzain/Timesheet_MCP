import dayjs from "dayjs";

const ONE_BY_SIXTY = 1 / 60;

/**
 * Hours between two dayjs/ISO values (same formula as the Timesheet UI).
 */
export function hoursBetween(start, end) {
  if (!start || !end) return 0;
  const milliSec = dayjs(end).valueOf() - dayjs(start).valueOf();
  const minutes = milliSec / (1000 * 60);
  const hours = minutes * ONE_BY_SIXTY;
  return hours > 0 ? Number(hours.toFixed(2)) : 0;
}

/**
 * Combine YYYY-MM-DD + HH:mm into an ISO datetime on that calendar day.
 */
export function combineDateAndTime(dateStr, timeHm) {
  const [h, m] = String(timeHm).split(":").map((n) => Number(n));
  if (Number.isNaN(h) || Number.isNaN(m)) {
    throw new Error(`Invalid time "${timeHm}". Use HH:mm (24h).`);
  }
  return dayjs(dateStr)
    .hour(h)
    .minute(m)
    .second(0)
    .millisecond(0)
    .toISOString();
}

export function monthNameFromDate(dateStr) {
  return dayjs(dateStr).format("MMMM");
}

export function yearFromDate(dateStr) {
  return dayjs(dateStr).year();
}

/**
 * Build timesheet_data rows the API expects from agent-friendly entries.
 */
export function buildTimesheetData(dateStr, entries = []) {
  return entries.map((entry) => {
    const startIso = combineDateAndTime(dateStr, entry.start_time);
    const endIso = combineDateAndTime(dateStr, entry.end_time);
    const individual_hours = hoursBetween(startIso, endIso);
    const consider_bill = entry.consider_bill || (entry.billable === false ? "nonbill" : "bill");

    return {
      project_id: entry.project_id,
      project_name: entry.project_name ?? null,
      module_id: entry.module_id,
      module_name: entry.module_name ?? null,
      task: entry.task,
      leave_duration: null,
      billable: Boolean(entry.billable),
      time_spent: [startIso, endIso],
      consider_bill,
      individual_hours,
      task_type: false,
      customModule: false,
      LeaveType: false,
    };
  });
}

export function calculateBillableTotals(timesheetData) {
  let bill = 0;
  let nonbill = 0;

  for (const itm of timesheetData) {
    const hrs = hoursBetween(itm?.time_spent?.[0], itm?.time_spent?.[1]);
    if (itm.billable === true && itm.consider_bill === "bill") {
      bill += hrs;
    } else if (
      itm.billable === false &&
      itm.consider_bill === "bill" &&
      itm.project_id !== 1
    ) {
      nonbill += hrs;
    }
  }

  return {
    total_billable_hours: Number(bill.toFixed(2)) || 0,
    total_nonBillable_hours: Number(nonbill.toFixed(2)) || 0,
  };
}

export function sumTotalHours(timesheetData) {
  return Number(
    timesheetData
      .reduce(
        (sum, row) =>
          sum + (Number(row.individual_hours) || hoursBetween(row?.time_spent?.[0], row?.time_spent?.[1])),
        0,
      )
      .toFixed(2),
  );
}

/**
 * Build full create/update body for /api/timesheet/create|edit.
 */
export function buildTimesheetPayload({
  user_id,
  userRoleID,
  date,
  entries,
  type = "working",
  id,
}) {
  const dateStr = dayjs(date).format("YYYY-MM-DD");
  const timesheet_data = buildTimesheetData(dateStr, entries);
  const totals = calculateBillableTotals(timesheet_data);
  const total_hours = sumTotalHours(timesheet_data);

  const body = {
    user_id,
    userRoleID,
    date: dateStr,
    month: monthNameFromDate(dateStr),
    year: yearFromDate(dateStr),
    type,
    timesheet_data,
    total_hours,
    ...totals,
    is_approved: null,
  };

  if (id != null) body.id = id;
  return body;
}

/**
 * Find an existing timesheet row id for a calendar date in a /get result list.
 */
export function findTimesheetForDate(rows, dateStr) {
  const target = dayjs(dateStr).format("YYYY-MM-DD");
  const list = Array.isArray(rows) ? rows : [];
  return (
    list.find((row) => dayjs(row.date).format("YYYY-MM-DD") === target) || null
  );
}
