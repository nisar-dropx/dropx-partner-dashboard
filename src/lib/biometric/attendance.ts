import { rosterNight, closesOddNight } from "./night-window";
import { supabaseAdmin } from "../supabase-admin";
import {
  buildHistoricalBiometricOwnershipWindows,
  type HistoricalBiometricMapping
} from "./attendance-reconciliation-policy";
import {
  biometricEnrolmentIdCandidates,
  biometricCandidateOwnerKey,
  isSameBiometricOwner,
  normalizeBiometricEnrolmentId,
  resolveBiometricCandidate,
  type BiometricEnrolmentCandidate
} from "./enrolment-resolution";
import {
  buildAttendancePunchMergePlan,
  historicalBackfillHealth,
  isPendingAttendanceReviewPunch,
  RECONCILIATION_PROMOTABLE_PUNCH_FILTER,
  selectAttendancePunchSummaryRows,
  shouldClearStalePresentDaily,
  type HistoricalBackfillDaily,
  type HistoricalBackfillPunch
} from "./attendance-rebuild-policy";
import { wfhCreditState, wfhCreditLabel, type WfhCreditState } from "../wfh-attendance-credit";
import { regularizationPermissionWaivers } from "./regularization-permission-waivers";
import { formatShiftClock, preferActiveRosterRow, preferActiveRosterRowsByKey, type RosterPlanPreference } from "../roster-plan-preference";
import {
  buildWeeklyRosterIndex,
  isoWeekday as weeklyIsoWeekday,
  weeklyRosterValueForDate,
  type WeeklyRosterVersion
} from "../weekly-roster";
import { chunkedValues } from "../bounded-concurrency";
import { loadPostgrestInFilterBatches } from "../postgrest-in-filter-batching";
import { readAllRows } from "../supabase-pagination";

export type AttendanceReportType =
  | "performance"
  | "in_out"
  | "present"
  | "absent"
  | "late_in"
  | "early_out"
  | "mis_punch";

export type AttendanceReportRow = {
  enrolmentId: string;
  workerCode: string;
  workerName: string;
  workerType: string;
  locationId: string | null;
  location: string;
  designation: string;
  shiftName: string;
  shiftCode: string;
  shiftSource: string;
  scheduledStart: string;
  scheduledEnd: string;
  scheduledMinutes: number;
  punchDate: string;
  inTime: string;
  outTime: string;
  punchTimes: string[];
  workHours: string;
  punchCount: number;
  status: string;
  attendanceStatus: string;
  lateMinutes: number;
  earlyOutMinutes: number;
  remark: string;
  workMode: "onsite" | "wfh" | "business_trip";
  wfhCreditState?: WfhCreditState | null;
  deviceSerial: string;
  labels: Record<string, string>;
};

type PunchRow = {
  enrolment_id: string;
  punch_date: string;
  punch_time: string;
  punch_label: string;
  device_serial: string | null;
  calculated: boolean;
};

type BiometricWorkerLookupRow = {
  id: string;
  biometric_id: string | null;
  designation?: string | null;
  designation_id?: string | null;
  dropx_id?: string | null;
  employee_code?: string | null;
  full_name: string | null;
  location_id: string | null;
};

type BiometricWorkerLookup = BiometricWorkerLookupRow & {
  profileType: "employee" | "field_executive" | "contractor" | "vendor" | "worker" | "helper" | "picker";
};

type DailyRow = {
  enrolment_id: string;
  worker_type: string | null;
  punch_date: string;
  in_time: string | null;
  out_time: string | null;
  punch_count: number | null;
  work_minutes: number | null;
  status: string | null;
  remark: string | null;
  work_mode: string | null;
  wfh_scheduled_start_at?: string | null;
  wfh_scheduled_end_at?: string | null;
  wfh_credit_finalized_at?: string | null;
  employee_id: string | null;
  field_executive_id: string | null;
  location_id: string | null;
  employee_code: string | null;
  station_code: string | null;
  worker_name: string | null;
  in_source?: string | null;
  out_source?: string | null;
  manual_in_request_id?: string | null;
  manual_out_request_id?: string | null;
};

type EmployeeLookupRow = {
  id: string;
  employee_code: string | null;
  full_name: string | null;
  designation_id: string | null;
  org_position_id?: string | null;
};

type ExecutiveLookupRow = {
  id: string;
  dropx_id: string | null;
  full_name: string | null;
  designation: string | null;
};

type DesignationLookupRow = {
  id: string;
  code: string | null;
  name: string | null;
};

type LocationLookupRow = {
  id: string;
  station_code: string | null;
  station_name: string | null;
};

type DailyWorkerSnapshot = {
  workerCode: string | null;
  workerName: string | null;
  stationCode: string | null;
};

function isMissingColumnError(error: { message?: string; code?: string } | null | undefined) {
  if (!error) return false;
  const message = error.message?.toLowerCase() ?? "";
  return error.code === "42703" || message.includes("does not exist") || message.includes("schema cache");
}

/** Dual `.in()` filters on UUID lists routinely exceed PostgREST/gateway URL limits (~16KB). */
const ROSTER_PLAN_IN_BATCH_SIZE = 25;
const ROSTER_WORKER_IN_BATCH_SIZE = 80;

async function loadWeeklyRosterEntriesForWorkers({
  companyId,
  planIds,
  workerIds,
  shiftColumns
}: {
  companyId: string;
  planIds: string[];
  workerIds: string[];
  shiftColumns: string;
}) {
  if (!supabaseAdmin || !planIds.length || !workerIds.length) {
    return { data: [] as Array<Record<string, unknown>>, error: null as { message: string } | null };
  }
  const admin = supabaseAdmin;
  const rows: Array<Record<string, unknown>> = [];
  for (const planChunk of chunkedValues(planIds, ROSTER_PLAN_IN_BATCH_SIZE)) {
    const batch = await loadPostgrestInFilterBatches({
      values: workerIds,
      batchSize: ROSTER_WORKER_IN_BATCH_SIZE,
      loadBatch: (workerChunk) =>
        admin
          .from("hr_roster_entries")
          .select(`plan_id,worker_type,worker_id,roster_date,day_type,hr_shifts(${shiftColumns})`)
          .eq("company_id", companyId)
          .in("plan_id", planChunk)
          .in("worker_id", workerChunk)
    });
    if (batch.error) return { data: rows, error: batch.error };
    rows.push(...((batch.data ?? []) as unknown as Array<Record<string, unknown>>));
  }
  return { data: rows, error: null as { message: string } | null };
}

function normalizeDailyRows(rows: Partial<DailyRow>[]): DailyRow[] {
  return rows.map((row) => ({
    enrolment_id: String(row.enrolment_id ?? ""),
    worker_type: row.worker_type ?? null,
    punch_date: String(row.punch_date ?? ""),
    in_time: row.in_time ?? null,
    out_time: row.out_time ?? null,
    punch_count: row.punch_count ?? 0,
    work_minutes: row.work_minutes ?? 0,
    status: row.status ?? "P",
    remark: row.remark ?? null,
    work_mode: row.work_mode ?? "onsite",
    wfh_scheduled_start_at: row.wfh_scheduled_start_at ?? null,
    wfh_scheduled_end_at: row.wfh_scheduled_end_at ?? null,
    wfh_credit_finalized_at: row.wfh_credit_finalized_at ?? null,
    employee_id: row.employee_id ?? null,
    field_executive_id: row.field_executive_id ?? null,
    location_id: row.location_id ?? null,
    employee_code: row.employee_code ?? null,
    station_code: row.station_code ?? null,
    worker_name: row.worker_name ?? null,
    in_source: row.in_source ?? null,
    out_source: row.out_source ?? null,
    manual_in_request_id: row.manual_in_request_id ?? null,
    manual_out_request_id: row.manual_out_request_id ?? null
  })).filter((row) => row.enrolment_id && row.punch_date);
}

function isManualRegularizationDay(row: DailyRow) {
  return row.in_source === "manual_regularization"
    || row.out_source === "manual_regularization"
    || Boolean(row.manual_in_request_id || row.manual_out_request_id)
    || /attendance regularized/i.test(String(row.remark ?? ""));
}

function normalizeBiometricId(value: string | null | undefined) {
  return normalizeBiometricEnrolmentId(value) || "0";
}

function biometricIdVariants(values: string[]) {
  return Array.from(new Set(values.flatMap((value) => biometricEnrolmentIdCandidates(value))));
}

/** Prefer the enrolment spelling that already holds the richest day summary. */
function preferEnrolmentDailyRow(left: DailyRow, right: DailyRow) {
  const leftRegularized = isManualRegularizationDay(left) ? 1 : 0;
  const rightRegularized = isManualRegularizationDay(right) ? 1 : 0;
  if (leftRegularized !== rightRegularized) return rightRegularized > leftRegularized ? right : left;
  const leftScore =
    Number(left.punch_count ?? 0) * 100 +
    Number(Boolean(left.out_time)) * 10 +
    String(left.enrolment_id).length;
  const rightScore =
    Number(right.punch_count ?? 0) * 100 +
    Number(Boolean(right.out_time)) * 10 +
    String(right.enrolment_id).length;
  return rightScore > leftScore ? right : left;
}

/**
 * Biometric devices / master sync sometimes store the same worker under both
 * cleaned (`230878`) and zero-padded (`00230878`) enrolment ids. Collapse those
 * duplicate daily rows before building the Connect/People attendance report.
 */
function mergeDailyRowsAcrossEnrolmentVariants(dailyRows: DailyRow[]) {
  const groups = new Map<string, DailyRow>();
  for (const row of dailyRows) {
    const key = `${normalizeBiometricId(row.enrolment_id)}:${row.punch_date}`;
    const existing = groups.get(key);
    groups.set(key, existing ? preferEnrolmentDailyRow(existing, row) : row);
  }
  return Array.from(groups.values()).sort((left, right) =>
    right.punch_date.localeCompare(left.punch_date) || left.enrolment_id.localeCompare(right.enrolment_id)
  );
}

function punchesForDailyRow(
  row: DailyRow,
  punchesByKey: Map<string, PunchRow[]>
) {
  const merged = biometricIdVariants([row.enrolment_id]).flatMap(
    (enrolmentId) => punchesByKey.get(`${enrolmentId}:${row.punch_date}`) ?? []
  );
  const seen = new Set<string>();
  return merged
    .filter((punch) => {
      const stamp = String(punch.punch_time ?? "");
      if (!stamp || seen.has(stamp)) return false;
      seen.add(stamp);
      return true;
    })
    .sort((left, right) => String(left.punch_time).localeCompare(String(right.punch_time)));
}

export function istDate(value: Date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    day: "2-digit",
    month: "2-digit",
    timeZone: "Asia/Kolkata",
    year: "numeric"
  }).formatToParts(value);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function addIsoDateDays(date: string, days: number) {
  const parsed = new Date(`${date}T00:00:00Z`);
  parsed.setUTCDate(parsed.getUTCDate() + days);
  return parsed.toISOString().slice(0, 10);
}

function istDateTime(date: string, time: string) {
  const clock = formatShiftClock(time);
  const normalizedTime = clock === "--:--" ? "00:00:00" : `${clock}:00`;
  return new Date(`${date}T${normalizedTime}+05:30`);
}

type ShiftWindow = {
  startTime: string;
  endTime: string;
  breakMinutes: number;
};

type ShiftDefinition = {
  id?: string | null;
  code?: string | null;
  name?: string | null;
  start_time?: string | null;
  end_time?: string | null;
  break_minutes?: number | null;
  grace_in_minutes?: number | null;
  grace_out_minutes?: number | null;
};

type ShiftSchedule = {
  shift: ShiftDefinition | null;
  source: "Roster" | "Unassigned" | "Holiday" | "Offboarded";
  dayType: string;
};

function isoWeekday(value: string) {
  return weeklyIsoWeekday(value);
}

function rosterWorkerType(profileType: string | null | undefined): "employee" | "contractor" {
  return profileType === "employee" ? "employee" : "contractor";
}

type AttendanceRules = {
  attendance_grace_minutes?: number | null;
  below_half_day_treatment?: string | null;
  full_day_minutes?: number | null;
  full_day_percent?: number | null;
  half_day_minutes?: number | null;
  half_day_percent?: number | null;
  no_punch_treatment?: string | null;
  odd_punch_treatment?: string | null;
  partial_day_treatment?: string | null;
  single_punch_treatment?: string | null;
  unassigned_shift_treatment?: string | null;
  work_duration_basis?: string | null;
};

