import { preferredDirectPayAttendance, type DirectPayAttendance } from "./direct-workforce-pay.ts";
import { normalizeHelperBiometricId } from "./helper-payout.ts";

export type AttendanceDay = { date: string; status: string; punchIn: string | null; punchOut: string | null };
export type DailyRecord = DirectPayAttendance & {
  location_id: string | null; punch_in_location_id: string | null; punch_out_location_id: string | null;
  workforce_id: string | null; employee_id: string | null; contractor_id: string | null;
  field_executive_id: string | null; worker_type: string | null; enrolment_id: string | null;
};
export type Enrolment = {
  enrolment_id: string; account_id: string | null; profile_type: string | null;
  effective_from: string; effective_to: string | null;
};

export function validRange(from: string, to: string, today: string) {
  return [from, to].every(d => /^\d{4}-\d\d-\d\d$/.test(d) && Number.isFinite(Date.parse(d))
    && new Date(d).toISOString().slice(0,10) === d)
    && from <= to && to <= today && Date.parse(to) - Date.parse(from) <= 365 * 86400000;
}

export function dateOffset(day: string, offset: number) {
  return new Date(Date.parse(day) + offset * 86400000).toISOString().slice(0,10);
}

const labels: Record<string, string> = {
  P: "Present", PRESENT: "Present", A: "Absent", ABSENT: "Absent", HD: "Half day",
  WO: "Weekly off", H: "Holiday", L: "Leave", WFH: "WFH", U: "Review", PENDING: "Pending"
};

export function attendanceDays(input: {
  from: string; to: string; joined: string | null; lastDay: string | null;
  personId: string; allowed: Set<string> | null; rows: DailyRecord[];
  helperOwners?: Enrolment[];
}): AttendanceDay[] {
  const { from, to, joined, lastDay, personId, allowed, rows, helperOwners } = input;
  const best = new Map<string, DirectPayAttendance>();
  const conflicts = new Set<string>();
  for (const row of rows) {
    const day = row.punch_date;
    if (day < from || day > to) continue;
    if (allowed && (!row.location_id || !allowed.has(row.location_id)
      || [row.punch_in_location_id, row.punch_out_location_id].some(id => id && !allowed.has(id)))) continue;
    if (helperOwners) {
      if (!row.enrolment_id) continue;
      const owners = helperOwners.filter(e => normalizeHelperBiometricId(e.enrolment_id) === normalizeHelperBiometricId(row.enrolment_id)
        && e.effective_from <= day && (!e.effective_to || e.effective_to >= day));
      const mine = (e: Enrolment) => e.account_id === personId && e.profile_type === "worker";
      if (!owners.some(mine)) continue;
      if (!owners.every(mine) || row.workforce_id || row.employee_id || row.contractor_id || row.field_executive_id
        || (row.worker_type && row.worker_type !== "individual_contract")) {
        conflicts.add(day);
        continue;
      }
    } else if (row.workforce_id && row.workforce_id !== personId) continue;
    best.set(day, preferredDirectPayAttendance(best.get(day), row));
  }
  const days: AttendanceDay[] = [];
  for (let date = to; date >= from; date = dateOffset(date,-1)) {
    const row = best.get(date);
    const unavailable = joined && date < joined ? "Before joining" : lastDay && date > lastDay ? "After exit"
      : conflicts.has(date) ? "Check ID" : null;
    const code = row?.status?.trim().toUpperCase() || "";
    const status = unavailable ?? (!row ? "No record"
      : code === "A" && (row.in_time || row.out_time) ? "Review"
      : Object.hasOwn(labels, code) ? labels[code] : code || "Review");
    days.push({date, status, punchIn: unavailable ? null : row?.in_time ?? null, punchOut: unavailable ? null : row?.out_time ?? null});
  }
  return days;
}
