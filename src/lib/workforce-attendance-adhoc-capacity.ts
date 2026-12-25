/** Calendar capacity for aggregate WORK_DAYS when paid ad hoc exclusions reserve days. */

export function inclusiveDateCount(from: string, to: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || to < from) return 0;
  let count = 0;
  for (let cursor = new Date(`${from}T00:00:00Z`); cursor <= new Date(`${to}T00:00:00Z`); cursor.setUTCDate(cursor.getUTCDate() + 1)) {
    count += 1;
  }
  return count;
}

export function paidExclusionDatesInRange(
  paidExclusionKeys: ReadonlySet<string>,
  workforceId: string,
  stationId: string,
  from: string,
  to: string
) {
  if (!workforceId || !stationId || !from || !to || to < from) return [] as string[];
  const dates: string[] = [];
  for (let cursor = new Date(`${from}T00:00:00Z`); cursor <= new Date(`${to}T00:00:00Z`); cursor.setUTCDate(cursor.getUTCDate() + 1)) {
    const date = cursor.toISOString().slice(0, 10);
    if (paidExclusionKeys.has(`${workforceId}|${stationId}|${date}`)) dates.push(date);
  }
  return dates;
}

/** Maximum WORK_DAYS that can coexist with paid ad hoc exclusions in the same inclusive range. */
export function maxWorkDaysWithPaidExclusions(calendarDays: number, paidExclusionCount: number) {
  if (!Number.isFinite(calendarDays) || calendarDays < 0) return 0;
  if (!Number.isFinite(paidExclusionCount) || paidExclusionCount <= 0) return calendarDays;
  return Math.max(0, calendarDays - paidExclusionCount);
}

/**
 * Payable aggregate attendance days after reserving paid ad hoc exclusions.
 * Caps silently so a later full-day ad hoc payment cannot leave Configuration incomplete.
 */
export function clampAggregateWorkDaysQuantity(quantity: number, calendarDays: number, paidExclusionCount: number) {
  const maxQuantity = maxWorkDaysWithPaidExclusions(calendarDays, paidExclusionCount);
  if (!Number.isFinite(quantity) || quantity < 0) return 0;
  return quantity > maxQuantity ? maxQuantity : quantity;
}

export function workDaysExceedsPaidExclusionCapacity(input: {
  quantity: number;
  from: string;
  to: string;
  paidExclusionCount: number;
}) {
  const calendarDays = inclusiveDateCount(input.from, input.to);
  if (!calendarDays) return false;
  return Number(input.quantity) > maxWorkDaysWithPaidExclusions(calendarDays, input.paidExclusionCount);
}

export type AttendancePaidExclusionCapacityIssue = {
  rowNumber: number | null;
  dropxId: string | null;
  message: string;
};

/** Reject WORK_DAYS uploads that leave no room for existing paid ad hoc exclusions. */
export function validateAttendanceImportPaidExclusionCapacity(
  rows: Array<{
    rowNumber: number;
    dropxId: string;
    action: string;
    inputType: string;
    fieldCode?: string | null;
    attendanceBasis?: string | null;
    numericValue?: number | null;
    workDays?: number | null;
    workforceId?: string | null;
    locationId?: string | null;
    effectiveFrom?: string | null;
    effectiveTo?: string | null;
  }>,
  paidExclusionKeys: ReadonlySet<string>
): AttendancePaidExclusionCapacityIssue[] {
  const issues: AttendancePaidExclusionCapacityIssue[] = [];
  for (const row of rows) {
    if (row.action === "CLEAR" || row.inputType !== "ATTENDANCE") continue;
    const basis = row.attendanceBasis
      || (String(row.fieldCode ?? "").toUpperCase() === "WORK_DAYS" ? "days" : null);
    if (basis !== "days") continue;
    const quantity = row.workDays ?? row.numericValue;
    const workforceId = String(row.workforceId ?? "");
    const stationId = String(row.locationId ?? "");
    const from = String(row.effectiveFrom ?? "");
    const to = String(row.effectiveTo ?? "");
    if (quantity == null || !workforceId || !stationId || !from || !to) continue;
    const paidExclusionCount = paidExclusionDatesInRange(paidExclusionKeys, workforceId, stationId, from, to).length;
    if (!paidExclusionCount) continue;
    const calendarDays = inclusiveDateCount(from, to);
    const maxQuantity = maxWorkDaysWithPaidExclusions(calendarDays, paidExclusionCount);
    if (Number(quantity) > maxQuantity) {
      issues.push({
        rowNumber: row.rowNumber,
        dropxId: row.dropxId || null,
        message: `WORK_DAYS VALUE cannot exceed ${maxQuantity} days for this range because ${paidExclusionCount} paid ad hoc day${paidExclusionCount === 1 ? " is" : "s are"} already excluded.`
      });
    }
  }
  return issues;
}