export async function loadWorkerShiftWindow({
  accountId,
  companyId,
  employeeId,
  fieldExecutiveId,
  profileType,
  workDate
}: {
  accountId?: string | null;
  companyId: string;
  employeeId?: string | null;
  fieldExecutiveId?: string | null;
  profileType?: string | null;
  workDate: string;
}): Promise<ShiftWindow | null> {
  if (!supabaseAdmin) return null;
  const admin = supabaseAdmin;
  const isEmployee = profileType === "employee" || Boolean(employeeId);
  const workerId = isEmployee ? (employeeId ?? accountId) : (accountId ?? fieldExecutiveId);
  if (!workerId) return null;

  const roster = await admin
    .from("hr_roster_entries")
    .select("day_type, hr_shifts(start_time, end_time, break_minutes), hr_roster_plans(id,status,roster_kind,effective_from,superseded_at,revision_no,updated_at)")
    .eq("company_id", companyId)
    .eq("worker_id", workerId)
    .eq("roster_date", workDate)
    .limit(20);
  if (!roster.error) {
    const preferred = preferActiveRosterRow(
      (roster.data ?? []) as Array<{
        day_type: string | null;
        hr_shifts: { start_time?: string | null; end_time?: string | null; break_minutes?: number | null } | { start_time?: string | null; end_time?: string | null; break_minutes?: number | null }[] | null;
        hr_roster_plans: RosterPlanPreference | RosterPlanPreference[] | null;
      }>,
      workDate,
      (row) => relationFirst(row.hr_roster_plans)
    );
    if (preferred) {
      const shift = relationFirst(preferred.hr_shifts);
      if (preferred.day_type === "working" && shift?.start_time && shift.end_time) {
        return { startTime: shift.start_time, endTime: shift.end_time, breakMinutes: Math.max(0, Number(shift.break_minutes ?? 0)) };
      }
      if (preferred.day_type && preferred.day_type !== "working") return null;
    }
  }

  const plans = await admin
    .from("hr_roster_plans")
    .select("id,effective_from,superseded_at,revision_no")
    .eq("company_id", companyId)
    .eq("status", "approved")
    .eq("roster_kind", "recurring_weekly")
    .lte("effective_from", workDate);
  if (plans.error) return null;
  const versions = ((plans.data ?? []) as WeeklyRosterVersion[])
    .filter((plan) => !plan.superseded_at || workDate < plan.superseded_at);
  const planIds = versions.map((plan) => plan.id);
  if (!planIds.length) return null;
  const weekly = await loadPostgrestInFilterBatches({
    values: planIds,
    batchSize: ROSTER_PLAN_IN_BATCH_SIZE,
    loadBatch: (planChunk) =>
      admin
        .from("hr_roster_entries")
        .select("plan_id,worker_type,worker_id,day_type,roster_date,hr_shifts(start_time,end_time,break_minutes)")
        .eq("company_id", companyId)
        .eq("worker_id", workerId)
        .in("plan_id", planChunk)
  });
  if (weekly.error) return null;
  const index = buildWeeklyRosterIndex(
    versions,
    ((weekly.data ?? []) as Array<{
      plan_id: string;
      worker_type: string | null;
      worker_id: string;
      day_type: string | null;
      roster_date: string;
      hr_shifts: { start_time?: string | null; end_time?: string | null; break_minutes?: number | null } | { start_time?: string | null; end_time?: string | null; break_minutes?: number | null }[] | null;
    }>).map((entry) => ({
      plan_id: entry.plan_id,
      worker_type: entry.worker_type === "employee" ? "employee" as const : "contractor" as const,
      worker_id: entry.worker_id,
      roster_date: entry.roster_date,
      value: entry
    }))
  );
  const entry = weeklyRosterValueForDate(index, rosterWorkerType(profileType), workerId, workDate);
  if (!entry) return null;
  const shift = relationFirst(entry.hr_shifts);
  return entry.day_type === "working" && shift?.start_time && shift.end_time
    ? { startTime: shift.start_time, endTime: shift.end_time, breakMinutes: Math.max(0, Number(shift.break_minutes ?? 0)) }
    : null;
}

/**
 * Resolves the logical attendance workday for a punch. A post-midnight punch
 * is kept with the prior open shift only while the company's configurable
 * overnight and maximum-work-span limits both allow it.
 */
export async function resolveAttendanceWorkDate({
  biometric = false,
  accountId,
  companyId,
  employeeId,
  enrolmentId,
  fieldExecutiveId,
  profileType,
  punchTime
}: {
  accountId?: string | null;
  companyId: string;
  employeeId?: string | null;
  enrolmentId: string;
  fieldExecutiveId?: string | null;
  profileType?: string | null;
  biometric?: boolean;
  punchTime: Date;
}) {
  if (!supabaseAdmin) return istDate(punchTime);
  const calendarDate = istDate(punchTime);
  const previousDate = addIsoDateDays(calendarDate, -1);
  const settings = await supabaseAdmin
    .from("hr_company_settings")
    .select("overnight_shift_pairing_enabled, overnight_pairing_window_minutes, maximum_daily_minutes")
    .eq("company_id", companyId)
    .maybeSingle();
  if (settings.error || settings.data?.overnight_shift_pairing_enabled === false) return calendarDate;

  const currentDayPunches = await supabaseAdmin
    .from("attendance_punches")
    .select("id")
    .eq("company_id", companyId)
    .in("enrolment_id", biometricIdVariants([enrolmentId]))
    .eq("punch_date", calendarDate)
    .eq("calculated", true)
    .limit(1);
  if (currentDayPunches.error || (currentDayPunches.data?.length ?? 0) > 0) return calendarDate;

  const previousPunches = await supabaseAdmin
    .from("attendance_punches")
    .select("punch_time,account_id,employee_id,profile_type,source")
    .eq("company_id", companyId)
    .in("enrolment_id", biometricIdVariants([enrolmentId]))
    .eq("punch_date", previousDate)
    .eq("calculated", true)
    .order("punch_time", { ascending: true });
  if (previousPunches.error) return calendarDate;
  const previous = previousPunches.data ?? [];
  const maximumDailyMinutes = Math.max(1, Number(settings.data?.maximum_daily_minutes ?? 960));
  // No prior scan can be a late arrival after midnight. Only apply this
  // exception to People profiles within the early hours of a night shift.
  const owner = accountId ?? employeeId;
  const people = biometric && owner && (profileType === "employee" || profileType === "contractor");
  if (people && previous.some(row => (row.account_id ?? row.employee_id) !== owner || row.profile_type !== profileType)) return calendarDate;
  if (!previous.length && (!people || punchTime.getTime() >= istDateTime(calendarDate, "03:00").getTime())) return calendarDate;
  const shift = await loadWorkerShiftWindow({
    accountId,
    companyId,
    employeeId,
    fieldExecutiveId,
    profileType,
    workDate: previousDate
  });
  // Overnight pairing is roster-authoritative. Without an approved roster
  // shift, the scan remains on its actual calendar date for review.
  if (!shift) return calendarDate;

  const shiftStart = istDateTime(previousDate, shift.startTime);
  let shiftEnd = istDateTime(previousDate, shift.endTime);
  if (shiftEnd <= shiftStart) shiftEnd = istDateTime(calendarDate, shift.endTime);
  const pairingWindowMinutes = Math.max(0, Number(settings.data?.overnight_pairing_window_minutes ?? 180));
  if (people && previous.every(row => row.source === "biometric")) {
    const night = rosterNight(previousDate, shift.startTime, shift.endTime, punchTime.getTime(),
      previous.map(row => Date.parse(row.punch_time)), maximumDailyMinutes, pairingWindowMinutes);
    if (night !== null) return night ? previousDate : calendarDate;
  }
  if (!previous.length) return calendarDate;
  const elapsedMinutes = (punchTime.getTime() - Date.parse(previous[0].punch_time)) / 60000;
  if (elapsedMinutes <= 0 || elapsedMinutes > maximumDailyMinutes) return calendarDate;
  const latestScheduledCheckout = shiftEnd.getTime() + pairingWindowMinutes * 60000;
  return punchTime.getTime() <= latestScheduledCheckout ? previousDate : calendarDate;
}

export function formatTime(value: string | Date | null | undefined) {
  if (!value) return "--:--";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "--:--";
  return new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "Asia/Kolkata"
  }).format(date);
}

export function formatDuration(minutes: number | null | undefined) {
  const safeMinutes = Math.max(0, Number(minutes ?? 0));
  const hours = Math.floor(safeMinutes / 60);
  const mins = safeMinutes % 60;
  return `${String(hours).padStart(2, "0")}:${String(mins).padStart(2, "0")}`;
}

export function punchLabel(position: number) {
  const safePosition = Math.max(1, Math.trunc(position));
  const pair = Math.ceil(safePosition / 2);
  return safePosition % 2 === 1 ? `In${pair}` : `Out${pair}`;
}

function relationFirst<T>(value: T | T[] | null | undefined): T | null {
  return Array.isArray(value) ? value[0] ?? null : value ?? null;
}

function formatClock(value: string | null | undefined) {
  return formatShiftClock(value);
}

function clockMinutes(value: string | null | undefined) {
  const [hours, minutes] = String(value ?? "").split(":").map(Number);
  return Number.isFinite(hours) && Number.isFinite(minutes) ? hours * 60 + minutes : null;
}

function scheduledDuration(shift: ShiftDefinition | null) {
  const start = clockMinutes(shift?.start_time);
  const end = clockMinutes(shift?.end_time);
  if (start == null || end == null) return 0;
  const elapsed = end <= start ? end + 1440 - start : end - start;
  return Math.max(0, elapsed - Math.max(0, Number(shift?.break_minutes ?? 0)));
}

function treatmentLabel(value: string | null | undefined, fallback: string) {
  const normalized = String(value ?? "").trim().toLowerCase();
  if (normalized === "absent") return "Absent";
  if (normalized === "half_day" || normalized === "half day") return "Half Day";
  if (normalized === "full_day" || normalized === "full day") return "Full Day";
  if (normalized === "present") return "Present";
  if (normalized === "review" || normalized === "needs_review") return "Needs Review";
  return fallback;
}

function attendanceDayStatus({
  dayType,
  punchCount,
  rules,
  scheduledMinutes,
  status,
  workMinutes
}: {
  dayType: string;
  punchCount: number;
  rules: AttendanceRules;
  scheduledMinutes: number;
  status: string;
  workMinutes: number;
}) {
  if (dayType === "offboarded") {
    return punchCount > 0 ? "Present (Offboarded)" : "Offboarded";
  }
  const restDay = Boolean(dayType && dayType !== "working" && dayType !== "unassigned");
  const dayLabel = restDay ? dayType.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase()) : "";
  // A week off worked with both punches is scored on its hours below, the way
  // People payroll pays it. Every other rest day keeps its own label.
  if (restDay && !(dayType === "weekly_off" && punchCount >= 2)) {
    return punchCount > 0 ? `Present (${dayLabel})` : dayLabel;
  }
  if (!restDay) {
    if (status === "A" || punchCount === 0) return treatmentLabel(rules.no_punch_treatment, "Absent");
    if (punchCount === 1) return treatmentLabel(rules.single_punch_treatment, "Needs Review");
    if (punchCount % 2 === 1 && rules.odd_punch_treatment !== "first_last") {
      return treatmentLabel(rules.odd_punch_treatment, "Needs Review");
    }
  }

  const percentageBasis = String(rules.work_duration_basis ?? "").toLowerCase().includes("percent");
  const fullThreshold = percentageBasis && scheduledMinutes > 0
    ? Math.round(scheduledMinutes * Math.max(0, Number(rules.full_day_percent ?? 100)) / 100)
    : Math.max(1, Number(rules.full_day_minutes ?? 540));
  const halfThreshold = percentageBasis && scheduledMinutes > 0
    ? Math.round(scheduledMinutes * Math.max(0, Number(rules.half_day_percent ?? 50)) / 100)
    : Math.max(1, Number(rules.half_day_minutes ?? 270));
  if (restDay) {
    // Full hours: present on the week off. Short hours: a half day, as on any
    // other day. Under half a day: it stays the paid week off.
    if (workMinutes >= fullThreshold) return `Present (${dayLabel})`;
    if (workMinutes < halfThreshold) return dayLabel;
    const partial = treatmentLabel(rules.partial_day_treatment, "Half Day");
    if (partial === "Half Day") return `Half Day (${dayLabel})`;
    return partial === "Full Day" || partial === "Present" ? `Present (${dayLabel})` : dayLabel;
  }
  if (workMinutes >= fullThreshold) return "Full Day";
  if (workMinutes >= halfThreshold) return treatmentLabel(rules.partial_day_treatment, "Half Day");
  return treatmentLabel(rules.below_half_day_treatment, "Absent");
}

function attendanceVariance({
  inTime,
  outTime,
  punchDate,
  rules,
  shift
}: {
  inTime: string | null;
  outTime: string | null;
  punchDate: string;
  rules: AttendanceRules;
  shift: ShiftDefinition | null;
}) {
  if (!shift?.start_time || !shift.end_time) return { earlyOutMinutes: 0, lateMinutes: 0 };
  const scheduledStart = istDateTime(punchDate, shift.start_time);
  let scheduledEnd = istDateTime(punchDate, shift.end_time);
  if (scheduledEnd <= scheduledStart) scheduledEnd = istDateTime(addIsoDateDays(punchDate, 1), shift.end_time);
  const actualIn = inTime ? new Date(inTime) : null;
  const actualOut = outTime ? new Date(outTime) : null;
  const companyGrace = Math.max(0, Number(rules.attendance_grace_minutes ?? 0));
  const inGrace = Math.max(companyGrace, Math.max(0, Number(shift.grace_in_minutes ?? 0)));
  const outGrace = Math.max(companyGrace, Math.max(0, Number(shift.grace_out_minutes ?? 0)));
  return {
    lateMinutes: actualIn && !Number.isNaN(actualIn.getTime())
      ? Math.max(0, Math.floor((actualIn.getTime() - scheduledStart.getTime()) / 60000) - inGrace)
      : 0,
    earlyOutMinutes: actualOut && !Number.isNaN(actualOut.getTime())
      ? Math.max(0, Math.floor((scheduledEnd.getTime() - actualOut.getTime()) / 60000) - outGrace)
      : 0
  };
}

const PART_TIME_DESIGNATION_CODES = new Set(["PTPC", "PTSSA", "PTDA"]);

/**
 * Part-time workers (employment type, or a "Part Time ..." designation such as
 * Part Time Pickers - stored as full_time) work half of their rostered shift.
 * Mirrors dropx-hrms src/lib/attendance-evaluation.ts isPartTimeWorker, so the
 * DropX One / Ops attendance status matches People and payroll.
 */
function isPartTimeWorker(input: { employmentType?: string | null; designationCode?: string | null; designationName?: string | null }) {
  if (input.employmentType === "part_time") return true;
  if (PART_TIME_DESIGNATION_CODES.has(String(input.designationCode ?? "").trim().toUpperCase())) return true;
  return /^part[\s-]*time\b/i.test(String(input.designationName ?? "").trim());
}

/** Same start, half the length: 09:00-18:00 -> 09:00-13:30 (overnight shifts handled). */
function partTimeShift(shift: ShiftDefinition | null): ShiftDefinition | null {
  if (!shift?.start_time || !shift.end_time) return shift;
  const toMinutes = (value: string) => { const [h, m] = value.split(":").map(Number); return (h || 0) * 60 + (m || 0); };
  const start = toMinutes(shift.start_time);
  const length = ((toMinutes(shift.end_time) - start) % 1440 + 1440) % 1440 || 1440;
  const end = (start + Math.round(length / 2)) % 1440;
  return { ...shift, end_time: `${String(Math.floor(end / 60)).padStart(2, "0")}:${String(end % 60).padStart(2, "0")}:00` };
}

/** Full-day and half-day minutes halve with the shift. */
function partTimeRules(rules: AttendanceRules): AttendanceRules {
  return {
    ...rules,
    full_day_minutes: Math.max(1, Math.round(Number(rules.full_day_minutes ?? 540) / 2)),
    half_day_minutes: Math.max(1, Math.round(Number(rules.half_day_minutes ?? 270) / 2))
  };
}

async function loadAttendanceScheduleContext({
  companyId,
  fromDate,
  toDate,
  workers
}: {
  companyId: string;
  fromDate: string;
  toDate: string;
  workers: Array<{ profileId: string; profileType: BiometricWorkerLookup["profileType"] }>;
}) {
  if (!supabaseAdmin) throw new Error("Supabase service role key is not configured.");
  const admin = supabaseAdmin;
  const workerIds = Array.from(new Set(workers.map((worker) => worker.profileId).filter(Boolean)));
  const shiftColumns = "id, code, name, start_time, end_time, break_minutes, grace_in_minutes, grace_out_minutes";

  const [settingsResult, rosterResult, recurringPlanResult, calendarResult] = await Promise.all([
    admin
      .from("hr_company_settings")
      .select("attendance_grace_minutes, below_half_day_treatment, full_day_minutes, full_day_percent, half_day_minutes, half_day_percent, no_punch_treatment, odd_punch_treatment, partial_day_treatment, single_punch_treatment, unassigned_shift_treatment, work_duration_basis")
      .eq("company_id", companyId)
      .maybeSingle(),
    workerIds.length
      ? loadPostgrestInFilterBatches({
        values: workerIds,
        batchSize: ROSTER_WORKER_IN_BATCH_SIZE,
        loadBatch: (workerChunk) =>
          admin
            .from("hr_roster_entries")
            .select(`worker_id, roster_date, day_type, hr_shifts(${shiftColumns}), hr_roster_plans!inner(id,status,roster_kind,effective_from,superseded_at,revision_no,updated_at)`)
            .eq("company_id", companyId)
            .eq("hr_roster_plans.status", "approved")
            .eq("hr_roster_plans.roster_kind", "dated")
            .gte("roster_date", fromDate)
            .lte("roster_date", toDate)
            .in("worker_id", workerChunk)
      })
      : Promise.resolve({ data: [], error: null }),
    admin
      .from("hr_roster_plans")
      .select("id,effective_from,superseded_at,revision_no")
      .eq("company_id", companyId)
      .eq("status", "approved")
      .eq("roster_kind", "recurring_weekly")
      .lte("effective_from", toDate)
      .order("effective_from", { ascending: false }),
    admin
      .from("hr_payroll_calendar_days")
      .select("calendar_date,day_type,name,location_id")
      .eq("company_id", companyId)
      .eq("is_active", true)
      .gte("calendar_date", fromDate)
      .lte("calendar_date", toDate)
  ]);
  if (settingsResult.error) throw new Error(settingsResult.error.message);
  if (rosterResult.error) throw new Error(rosterResult.error.message);
  if (recurringPlanResult.error) throw new Error(recurringPlanResult.error.message);
  if (calendarResult.error) throw new Error(calendarResult.error.message);

  type RosterRow = {
    worker_id: string;
    roster_date: string;
    day_type: string | null;
    hr_shifts: ShiftDefinition | ShiftDefinition[] | null;
    hr_roster_plans: RosterPlanPreference | RosterPlanPreference[] | null;
  };
  type WeeklyRosterRow = {
    plan_id: string;
    worker_type: string | null;
    worker_id: string;
    roster_date: string;
    day_type: string | null;
    hr_shifts: ShiftDefinition | ShiftDefinition[] | null;
  };
  const preferredDated = preferActiveRosterRowsByKey(
    (rosterResult.data ?? []) as unknown as RosterRow[],
    (row) => row.roster_date,
    (row) => `${row.worker_id}:${row.roster_date}`,
    (row) => relationFirst(row.hr_roster_plans)
  );
  const rosterByWorkerDate = new Map<string, ShiftSchedule>();
  for (const [key, row] of preferredDated) {
    rosterByWorkerDate.set(key, {
      dayType: row.day_type ?? "working",
      shift: relationFirst(row.hr_shifts),
      source: "Roster"
    });
  }
  const recurringVersions = ((recurringPlanResult.data ?? []) as WeeklyRosterVersion[])
    .filter((plan) => !plan.superseded_at || plan.superseded_at > fromDate);
  const recurringPlanIds = recurringVersions.map((plan) => plan.id);
  const weeklyEntriesResult = await loadWeeklyRosterEntriesForWorkers({
    companyId,
    planIds: recurringPlanIds,
    workerIds,
    shiftColumns
  });
  if (weeklyEntriesResult.error) throw new Error(weeklyEntriesResult.error.message);
  const weeklyIndex = buildWeeklyRosterIndex(
    recurringVersions,
    ((weeklyEntriesResult.data ?? []) as unknown as WeeklyRosterRow[]).map((entry) => ({
      plan_id: entry.plan_id,
      worker_type: entry.worker_type === "employee" ? "employee" as const : "contractor" as const,
      worker_id: entry.worker_id,
      roster_date: entry.roster_date,
      value: entry
    }))
  );
  const profileTypeById = new Map(workers.map((worker) => [worker.profileId, worker.profileType]));

  // Part-time workers among these profiles (one lookup per report, not per row).
  const [partTimeEmployees, partTimeContractors] = workerIds.length ? await Promise.all([
    loadPostgrestInFilterBatches({
      values: workerIds,
      batchSize: ROSTER_WORKER_IN_BATCH_SIZE,
      loadBatch: (workerChunk) =>
        admin.from("employees").select("id,employment_type,location_id,last_working_date,people_lifecycle_status,designations(code,name)").eq("company_id", companyId).in("id", workerChunk)
    }),
    loadPostgrestInFilterBatches({
      values: workerIds,
      batchSize: ROSTER_WORKER_IN_BATCH_SIZE,
      loadBatch: (workerChunk) =>
        admin.from("contractors").select("id,employment_type,location_id,last_working_date,people_lifecycle_status,designation").eq("company_id", companyId).in("id", workerChunk)
    })
  ]) : [{ data: [], error: null }, { data: [], error: null }];
  if (partTimeEmployees.error) throw new Error(partTimeEmployees.error.message);
  if (partTimeContractors.error) throw new Error(partTimeContractors.error.message);
  const partTimeIds = new Set<string>();
  const locationByWorker = new Map<string, string | null>();
  const lastWorkingDateByWorker = new Map<string, string | null>();
  const lifecycleByWorker = new Map<string, string | null>();
  for (const row of (partTimeEmployees.data ?? []) as Array<{ id: string; employment_type: string | null; location_id: string | null; last_working_date: string | null; people_lifecycle_status: string | null; designations: { code?: string | null; name?: string | null } | { code?: string | null; name?: string | null }[] | null }>) {
    locationByWorker.set(row.id, row.location_id);
    lastWorkingDateByWorker.set(row.id, row.last_working_date ? String(row.last_working_date).slice(0, 10) : null);
    lifecycleByWorker.set(row.id, row.people_lifecycle_status);
    const designation = relationFirst(row.designations);
    if (isPartTimeWorker({ employmentType: row.employment_type, designationCode: designation?.code, designationName: designation?.name })) partTimeIds.add(row.id);
  }
  for (const row of (partTimeContractors.data ?? []) as Array<{ id: string; employment_type: string | null; location_id: string | null; last_working_date: string | null; people_lifecycle_status: string | null; designation: string | null }>) {
    locationByWorker.set(row.id, row.location_id);
    lastWorkingDateByWorker.set(row.id, row.last_working_date ? String(row.last_working_date).slice(0, 10) : null);
    lifecycleByWorker.set(row.id, row.people_lifecycle_status);
    if (isPartTimeWorker({ employmentType: row.employment_type, designationName: row.designation })) partTimeIds.add(row.id);
  }
  const employmentEndedOn = (profileId: string | null, punchDate: string) => {
    if (!profileId) return false;
    const lifecycle = String(lifecycleByWorker.get(profileId) ?? "").toLowerCase();
    const lastWorkingDate = lastWorkingDateByWorker.get(profileId) ?? null;
    if (lifecycle === "offboarded") return !lastWorkingDate || punchDate > lastWorkingDate;
    return Boolean(lastWorkingDate && punchDate > lastWorkingDate && (lifecycle === "offboarding" || lifecycle === "offboarded"));
  };
  type CalendarDayRow = { calendar_date: string; day_type: string; name: string | null; location_id: string | null };
  const calendarDays = (calendarResult.data ?? []) as CalendarDayRow[];
  const calendarDayFor = (profileId: string, punchDate: string) => {
    const locationId = locationByWorker.get(profileId) ?? null;
    const matches = calendarDays.filter((day) => String(day.calendar_date).slice(0, 10) === punchDate && (!day.location_id || day.location_id === locationId));
    matches.sort((left, right) => Number(Boolean(right.location_id)) - Number(Boolean(left.location_id)));
    return matches[0] ?? null;
  };
  const baseRules = (settingsResult.data ?? {}) as AttendanceRules;
  const halvedRules = partTimeRules(baseRules);
  const withPartTime = (profileId: string, schedule: ShiftSchedule): ShiftSchedule =>
    partTimeIds.has(profileId) ? { ...schedule, shift: partTimeShift(schedule.shift) } : schedule;

  return {
    rules: baseRules,
    /** Company rules, with full/half-day minutes halved for part-time workers. */
    rulesFor(profileId: string | null): AttendanceRules {
      return profileId && partTimeIds.has(profileId) ? halvedRules : baseRules;
    },
    scheduleFor(profileId: string | null, punchDate: string): ShiftSchedule {
      if (!profileId) return { dayType: "unassigned", shift: null, source: "Unassigned" };
      // After last working day, never treat the day as a working absence.
      if (employmentEndedOn(profileId, punchDate)) {
        return { dayType: "offboarded", shift: null, source: "Offboarded" };
      }
      const roster = rosterByWorkerDate.get(`${profileId}:${punchDate}`);
      const weekly = roster ? null : weeklyRosterValueForDate(
        weeklyIndex,
        rosterWorkerType(profileTypeById.get(profileId)),
        profileId,
        punchDate
      );
      const scheduled: ShiftSchedule = roster
        ? roster
        : weekly
          ? { dayType: weekly.day_type ?? "working", shift: relationFirst(weekly.hr_shifts), source: "Roster" }
          : { dayType: "unassigned", shift: null, source: "Unassigned" };
      const calendar = calendarDayFor(profileId, punchDate);
      // Station holiday from Holiday Master wins over a working or week-off roster,
      // matching payroll. An exceptional working day turns a rostered week-off into a working day.
      if (calendar?.day_type === "paid_holiday") {
        return withPartTime(profileId, { dayType: "holiday", shift: scheduled.shift, source: "Holiday" });
      }
      if (calendar?.day_type === "working_day" && scheduled.dayType === "weekly_off") {
        return withPartTime(profileId, { ...scheduled, dayType: "working" });
      }
      return scheduled.dayType === "unassigned" ? scheduled : withPartTime(profileId, scheduled);
    }
  };
}

function summarizeFirstInLastOut(punchTimes: string[]) {
  if (punchTimes.length < 2) {
    return { lastOutTime: null, workMinutes: 0 };
  }

  const firstInTime = new Date(punchTimes[0]);
  const lastOutTime = new Date(punchTimes[punchTimes.length - 1]);
  if (Number.isNaN(firstInTime.getTime()) || Number.isNaN(lastOutTime.getTime()) || lastOutTime < firstInTime) {
    return { lastOutTime: null, workMinutes: 0 };
  }

  return {
    lastOutTime: punchTimes[punchTimes.length - 1],
    workMinutes: Math.round((lastOutTime.getTime() - firstInTime.getTime()) / 60000)
  };
}

export async function loadDailyWorkerSnapshot({
  companyId,
  employeeId,
  fieldExecutiveId,
  profileType,
  accountId,
  fallbackLocationId
}: {
  companyId: string;
  employeeId?: string | null;
  fallbackLocationId?: string | null;
  fieldExecutiveId?: string | null;
  profileType?: string | null;
  accountId?: string | null;
}): Promise<DailyWorkerSnapshot> {
  if (!supabaseAdmin) return { stationCode: null, workerCode: null, workerName: null };

  let workerCode: string | null = null;
  let workerName: string | null = null;
  let locationId = fallbackLocationId ?? null;

  if (employeeId) {
    const employee = await supabaseAdmin
      .from("employees")
      .select("employee_code, full_name, location_id")
      .eq("company_id", companyId)
      .eq("id", employeeId)
      .maybeSingle();
    if (!employee.error && employee.data) {
      workerCode = employee.data.employee_code ?? null;
      workerName = employee.data.full_name ?? null;
      locationId ??= employee.data.location_id ?? null;
    }
  } else if (accountId && ["workforce", "field_executive", "contractor", "vendor", "worker"].includes(profileType ?? "")) {
    const table = profileType === "contractor"
      ? "contractors"
      : profileType === "vendor"
        ? "vendors"
        : profileType === "worker"
          ? "workers"
          : "workforce";
    const candidateTables = profileType === "worker"
      ? ["helpers", table, "workforce_helpers", "workforce_pickers"] as const
      : [table] as const;
    for (const candidateTable of candidateTables) {
      const profile = await supabaseAdmin
        .from(candidateTable)
        .select("dropx_id, full_name, location_id")
        .eq("company_id", companyId)
        .eq("id", accountId)
        .maybeSingle();
      if (!profile.error && profile.data) {
        workerCode = profile.data.dropx_id ?? null;
        workerName = profile.data.full_name ?? null;
        locationId ??= profile.data.location_id ?? null;
        break;
      }
    }
  } else if (fieldExecutiveId) {
    const contractor = await supabaseAdmin
      .from("contractors")
      .select("dropx_id, full_name, location_id")
      .eq("company_id", companyId)
      .eq("id", fieldExecutiveId)
      .maybeSingle();
    if (!contractor.error && contractor.data) {
      workerCode = contractor.data.dropx_id ?? null;
      workerName = contractor.data.full_name ?? null;
      locationId ??= contractor.data.location_id ?? null;
    } else {
      const executive = await supabaseAdmin
        .from("workforce")
        .select("dropx_id, full_name, location_id")
        .eq("company_id", companyId)
        .eq("id", fieldExecutiveId)
        .maybeSingle();
      if (!executive.error && executive.data) {
        workerCode = executive.data.dropx_id ?? null;
        workerName = executive.data.full_name ?? null;
        locationId ??= executive.data.location_id ?? null;
      }
    }
  }

  if (!locationId) return { stationCode: null, workerCode, workerName };

  const station = await supabaseAdmin
    .from("stations")
    .select("station_code")
    .eq("company_id", companyId)
    .eq("id", locationId)
    .maybeSingle();

  return {
    stationCode: station.error ? null : station.data?.station_code ?? null,
    workerCode,
    workerName
  };
}

export async function rebuildAttendanceDay(companyId: string, enrolmentId: string, punchDate: string) {
  if (!supabaseAdmin) throw new Error("Supabase service role key is not configured.");

  const enrolmentVariants = biometricIdVariants([enrolmentId]);
  const canonicalEnrolmentId = normalizeBiometricId(enrolmentId);
  const [{ data, error }, existingDailyResult, ownershipResult] = await Promise.all([
    supabaseAdmin
      .from("attendance_punches")
      .select("id,raw_event_id,device_serial,punch_time,enrolment_id,worker_type,profile_type,account_id,employee_id,field_executive_id,location_id,calculated,is_flagged,source")
      .eq("company_id", companyId)
      .in("enrolment_id", enrolmentVariants)
      .eq("punch_date", punchDate)
      .order("punch_time", { ascending: true }),
    supabaseAdmin
      .from("attendance_daily")
      .select("enrolment_id,punch_date,punch_count,status,work_mode,remark,in_source,out_source,manual_in_request_id,manual_out_request_id")
      .eq("company_id", companyId)
      .in("enrolment_id", enrolmentVariants)
      .eq("punch_date", punchDate),
    supabaseAdmin
      .from("biometric_enrolments")
      .select("id,enrolment_id,worker_type,profile_type,account_id,employee_id,field_executive_id,location_id,status,effective_from,effective_to")
      .eq("company_id", companyId)
      .in("enrolment_id", enrolmentVariants)
      .lte("effective_from", punchDate)
      .or(`effective_to.is.null,effective_to.gte.${punchDate}`)
  ]);
  if (error) throw new Error(error.message);
  if (existingDailyResult.error && !isMissingColumnError(existingDailyResult.error)) {
    throw new Error(existingDailyResult.error.message);
  }
  if (ownershipResult.error) throw new Error(ownershipResult.error.message);

  // A reviewed manual regularization is the authoritative daily summary. Raw
  // punches remain auditable, but a later live/catch-up rebuild must not
  // silently replace the approved manual in/out values.
  if ((existingDailyResult.data ?? []).some((row) => isManualRegularizationDay(row as DailyRow))) {
    return;
  }

  const ownershipRows = (ownershipResult.data ?? []) as HistoricalBiometricMapping[];
  const distinctMappedOwnerCount = new Set(
    ownershipRows.map((row) => biometricCandidateOwnerKey(row))
  ).size;
  const ownership = resolveBiometricCandidate(ownershipRows);
  // A same-category collision has no safe owner. Keep the existing daily row
  // untouched until the duplicate mapping is corrected; never let whichever
  // mapping happened to rebuild last claim it.
  if (ownership.kind === "ambiguous") return;
  const resolvedOwner = ownership.kind === "resolved" ? ownership.owner : null;

  const mergeGroups = buildAttendancePunchMergePlan(
    (data ?? []).map((punch) => ({
      ...punch,
      owner_key: biometricCandidateOwnerKey(punch),
      preferred_owner: Boolean(resolvedOwner && isSameBiometricOwner(punch, resolvedOwner))
    })),
    canonicalEnrolmentId
  );
  const keptPunches = mergeGroups.map((group) => group.keeper);
  // Ownership is resolved before logical timestamp collapse. Otherwise a held
  // or canonical row belonging to a lower-priority shared-ID owner could hide
  // the authoritative owner's valid padded punch from the daily summary.
  const ownerPunches = keptPunches.filter((punch) =>
    !resolvedOwner || isSameBiometricOwner(punch, resolvedOwner)
  );
  const summaryPunches = selectAttendancePunchSummaryRows(ownerPunches, canonicalEnrolmentId);
  const punches = summaryPunches.filter((punch) =>
    punch.calculated === true
    && (!resolvedOwner || isSameBiometricOwner(punch, resolvedOwner))
  );
  const heldOwnerPunches = summaryPunches.filter((punch) =>
    (!resolvedOwner || isSameBiometricOwner(punch, resolvedOwner))
    && isPendingAttendanceReviewPunch({ calculated: punch.calculated, isFlagged: punch.is_flagged })
  );
  // Freeze punch times before order updates so rebuild never picks up
  // approval/server "now". The merge is deliberately logical: no physical
  // punch or review evidence is deleted or reassigned.
  const punchTimes = punches.map((punch) => punch.punch_time).filter(Boolean) as string[];
  const calculatedOrderById = new Map(punches.map((punch, index) => [punch.id, index + 1]));
  let closingId: string | undefined;
  const tail = punches.at(-1);
  if (tail?.account_id && punches.length === 3 && istDate(new Date(tail.punch_time)) !== punchDate &&
      (tail.profile_type === "employee" || tail.profile_type === "contractor") &&
      punches.every(row => row.source === "biometric" && row.account_id === tail.account_id && row.profile_type === tail.profile_type)) {
    const window = await loadWorkerShiftWindow({ companyId, accountId: tail.account_id, employeeId: tail.employee_id,
      profileType: tail.profile_type, workDate: punchDate });
    if (window && closesOddNight(punchDate, window.startTime, window.endTime, punchTimes)) closingId = tail.id;
  }
  // Canonicalize only when no retained canonical row already occupies the
  // physical unique key, while still refreshing calculated punch order.
  for (const group of mergeGroups) {
    const order = calculatedOrderById.get(group.keeper.id);
    const shouldCanonicalize = group.canonicalize
      && group.keeper.enrolment_id !== canonicalEnrolmentId;
    if (!shouldCanonicalize && !order) continue;
    const canonicalUpdate = await supabaseAdmin
      .from("attendance_punches")
      .update({
        ...(shouldCanonicalize ? { enrolment_id: canonicalEnrolmentId } : {}),
        ...(order ? { punch_order: order, punch_label: closingId === group.keeper.id ? punchLabel(order + 1) : punchLabel(order) } : {})
      })
      .eq("company_id", companyId)
      .eq("id", group.keeper.id)
      .eq("punch_date", punchDate)
      .eq("punch_time", group.keeper.punch_time)
      .eq("enrolment_id", group.keeper.enrolment_id)
      .select("id");
    let canonicalUpdateData = canonicalUpdate.data;
    let canonicalUpdateError = canonicalUpdate.error;
    // The rebuild query is intentionally scoped to one work date, but the
    // physical punch identity is not. A retained canonical twin can therefore
    // live on an adjacent night-shift date (or, on a legacy database, in
    // another tenant under the obsolete global key). Canonical spelling is a
    // cleanup only: never fail the attendance day or touch the blocking row.
    // Re-run the same compare-and-set update without changing enrolment_id;
    // this still refreshes order labels and detects a concurrent keeper edit.
    if (
      canonicalUpdateError
      && shouldCanonicalize
      && (canonicalUpdateError as { code?: string }).code === "23505"
    ) {
      const retainedKeeper = order
        ? await supabaseAdmin
          .from("attendance_punches")
          .update({ punch_order: order, punch_label: closingId === group.keeper.id ? punchLabel(order + 1) : punchLabel(order) })
          .eq("company_id", companyId)
          .eq("id", group.keeper.id)
          .eq("punch_date", punchDate)
          .eq("punch_time", group.keeper.punch_time)
          .eq("enrolment_id", group.keeper.enrolment_id)
          .select("id")
        : await supabaseAdmin
          .from("attendance_punches")
          .select("id")
          .eq("company_id", companyId)
          .eq("id", group.keeper.id)
          .eq("punch_date", punchDate)
          .eq("punch_time", group.keeper.punch_time)
          .eq("enrolment_id", group.keeper.enrolment_id);
      canonicalUpdateData = retainedKeeper.data;
      canonicalUpdateError = retainedKeeper.error;
    }
    if (canonicalUpdateError) throw new Error(canonicalUpdateError.message);
    if ((canonicalUpdateData ?? []).length !== 1) {
      throw new Error("Attendance punch changed during canonical update; retry the rebuild.");
    }
  }

  // A held punch is intentionally absent from the calculated set until a
  // manager approves it. If that was the owner's last calculated punch, remove
  // only the stale biometric Present summary. Manual regularizations and WFH /
  // business-trip credits were already identified above and remain untouched.
  if (resolvedOwner && distinctMappedOwnerCount === 1 && !punches.length && heldOwnerPunches.length) {
    const stalePresentEnrolments = (existingDailyResult.data ?? [])
      .filter((row) => shouldClearStalePresentDaily({
        hasHeldOwnerPunch: true,
        inSource: row.in_source,
        outSource: row.out_source,
        status: row.status,
        workMode: row.work_mode
      }))
      .map((row) => String(row.enrolment_id));
    if (stalePresentEnrolments.length) {
      const stalePresentDelete = await supabaseAdmin
        .from("attendance_daily")
        .delete()
        .eq("company_id", companyId)
        .eq("punch_date", punchDate)
        .in("enrolment_id", stalePresentEnrolments);
      if (stalePresentDelete.error) throw new Error(stalePresentDelete.error.message);
    }
    return;
  }
  // Calculated punches belonging only to a lower-priority mapping are not an
  // absence for the preferred owner and must not blank or reassign its daily
  // record. The preferred owner's replay will rebuild after its punch is stored.
  if (resolvedOwner && !punches.length) return;

  const first = punchTimes[0] ? new Date(punchTimes[0]) : null;
  const summary = summarizeFirstInLastOut(punchTimes);
  const remark = punches.length === 0
    ? "No punch"
    : punches.length === 1
      ? "Single punch"
      : null;

  const latestPunch = punches[punches.length - 1] ?? null;

  const workerSnapshot = await loadDailyWorkerSnapshot({
    companyId,
    employeeId: latestPunch?.employee_id ?? null,
    fallbackLocationId: latestPunch?.location_id ?? null,
    fieldExecutiveId: latestPunch?.field_executive_id ?? null,
    profileType: latestPunch?.profile_type ?? null,
    accountId: latestPunch?.account_id ?? null
  });

  const basePayload = {
    company_id: companyId,
    enrolment_id: canonicalEnrolmentId,
    worker_type: latestPunch?.worker_type ?? null,
    employee_id: latestPunch?.employee_id ?? null,
    field_executive_id: latestPunch?.field_executive_id ?? null,
    location_id: latestPunch?.location_id ?? null,
    punch_date: punchDate,
    in_time: first?.toISOString() ?? null,
    out_time: summary.lastOutTime,
    punch_count: punches.length,
    work_minutes: summary.workMinutes,
    status: punches.length ? "P" : "A",
    remark,
    updated_at: new Date().toISOString()
  };

  const enrichedPayload = {
    ...basePayload,
    employee_code: workerSnapshot.workerCode,
    station_code: workerSnapshot.stationCode,
    worker_name: workerSnapshot.workerName
  };

  const firstUpsert = await supabaseAdmin
    .from("attendance_daily")
    .upsert(enrichedPayload, { onConflict: "company_id,enrolment_id,punch_date" });

  if (isMissingColumnError(firstUpsert.error)) {
    const fallbackUpsert = await supabaseAdmin
      .from("attendance_daily")
      .upsert(basePayload, { onConflict: "company_id,enrolment_id,punch_date" });
    if (fallbackUpsert.error) throw new Error(fallbackUpsert.error.message);
  } else if (firstUpsert.error) {
    throw new Error(firstUpsert.error.message);
  }

  // Padded attendance_daily rows are retained. A variant can belong to an
  // independent shared-ID profile or contain explicit app-GPS/manual evidence;
  // read paths already collapse variants without destructively erasing them.
}

type HistoricalRawPunchRow = {
  id: string;
  device_id: string | null;
  device_serial: string;
  enrolment_id: string | null;
  punch_time: string;
};

type HistoricalEnrolmentWindowRow = {
  effective_from: string | null;
  effective_to: string | null;
};

function normalizedIsoDate(value: string | null | undefined) {
  const date = String(value ?? "").trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null;
}

/**
 * Converts the mapping's inclusive local-date validity into the half-open UTC
 * timestamp range used for querying raw device events. Using an exclusive next
 * day boundary keeps every punch on `effective_to` while avoiding fractional
 * second edge cases.
 */
export function historicalPunchTimeWindow({
  effectiveFrom,
  effectiveTo
}: {
  effectiveFrom?: string | null;
  effectiveTo?: string | null;
}) {
  const fromDate = normalizedIsoDate(effectiveFrom);
  const toDate = normalizedIsoDate(effectiveTo);
  return {
    fromDate,
    toDate,
    startAt: fromDate ? istDateTime(fromDate, "00:00").toISOString() : null,
    endBefore: toDate ? istDateTime(addIsoDateDays(toDate, 1), "00:00").toISOString() : null
  };
}

async function historicalEnrolmentWindow({
  accountId,
  companyId,
  employeeId,
  effectiveFrom,
  effectiveTo,
  enrolmentIds,
  fieldExecutiveId,
  profileType
}: {
  accountId: string;
  companyId: string;
  employeeId: string | null;
  effectiveFrom?: string | null;
  effectiveTo?: string | null;
  enrolmentIds: string[];
  fieldExecutiveId: string | null;
  profileType: string;
}) {
  // Explicit arguments win, including an explicit null upper bound for a
  // current/open mapping. Older callers can omit both arguments; their mapping
  // row supplies the safe historical ownership boundary.
  if (effectiveFrom !== undefined && effectiveTo !== undefined) {
    return historicalPunchTimeWindow({ effectiveFrom, effectiveTo });
  }

  let mappingQuery = supabaseAdmin!
    .from("biometric_enrolments")
    .select("effective_from, effective_to")
    .eq("company_id", companyId)
    .eq("profile_type", profileType)
    .in("enrolment_id", enrolmentIds);
  if (profileType === "employee" && employeeId) {
    mappingQuery = mappingQuery.eq("employee_id", employeeId);
  } else if (profileType === "field_executive" && fieldExecutiveId) {
    mappingQuery = mappingQuery.eq("field_executive_id", fieldExecutiveId);
  } else {
    mappingQuery = mappingQuery.eq("account_id", accountId);
  }

  const mapping = await mappingQuery
    .order("effective_to", { ascending: false, nullsFirst: true })
    .order("effective_from", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (mapping.error) throw new Error(mapping.error.message);
  const stored = mapping.data as HistoricalEnrolmentWindowRow | null;
  if (!stored && effectiveFrom === undefined) {
    throw new Error("Historical attendance cannot be backfilled without a matching biometric enrolment window.");
  }
  return historicalPunchTimeWindow({
    effectiveFrom: effectiveFrom !== undefined ? effectiveFrom : stored?.effective_from,
    effectiveTo: effectiveTo !== undefined ? effectiveTo : stored?.effective_to
  });
}

type HistoricalBackfillArgs = {
  accountId: string;
  companyId: string;
  employeeId: string | null;
  effectiveFrom?: string | null;
  effectiveTo?: string | null;
  enrolmentId: string;
  fieldExecutiveId: string | null;
  isActive: boolean;
  locationId: string;
  ownershipVerified?: boolean;
  profileType: string;
  workerStatus: string;
  workerType: string;
};

function historicalMappingPersonId(mapping: HistoricalBiometricMapping) {
  if (mapping.profile_type === "employee") return mapping.employee_id ?? mapping.account_id;
  if (mapping.profile_type === "field_executive") return mapping.field_executive_id ?? mapping.account_id;
  return mapping.account_id ?? mapping.employee_id ?? mapping.field_executive_id;
}

export async function backfillHistoricalPunches(args: HistoricalBackfillArgs) {
  if (!supabaseAdmin) throw new Error("Supabase service role key is not configured.");
  const enrolmentIds = biometricIdVariants([args.enrolmentId]);
  const requestedWindow = await historicalEnrolmentWindow({
    accountId: args.accountId,
    companyId: args.companyId,
    employeeId: args.employeeId,
    effectiveFrom: args.effectiveFrom,
    effectiveTo: args.effectiveTo,
    enrolmentIds,
    fieldExecutiveId: args.fieldExecutiveId,
    profileType: args.profileType
  });

  if (args.ownershipVerified) {
    return backfillResolvedHistoricalPunches(args, requestedWindow);
  }

  const fromDate = requestedWindow.fromDate;
  const toDate = requestedWindow.toDate ?? istDate(new Date());
  if (!fromDate) {
    throw new Error("Historical attendance requires an effective start date before ownership can be resolved.");
  }

  const mappings: HistoricalBiometricMapping[] = [];
  const pageSize = 500;
  for (let from = 0; ; from += pageSize) {
    const result = await supabaseAdmin
      .from("biometric_enrolments")
      .select("id,company_id,enrolment_id,worker_type,profile_type,account_id,employee_id,field_executive_id,location_id,status,effective_from,effective_to")
      .eq("company_id", args.companyId)
      .in("enrolment_id", enrolmentIds)
      .lte("effective_from", toDate)
      .or(`effective_to.is.null,effective_to.gte.${fromDate}`)
      .order("id", { ascending: true })
      .range(from, from + pageSize - 1);
    if (result.error) throw new Error(result.error.message);
    const page = (result.data ?? []) as HistoricalBiometricMapping[];
    mappings.push(...page);
    if (page.length < pageSize) break;
  }

  const caller: BiometricEnrolmentCandidate = {
    account_id: args.accountId,
    employee_id: args.employeeId,
    field_executive_id: args.fieldExecutiveId,
    profile_type: args.profileType,
    status: args.workerStatus,
    worker_type: args.workerType
  };
  const ownershipWindows = buildHistoricalBiometricOwnershipWindows({
    fromDate,
    mappings,
    toDate
  });
  let processed = 0;
  for (const ownership of ownershipWindows) {
    if (ownership.kind !== "resolved" || !ownership.owner || !isSameBiometricOwner(caller, ownership.owner)) {
      continue;
    }
    const owner = ownership.owner;
    const ownerAccountId = historicalMappingPersonId(owner);
    if (!ownerAccountId) continue;
    const resolvedArgs: HistoricalBackfillArgs = {
      ...args,
      accountId: ownerAccountId,
      effectiveFrom: ownership.fromDate,
      effectiveTo: ownership.toDate,
      employeeId: owner.profile_type === "employee" ? ownerAccountId : null,
      enrolmentId: ownership.enrolmentId,
      fieldExecutiveId: owner.profile_type === "field_executive" ? ownerAccountId : null,
      isActive: owner.status === "Active",
      locationId: owner.location_id ?? args.locationId,
      ownershipVerified: true,
      profileType: owner.profile_type ?? args.profileType,
      workerStatus: owner.status ?? args.workerStatus,
      workerType: owner.worker_type ?? args.workerType
    };
    processed += await backfillResolvedHistoricalPunches(
      resolvedArgs,
      historicalPunchTimeWindow({
        effectiveFrom: ownership.fromDate,
        effectiveTo: ownership.toDate
      })
    );
  }
  return processed;
}

async function loadHistoricalRawPunches({
  companyId,
  enrolmentIds,
  window
}: {
  companyId: string;
  enrolmentIds: string[];
  window: ReturnType<typeof historicalPunchTimeWindow>;
}) {
  const rows: HistoricalRawPunchRow[] = [];
  const pageSize = 500;
  for (let from = 0; ; from += pageSize) {
    let rawQuery = supabaseAdmin!
      .from("biometric_raw_events")
      .select("id, device_id, device_serial, enrolment_id, punch_time")
      .eq("company_id", companyId)
      .in("enrolment_id", enrolmentIds)
      .ilike("event_type", "timelog")
      .range(from, from + pageSize - 1);
    rawQuery = rawQuery
      .not("punch_time", "is", null)
      .order("punch_time", { ascending: true })
      .order("id", { ascending: true });
    if (window.startAt) rawQuery = rawQuery.gte("punch_time", window.startAt);
    if (window.endBefore) rawQuery = rawQuery.lt("punch_time", window.endBefore);
    const result = await rawQuery;
    if (result.error) throw new Error(result.error.message);
    const page = (result.data ?? []) as HistoricalRawPunchRow[];
    rows.push(...page);
    if (page.length < pageSize) break;
  }
  return rows;
}

async function loadHistoricalBackfillPunchHealthRows({
  companyId,
  enrolmentIds,
  fromDate,
  toDate
}: {
  companyId: string;
  enrolmentIds: string[];
  fromDate: string;
  toDate: string;
}): Promise<HistoricalBackfillPunch[] | null> {
  const rows: HistoricalBackfillPunch[] = [];
  const pageSize = 500;
  for (let from = 0; ; from += pageSize) {
    const result = await supabaseAdmin!
      .from("attendance_punches")
      .select("id,raw_event_id,device_serial,punch_time,punch_date,punch_order,punch_label,enrolment_id,worker_type,profile_type,account_id,employee_id,field_executive_id,location_id,calculated,is_flagged,source")
      .eq("company_id", companyId)
      .in("enrolment_id", enrolmentIds)
      .gte("punch_date", fromDate)
      .lte("punch_date", toDate)
      .order("punch_date", { ascending: true })
      .order("punch_time", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + pageSize - 1);
    // The optimization must never make repair less available. If a replica or
    // rolling schema cannot serve the proof query, use the established path.
    if (result.error) return null;
    const page = (result.data ?? []).map((row) => ({
      ...row,
      owner_key: biometricCandidateOwnerKey(row)
    })) as HistoricalBackfillPunch[];
    rows.push(...page);
    if (page.length < pageSize) break;
  }
  return rows;
}

async function loadHistoricalBackfillDailyHealthRows({
  companyId,
  enrolmentIds,
  fromDate,
  toDate
}: {
  companyId: string;
  enrolmentIds: string[];
  fromDate: string;
  toDate: string;
}): Promise<HistoricalBackfillDaily[] | null> {
  const result = await supabaseAdmin!
    .from("attendance_daily")
    .select("enrolment_id,punch_date,in_time,out_time,punch_count,work_minutes,status,remark,work_mode,worker_type,employee_id,field_executive_id,location_id,employee_code,worker_name,station_code,in_source,out_source,manual_in_request_id,manual_out_request_id")
    .eq("company_id", companyId)
    .in("enrolment_id", enrolmentIds)
    .gte("punch_date", fromDate)
    .lte("punch_date", toDate);
  return result.error ? null : (result.data ?? []) as HistoricalBackfillDaily[];
}

async function resolveHistoricalUnknownEnrolmentAlerts(companyId: string, rawEventIds: string[]) {
  for (let offset = 0; offset < rawEventIds.length; offset += 100) {
    const resolve = await supabaseAdmin!
      .from("biometric_alerts")
      .update({ resolved_at: new Date().toISOString() })
      .eq("company_id", companyId)
      .eq("alert_type", "unknown_enrolment")
      .in("raw_event_id", rawEventIds.slice(offset, offset + 100))
      .is("resolved_at", null);
    if (resolve.error) throw new Error(resolve.error.message);
  }
}

async function backfillResolvedHistoricalPunches({
  accountId,
  companyId,
  employeeId,
  enrolmentId,
  fieldExecutiveId,
  isActive,
  locationId,
  profileType,
  workerStatus,
  workerType
}: HistoricalBackfillArgs, window: ReturnType<typeof historicalPunchTimeWindow>) {
  if (!supabaseAdmin) throw new Error("Supabase service role key is not configured.");

  const enrolmentIds = biometricIdVariants([enrolmentId]);
  const healthFromDate = window.fromDate;
  const healthToDate = window.toDate ?? istDate(new Date());
  const rawPunches = await loadHistoricalRawPunches({ companyId, enrolmentIds, window });
  if (!rawPunches.length) return 0;

  const [existingPunches, existingDailyRows, expectedWorkerSnapshot] = await Promise.all([
    healthFromDate
      ? loadHistoricalBackfillPunchHealthRows({
        companyId,
        enrolmentIds,
        fromDate: healthFromDate,
        toDate: healthToDate
      })
      : Promise.resolve(null),
    healthFromDate
      ? loadHistoricalBackfillDailyHealthRows({
        companyId,
        enrolmentIds,
        fromDate: healthFromDate,
        toDate: healthToDate
      })
      : Promise.resolve(null),
    healthFromDate
      ? loadDailyWorkerSnapshot({
        accountId,
        companyId,
        employeeId,
        fallbackLocationId: locationId,
        fieldExecutiveId,
        profileType
      })
      : Promise.resolve(null)
  ]);

  if (healthFromDate && existingPunches && existingDailyRows && expectedWorkerSnapshot) {
    const expectedOwnerKey = biometricCandidateOwnerKey({
      account_id: accountId,
      employee_id: employeeId,
      field_executive_id: fieldExecutiveId,
      profile_type: profileType,
      worker_type: workerType
    });
    const health = historicalBackfillHealth({
      canonicalEnrolmentId: normalizeBiometricId(enrolmentId),
      dailyRows: existingDailyRows,
      expectedLocationId: locationId,
      expectedOwnerKey,
      expectedWorkerSnapshot,
      expectedWorkerSnapshotInput: {
        accountId,
        employeeId,
        fieldExecutiveId,
        locationId,
        profileType
      },
      punches: existingPunches,
      rawEvents: rawPunches.map((rawPunch) => ({
        deviceSerial: rawPunch.device_serial,
        id: rawPunch.id,
        punchTime: rawPunch.punch_time
      })),
      windowFromDate: healthFromDate,
      windowToDate: healthToDate
    });
    if (health.healthy) {
      // Alert cleanup is part of successful reconciliation even when every
      // attendance row was already healthy.
      await resolveHistoricalUnknownEnrolmentAlerts(
        companyId,
        rawPunches.map((rawPunch) => rawPunch.id)
      );
      return rawPunches.length;
    }
  }

  const affectedDates = new Set<string>();
  const rawPunchesByCalendarDate = new Map<string, HistoricalRawPunchRow[]>();
  for (const rawPunch of rawPunches) {
    const calendarDate = istDate(new Date(rawPunch.punch_time));
    const day = rawPunchesByCalendarDate.get(calendarDate) ?? [];
    day.push(rawPunch);
    rawPunchesByCalendarDate.set(calendarDate, day);
  }

  // Process one calendar day at a time, oldest first. This lets overnight
  // resolution see the prior day's already-calculated punches without doing a
  // database write for every individual event.
  for (const calendarDate of Array.from(rawPunchesByCalendarDate.keys()).sort()) {
    const rows = [];
    const rawEventIdsByPunchDate = new Map<string, string[]>();
    for (const rawPunch of rawPunchesByCalendarDate.get(calendarDate) ?? []) {
      const punchDate = await resolveAttendanceWorkDate({
        biometric: true,
        accountId,
        companyId,
        employeeId,
        enrolmentId,
        fieldExecutiveId,
        profileType,
        punchTime: new Date(rawPunch.punch_time)
      });
      affectedDates.add(punchDate);
      const rawEventIds = rawEventIdsByPunchDate.get(punchDate) ?? [];
      rawEventIds.push(rawPunch.id);
      rawEventIdsByPunchDate.set(punchDate, rawEventIds);
      rows.push({
        company_id: companyId,
        raw_event_id: rawPunch.id,
        device_id: rawPunch.device_id,
        enrolment_id: normalizeBiometricId(enrolmentId),
        worker_type: workerType,
        profile_type: profileType,
        account_id: accountId,
        employee_id: employeeId,
        field_executive_id: fieldExecutiveId,
        location_id: locationId,
        device_serial: rawPunch.device_serial,
        punch_time: rawPunch.punch_time,
        punch_date: punchDate,
        punch_order: 1,
        punch_label: punchLabel(1),
        worker_status: workerStatus,
        // Lifecycle status is descriptive. A mapped device event remains valid
        // attendance for Active, Pending, Under Review, Inactive, or any other
        // profile status while its mapping is effective.
        calculated: true
      });
    }

    const insert = await supabaseAdmin
      .from("attendance_punches")
      .upsert(rows, {
        // Never mutate an existing punch in this insert. In particular, a
        // biometric punch deliberately held by attendance-gps must keep its
        // calculated=false / is_flagged=true manager-review state.
        ignoreDuplicates: true,
        onConflict: "company_id,device_serial,enrolment_id,punch_time"
      });
    if (insert.error) throw new Error(insert.error.message);

    // Resolve retained unknown-enrolment punches after the insert, but only
    // while they remain unresolved and are not in the deliberate
    // held-for-review state. Never rewrite an already-calculated punch: its
    // owner/location fields are a historical snapshot and a later transfer
    // must not relabel prior attendance. These database predicates also close
    // the race where attendance-gps places a punch on hold while reconciliation
    // is running.
    for (const [punchDate, rawEventIds] of rawEventIdsByPunchDate) {
      const promote = await supabaseAdmin
        .from("attendance_punches")
        .update({
          // Preserve the retained row's enrolment spelling. Renaming a padded
          // row here can collide with an already-present canonical physical
          // key before the safe rebuild planner gets a chance to inspect it.
          worker_type: workerType,
          profile_type: profileType,
          account_id: accountId,
          employee_id: employeeId,
          field_executive_id: fieldExecutiveId,
          location_id: locationId,
          punch_date: punchDate,
          worker_status: workerStatus,
          calculated: true
        })
        .eq("company_id", companyId)
        .in("raw_event_id", rawEventIds)
        .eq("calculated", false)
        .or(RECONCILIATION_PROMOTABLE_PUNCH_FILTER);
      if (promote.error) throw new Error(promote.error.message);
    }
  }

  // Retained for call compatibility. Status no longer controls attendance.
  void isActive;
  const rebuildFailures: Array<{ date: string; message: string }> = [];
  for (const punchDate of Array.from(affectedDates).sort()) {
    try {
      await rebuildAttendanceDay(companyId, enrolmentId, punchDate);
    } catch (error) {
      rebuildFailures.push({
        date: punchDate,
        message: error instanceof Error ? error.message : "Attendance daily rebuild failed."
      });
    }
  }

  await resolveHistoricalUnknownEnrolmentAlerts(
    companyId,
    rawPunches.map((rawPunch) => rawPunch.id)
  );

  if (rebuildFailures.length) {
    const details = rebuildFailures
      .slice(0, 5)
      .map((failure) => `${failure.date}: ${failure.message}`)
      .join("; ");
    throw new Error(
      `Stored ${rawPunches.length} historical punch(es), but ${rebuildFailures.length} attendance day(s) could not be rebuilt. Retry after any Payment Processing lock is released. ${details}`
    );
  }

  return rawPunches.length;
}

function reportMatchesType(row: AttendanceReportRow, type: AttendanceReportType) {
  if (type === "present") return row.status === "P";
  if (type === "absent") return row.attendanceStatus === "Absent";
  const remark = row.remark.toLowerCase();
  const waivers = regularizationPermissionWaivers(row.remark);
  if (type === "late_in") {
    if (waivers.late) return false;
    return row.lateMinutes > 0 || (remark.includes("late") && !/late[\s_-]*in[\s_-]*permission/.test(remark));
  }
  if (type === "early_out") {
    if (waivers.earlyOut) return false;
    return row.earlyOutMinutes > 0 || (remark.includes("early out") && !/early[\s_-]*out[\s_-]*permission/.test(remark));
  }
  if (type === "mis_punch") return row.punchCount < 2 || !row.outTime || remark.includes("single") || remark.includes("missing");
  return true;
}

/**
 * Fills the gaps in a single worker's day-by-day calendar for a date range.
 *
 * `loadAttendanceReportRows` (below) only returns a row per `attendance_daily`
 * entry, i.e. per real attendance event. A day with no punch and no other
 * attendance activity - most commonly a scheduled weekly off or holiday -
 * never gets a row at all, so a calendar view built purely from those rows
 * cannot tell "week off" apart from "we have no data for this day". This
 * helper is additive and opt-in: it reuses the same roster lookup already
 * used to label existing rows (`loadAttendanceScheduleContext`), and returns
 * one synthetic row per date in range that has no existing row, so a
 * per-worker calendar (e.g. the DropX Connect attendance screen) can render
 * every day of the month correctly. Callers can opt into working/unassigned
 * zero-punch rows so an absent day remains actionable even though
 * `attendance_daily` has no source row. It does not change what
 * `loadAttendanceReportRows` returns for its other, list/export/notification
 * consumers - those keep seeing only real attendance events.
 */
export async function fillAttendanceCalendarGaps({
  companyId,
  existingDates,
  fromDate,
  includeNoPunchDays = false,
  profileId,
  profileType,
  toDate
}: {
  companyId: string;
  existingDates: Iterable<string>;
  fromDate: string;
  includeNoPunchDays?: boolean;
  profileId: string;
  // Only the employee/contractor split matters here - loadAttendanceScheduleContext's
  // roster lookup (rosterWorkerType) treats every non-employee profile type the
  // same way, so callers with a wider profile-type enum (e.g. Connect's
  // WorkforceProfileType) should pass "employee" or "contractor" accordingly.
  profileType: "employee" | "contractor";
  toDate: string;
}): Promise<AttendanceReportRow[]> {
  if (!profileId) return [];
  const present = new Set(existingDates);
  const missingDates: string[] = [];
  for (let cursor = fromDate; cursor <= toDate; cursor = addIsoDateDays(cursor, 1)) {
    if (!present.has(cursor)) missingDates.push(cursor);
  }
  if (!missingDates.length) return [];

  const scheduleContext = await loadAttendanceScheduleContext({
    companyId,
    fromDate,
    toDate,
    workers: [{ profileId, profileType }]
  });

  const rows: AttendanceReportRow[] = [];
  for (const punchDate of missingDates) {
    const schedule = scheduleContext.scheduleFor(profileId, punchDate);
    // The generic/default behavior only fills known rest days. DropX One opts
    // into zero-punch rows because regularization must also be available when
    // the attendance engine has no daily row at all.
    if (!includeNoPunchDays && (schedule.dayType === "working" || schedule.dayType === "unassigned")) continue;
    // Offboarded days without punches are not "not reporting" gaps to invent.
    if (!includeNoPunchDays && schedule.dayType === "offboarded") continue;
    const shift = schedule.shift;
    const scheduledMinutes = scheduledDuration(shift);
    const rules = scheduleContext.rulesFor(profileId);
    const attendanceStatus = schedule.dayType === "unassigned"
      ? treatmentLabel(rules.unassigned_shift_treatment, "Needs Review")
      : attendanceDayStatus({
        dayType: schedule.dayType,
        punchCount: 0,
        rules,
        scheduledMinutes,
        status: "",
        workMinutes: 0
      });
    rows.push({
      enrolmentId: "",
      workerCode: "",
      workerName: "",
      workerType: "",
      locationId: null,
      location: "-",
      designation: "-",
      shiftName: shift?.name || schedule.dayType.replaceAll("_", " "),
      shiftCode: shift?.code || "",
      shiftSource: schedule.source,
      scheduledStart: formatClock(shift?.start_time),
      scheduledEnd: formatClock(shift?.end_time),
      scheduledMinutes,
      punchDate,
      inTime: "",
      outTime: "",
      punchTimes: [],
      workHours: "",
      punchCount: 0,
      status: attendanceStatus === "Absent" ? "A" : schedule.dayType,
      attendanceStatus,
      lateMinutes: 0,
      earlyOutMinutes: 0,
      remark: "",
      workMode: "onsite",
      deviceSerial: "",
      labels: {}
    });
  }
  return rows;
}

export async function loadAttendanceReportRows({
  companyId,
  date,
  enrolmentIds: requestedEnrolmentIds,
  fromDate,
  locationIds,
  reportType,
  toDate
}: {
  companyId: string;
  date?: string;
  enrolmentIds?: string[];
  fromDate?: string;
  locationIds?: string[];
  reportType: AttendanceReportType;
  toDate?: string;
}) {
  if (!supabaseAdmin) throw new Error("Supabase service role key is not configured.");
  if (Array.isArray(locationIds) && locationIds.length === 0) return [];
  const admin = supabaseAdmin;

  const baseSelect = `
    enrolment_id,
    worker_type,
    punch_date,
    in_time,
    out_time,
    punch_count,
    work_minutes,
    status,
    remark,
    work_mode,
    wfh_scheduled_start_at,
    wfh_scheduled_end_at,
    wfh_credit_finalized_at,
    employee_id,
    field_executive_id,
    location_id,
    employee_code,
    station_code,
    worker_name,
    in_source,
    out_source,
    manual_in_request_id,
    manual_out_request_id
  `;
  const fallbackSelect = `
    enrolment_id,
    punch_date,
    in_time,
    out_time,
    punch_count,
    work_minutes,
    status,
    remark
  `;
  const runDailyQuery = async (selectColumns: string, includeLocationFilter: boolean) => {
    const enrolmentVariants = biometricIdVariants(requestedEnrolmentIds ?? []);
    const locationChunks = includeLocationFilter && locationIds?.length
      ? chunkedValues(locationIds, ROSTER_WORKER_IN_BATCH_SIZE)
      : [null as string[] | null];
    const enrolmentChunks = enrolmentVariants.length
      ? chunkedValues(enrolmentVariants, ROSTER_WORKER_IN_BATCH_SIZE)
      : [null as string[] | null];
    const rows: Array<Record<string, unknown>> = [];
    for (const locationChunk of locationChunks) {
      for (const enrolmentChunk of enrolmentChunks) {
        let query = admin
          .from("attendance_daily")
          .select(selectColumns)
          .eq("company_id", companyId)
          .order("punch_date", { ascending: false })
          .order("enrolment_id", { ascending: true });

        if (fromDate && toDate) {
          query = query.gte("punch_date", fromDate).lte("punch_date", toDate);
        } else if (date) {
          query = query.eq("punch_date", date);
        }

        if (enrolmentChunk?.length) query = query.in("enrolment_id", enrolmentChunk);
        if (locationChunk?.length) query = query.in("location_id", locationChunk);

        const page = await readAllRows(query);
        if (page.error) return page;
        rows.push(...((page.data ?? []) as Array<Record<string, unknown>>));
      }
    }
    return { data: rows, error: null as { message: string; code?: string } | null };
  };

  let dailyResult = await runDailyQuery(baseSelect, true);
  if (isMissingColumnError(dailyResult.error)) {
    dailyResult = await runDailyQuery(fallbackSelect, false);
  }
  if (dailyResult.error) throw new Error(dailyResult.error.message);

  const dailyRows = mergeDailyRowsAcrossEnrolmentVariants(
    normalizeDailyRows((dailyResult.data ?? []) as Partial<DailyRow>[])
  );
  const employeeIds = Array.from(new Set(dailyRows.map((row) => row.employee_id).filter(Boolean))) as string[];
  const executiveIds = Array.from(new Set(dailyRows.map((row) => row.field_executive_id).filter(Boolean))) as string[];
  const dailyLocationIds = Array.from(new Set(dailyRows.map((row) => row.location_id).filter(Boolean))) as string[];
  const enrolmentIds = Array.from(new Set(dailyRows.map((row) => row.enrolment_id)));
  const biometricVariants = biometricIdVariants([
    ...enrolmentIds,
    ...(requestedEnrolmentIds ?? [])
  ]);
  const [employeeResult, executiveResult, locationResult, biometricEmployeeResult, biometricExecutiveResult, biometricContractorResult, biometricVendorResult, biometricWorkerResult, biometricHelperResult, biometricPickerResult] = await Promise.all([
    employeeIds.length
      ? loadPostgrestInFilterBatches({
        values: employeeIds,
        loadBatch: (idChunk) =>
          admin.from("employees").select("id, employee_code, full_name, designation_id, org_position_id").eq("company_id", companyId).in("id", idChunk)
      })
      : Promise.resolve({ data: [], error: null }),
    executiveIds.length
      ? loadPostgrestInFilterBatches({
        values: executiveIds,
        loadBatch: (idChunk) =>
          admin.from("workforce").select("id, dropx_id, full_name, designation").eq("company_id", companyId).in("id", idChunk)
      })
      : Promise.resolve({ data: [], error: null }),
    dailyLocationIds.length
      ? loadPostgrestInFilterBatches({
        values: dailyLocationIds,
        loadBatch: (idChunk) =>
          admin.from("stations").select("id, station_code, station_name").eq("company_id", companyId).in("id", idChunk)
      })
      : Promise.resolve({ data: [], error: null }),
    biometricVariants.length
      ? loadPostgrestInFilterBatches({
        values: biometricVariants,
        loadBatch: (idChunk) =>
          admin.from("employees").select("id, employee_code, full_name, biometric_id, designation_id, location_id, org_position_id").eq("company_id", companyId).in("biometric_id", idChunk)
      })
      : Promise.resolve({ data: [], error: null }),
    biometricVariants.length
      ? loadPostgrestInFilterBatches({
        values: biometricVariants,
        loadBatch: (idChunk) =>
          admin.from("workforce").select("id, dropx_id, full_name, biometric_id, designation, location_id").eq("company_id", companyId).in("biometric_id", idChunk)
      })
      : Promise.resolve({ data: [], error: null }),
    biometricVariants.length
      ? loadPostgrestInFilterBatches({
        values: biometricVariants,
        loadBatch: (idChunk) =>
          admin.from("contractors").select("id, dropx_id, full_name, biometric_id, designation, location_id").eq("company_id", companyId).in("biometric_id", idChunk)
      })
      : Promise.resolve({ data: [], error: null }),
    biometricVariants.length
      ? loadPostgrestInFilterBatches({
        values: biometricVariants,
        loadBatch: (idChunk) =>
          admin.from("vendors").select("id, dropx_id, full_name, biometric_id, designation, location_id").eq("company_id", companyId).in("biometric_id", idChunk)
      })
      : Promise.resolve({ data: [], error: null }),
    biometricVariants.length
      ? loadPostgrestInFilterBatches({
        values: biometricVariants,
        loadBatch: (idChunk) =>
          admin.from("helpers").select("id, dropx_id, full_name, biometric_id, designation, location_id").eq("company_id", companyId).in("biometric_id", idChunk)
      })
      : Promise.resolve({ data: [], error: null }),
    biometricVariants.length
      ? loadPostgrestInFilterBatches({
        values: biometricVariants,
        loadBatch: (idChunk) =>
          admin.from("workforce_helpers").select("id, dropx_id, full_name, biometric_id, designation, location_id").eq("company_id", companyId).in("biometric_id", idChunk)
      })
      : Promise.resolve({ data: [], error: null }),
    biometricVariants.length
      ? loadPostgrestInFilterBatches({
        values: biometricVariants,
        loadBatch: (idChunk) =>
          admin.from("workforce_pickers").select("id, dropx_id, full_name, biometric_id, designation, location_id").eq("company_id", companyId).in("biometric_id", idChunk)
      })
      : Promise.resolve({ data: [], error: null })
  ]);
  if (employeeResult.error) throw new Error(employeeResult.error.message);
  if (executiveResult.error) throw new Error(executiveResult.error.message);
  if (locationResult.error) throw new Error(locationResult.error.message);
  if (biometricEmployeeResult.error) throw new Error(biometricEmployeeResult.error.message);
  if (biometricExecutiveResult.error) throw new Error(biometricExecutiveResult.error.message);
  if (biometricContractorResult.error) throw new Error(biometricContractorResult.error.message);
  if (biometricVendorResult.error) throw new Error(biometricVendorResult.error.message);
  if (biometricWorkerResult.error) throw new Error(biometricWorkerResult.error.message);
  if (biometricHelperResult.error) throw new Error(biometricHelperResult.error.message);
  if (biometricPickerResult.error) throw new Error(biometricPickerResult.error.message);

  const employeesById = new Map(((employeeResult.data ?? []) as EmployeeLookupRow[]).map((employee) => [employee.id, employee]));
  const executivesById = new Map(((executiveResult.data ?? []) as ExecutiveLookupRow[]).map((executive) => [executive.id, executive]));
  const locationsById = new Map(((locationResult.data ?? []) as LocationLookupRow[]).map((location) => [location.id, location]));
  const biometricWorkers: BiometricWorkerLookup[] = [
    ...((biometricEmployeeResult.data ?? []) as BiometricWorkerLookupRow[]).map((row) => ({ ...row, profileType: "employee" as const })),
    ...((biometricContractorResult.data ?? []) as BiometricWorkerLookupRow[]).map((row) => ({ ...row, profileType: "contractor" as const })),
    ...((biometricVendorResult.data ?? []) as BiometricWorkerLookupRow[]).map((row) => ({ ...row, profileType: "vendor" as const })),
    ...((biometricWorkerResult.data ?? []) as BiometricWorkerLookupRow[]).map((row) => ({ ...row, profileType: "worker" as const })),
    ...((biometricHelperResult.data ?? []) as BiometricWorkerLookupRow[]).map((row) => ({ ...row, profileType: "helper" as const })),
    ...((biometricPickerResult.data ?? []) as BiometricWorkerLookupRow[]).map((row) => ({ ...row, profileType: "picker" as const })),
    ...((biometricExecutiveResult.data ?? []) as BiometricWorkerLookupRow[]).map((row) => ({ ...row, profileType: "field_executive" as const }))
  ];
  const biometricWorkersById = new Map<string, BiometricWorkerLookup>();
  biometricWorkers.forEach((worker) => {
    const key = normalizeBiometricId(worker.biometric_id);
    if (!biometricWorkersById.has(key)) biometricWorkersById.set(key, worker);
  });
  const designationIds = Array.from(new Set([
    ...Array.from(employeesById.values()).map((employee) => employee.designation_id),
    ...biometricWorkers.map((worker) => worker.designation_id)
  ].filter(Boolean))) as string[];
  const designationResult = designationIds.length
    ? await supabaseAdmin.from("designations").select("id, code, name").in("id", designationIds)
    : { data: [], error: null };
  if (designationResult.error) throw new Error(designationResult.error.message);
  const designationsById = new Map(((designationResult.data ?? []) as DesignationLookupRow[]).map((designation) => [designation.id, designation]));

  const punchFilterDates = Array.from(new Set(dailyRows.map((row) => row.punch_date)));
  let punchesByKey = new Map<string, PunchRow[]>();

  if (biometricVariants.length && punchFilterDates.length) {
    const punchRows: PunchRow[] = [];
    const locationChunks = locationIds?.length ? chunkedValues(locationIds, ROSTER_WORKER_IN_BATCH_SIZE) : [null as string[] | null];
    const dateChunks = chunkedValues(punchFilterDates, ROSTER_WORKER_IN_BATCH_SIZE);
    for (const locationChunk of locationChunks) {
      for (const dateChunk of dateChunks) {
        const punchResult = await loadPostgrestInFilterBatches({
          values: biometricVariants,
          loadBatch: async (enrolmentChunk) => {
            let punchQuery = admin
              .from("attendance_punches")
              .select("enrolment_id, punch_date, punch_time, punch_label, device_serial, calculated")
              .eq("company_id", companyId)
              .eq("calculated", true)
              .in("enrolment_id", enrolmentChunk)
              .in("punch_date", dateChunk)
              .order("punch_time", { ascending: true });
            if (locationChunk?.length) punchQuery = punchQuery.in("location_id", locationChunk);
            return punchQuery;
          }
        });
        if (punchResult.error && !isMissingColumnError(punchResult.error)) throw new Error(punchResult.error.message);
        if (!punchResult.error) punchRows.push(...((punchResult.data ?? []) as PunchRow[]));
      }
    }
    punchesByKey = punchRows.reduce((map, punch) => {
      const key = `${punch.enrolment_id}:${punch.punch_date}`;
      const rows = map.get(key) ?? [];
      rows.push(punch);
      map.set(key, rows);
      return map;
    }, new Map<string, PunchRow[]>());
  }

  const reportWorkers = dailyRows.map((row) => {
    const biometricWorker = biometricWorkersById.get(normalizeBiometricId(row.enrolment_id));
    const profileType = row.employee_id || row.worker_type === "employee"
      ? "employee" as const
      : biometricWorker?.profileType ?? "field_executive" as const;
    return {
      profileId: row.employee_id ?? biometricWorker?.id ?? row.field_executive_id ?? "",
      profileType
    };
  }).filter((worker) => worker.profileId);
  const scheduleContext = await loadAttendanceScheduleContext({
    companyId,
    fromDate: fromDate ?? date ?? punchFilterDates.at(-1) ?? istDate(new Date()),
    toDate: toDate ?? date ?? punchFilterDates[0] ?? istDate(new Date()),
    workers: reportWorkers
  });
  const categoryLabel = (profileType: BiometricWorkerLookup["profileType"]) => {
    if (profileType === "employee") return "Employees";
    if (profileType === "field_executive") return "Field Executives";
    if (profileType === "contractor") return "Independent Contractor";
    if (profileType === "vendor") return "Vendors";
    if (profileType === "helper") return "Helpers";
    if (profileType === "picker") return "Pickers";
    return "Workers";
  };

  return dailyRows.map((row) => {
    const employee = row.employee_id ? employeesById.get(row.employee_id) : null;
    const executive = row.field_executive_id ? executivesById.get(row.field_executive_id) : null;
    const designation = employee?.designation_id ? designationsById.get(employee.designation_id) : null;
    const biometricWorker = biometricWorkersById.get(normalizeBiometricId(row.enrolment_id));
    const biometricDesignation = biometricWorker?.designation_id
      ? designationsById.get(biometricWorker.designation_id)
      : null;
    const station = row.location_id ? locationsById.get(row.location_id) : null;
    const punches = punchesForDailyRow(row, punchesByKey);
    const punchTimes = punches.map((punch) => punch.punch_time).filter(Boolean) as string[];
    const storedPunchCount = Number(row.punch_count ?? 0);
    const regularized = isManualRegularizationDay(row);
    // Only rebuild from raw punches when they are richer than the stored day.
    // Approved regularizations often update attendance_daily without inserting a
    // matching OUT punch row — never overwrite those approved times.
    const shouldRecomputeFromPunches = !regularized && punchTimes.length > 0 && (
      punchTimes.length > storedPunchCount
      || (punchTimes.length >= 2 && (!row.out_time || Number(row.work_minutes ?? 0) <= 0))
    );
    const punchSummary = shouldRecomputeFromPunches
      ? summarizeFirstInLastOut(punchTimes)
      : null;
    const effectiveInTime = punchSummary && punchTimes[0]
      ? punchTimes[0]
      : (regularized ? row.in_time : (punchTimes[0] ?? row.in_time));
    const effectiveOutTime = punchSummary
      ? punchSummary.lastOutTime
      : row.out_time;
    const effectivePunchCount = regularized
      ? Math.max(storedPunchCount, 2)
      : Math.max(storedPunchCount, punches.length);
    const creditState = wfhCreditState({ ...row, in_time: effectiveInTime, out_time: effectiveOutTime, punch_count: effectivePunchCount });
    // Score an approved regularization on its corrected clock span, not on a stored
    // total that may predate the correction.
    const regularizedSpan = regularized && effectiveInTime && effectiveOutTime
      ? summarizeFirstInLastOut([effectiveInTime, effectiveOutTime]).workMinutes
      : 0;
    const effectiveWorkMinutes = creditState && creditState !== "credited" ? 0 : punchSummary
      ? punchSummary.workMinutes
      : regularizedSpan > 0 ? regularizedSpan : Number(row.work_minutes ?? 0);
    const effectiveRemark = punchSummary && punchTimes.length >= 2
      ? (String(row.remark ?? "").toLowerCase().includes("single") ? "" : (row.remark ?? ""))
      : (row.remark ?? "");
    const labels = Object.fromEntries(punches.map((punch) => [punch.punch_label, formatTime(punch.punch_time)]));
    const firstDevice = punches.find((punch) => punch.device_serial)?.device_serial ?? "";
    const profileType = row.employee_id || row.worker_type === "employee"
      ? "employee" as const
      : biometricWorker?.profileType ?? "field_executive" as const;
    const profileId = row.employee_id ?? biometricWorker?.id ?? row.field_executive_id ?? null;
    const schedule = scheduleContext.scheduleFor(profileId, row.punch_date);
    const scheduledMinutes = scheduledDuration(schedule.shift);
    const variance = attendanceVariance({
      inTime: effectiveInTime,
      outTime: effectiveOutTime,
      punchDate: row.punch_date,
      rules: scheduleContext.rulesFor(profileId),
      shift: schedule.shift
    });
    const permissionWaivers = regularizationPermissionWaivers(effectiveRemark);
    // An approved business trip is attendance credit, like WFH: no punch times are recorded,
    // but the day is a full present day.
    const businessTripCredit = row.work_mode === "business_trip" && !effectiveInTime && !effectiveOutTime && effectivePunchCount === 0;
    // An approved regularization corrects the clock times only. The corrected span is
    // still scored against policy, so a short approved day shows as Half Day or Absent.
    // Late-in / early-out *permission* waives that timing penalty without changing the day score.
    const attendanceStatus = creditState ? wfhCreditLabel(creditState) : businessTripCredit ? "Full Day" : attendanceDayStatus({
      dayType: schedule.dayType,
      punchCount: effectivePunchCount,
      rules: scheduleContext.rulesFor(profileId),
      scheduledMinutes,
      status: row.status ?? "P",
      workMinutes: effectiveWorkMinutes
    });
    const reportRow: AttendanceReportRow = {
      enrolmentId: row.enrolment_id,
      workerCode: employee?.employee_code ?? executive?.dropx_id ?? biometricWorker?.employee_code ?? biometricWorker?.dropx_id ?? row.employee_code ?? row.enrolment_id,
      workerName: employee?.full_name ?? executive?.full_name ?? biometricWorker?.full_name ?? row.worker_name ?? "Unknown",
      workerType: categoryLabel(profileType),
      locationId: row.location_id ?? biometricWorker?.location_id ?? null,
      location: station?.station_code ?? row.station_code ?? "-",
      designation: designation?.name ?? designation?.code ?? executive?.designation ?? biometricDesignation?.name ?? biometricDesignation?.code ?? biometricWorker?.designation ?? "-",
      shiftName: schedule.shift?.name ?? schedule.shift?.code ?? (schedule.dayType !== "unassigned" && schedule.dayType !== "working" ? schedule.dayType.replaceAll("_", " ") : "Unassigned"),
      shiftCode: schedule.shift?.code ?? "",
      shiftSource: schedule.source,
      scheduledStart: formatClock(schedule.shift?.start_time) === "--:--" && creditState ? formatTime(row.wfh_scheduled_start_at ?? null) : formatClock(schedule.shift?.start_time),
      scheduledEnd: formatClock(schedule.shift?.end_time) === "--:--" && creditState ? formatTime(row.wfh_scheduled_end_at ?? null) : formatClock(schedule.shift?.end_time),
      scheduledMinutes,
      punchDate: row.punch_date,
      inTime: formatTime(effectiveInTime),
      outTime: formatTime(effectiveOutTime),
      punchTimes: punches.map((punch) => formatTime(punch.punch_time)),
      workHours: formatDuration(effectiveWorkMinutes),
      punchCount: effectivePunchCount,
      status: creditState ? (creditState === "credited" ? "P" : "PENDING") : regularized ? "P" : row.status ?? "P",
      wfhCreditState: creditState,
      attendanceStatus,
      lateMinutes: permissionWaivers.late ? 0 : variance.lateMinutes,
      earlyOutMinutes: permissionWaivers.earlyOut ? 0 : variance.earlyOutMinutes,
      remark: effectiveRemark,
      workMode: row.work_mode === "wfh" ? "wfh" as const : row.work_mode === "business_trip" ? "business_trip" as const : "onsite" as const,
      deviceSerial: firstDevice,
      labels
    };
    return reportRow;
  }).filter((row) => (locationIds === undefined || (row.locationId !== null && locationIds.includes(row.locationId))) && reportMatchesType(row, reportType));
}
