import "server-only";
import { wfhCreditState } from "@/lib/wfh-attendance-credit";
import { shiftBounds, shiftPunchMinute } from "@/lib/shift-attendance-view";
import { rosterEligibleFilter, rosterLastWorkingDate } from "@/lib/roster-last-working-day";
import { loadRosterSetupHints } from "@/lib/roster-setup-hints";
import type { CodLocationRow } from "@/lib/ops-pulse/cod";
import { compareRosterPlanPreference, formatShiftClock, isRosterPlanActiveOn } from "@/lib/roster-plan-preference";
import { supabaseAdmin } from "@/lib/supabase-admin";

type Relation<T> = T | T[] | null | undefined;
type WorkerType = "employee" | "contractor";

type Shift = {
  id: string;
  name: string;
  code: string;
  start_time: string;
  end_time: string;
  grace_in_minutes: number | null;
  grace_out_minutes: number | null;
};

type WorkAssignmentRow = {
  engagement_id: string;
  location_id: string | null;
  designation_id: string | null;
  position_title: string | null;
  effective_from: string;
};

type AttendanceRow = {
  work_mode?: string | null;
  wfh_scheduled_start_at?: string | null;
  wfh_scheduled_end_at?: string | null;
  wfh_credit_finalized_at?: string | null;
  enrolment_id: string;
  worker_type: string | null;
  employee_id: string | null;
  contractor_id: string | null;
  in_time: string | null;
  out_time: string | null;
  punch_count: number | null;
  work_minutes: number | null;
  status: string | null;
};

type AttendancePunchRow = {
  enrolment_id: string;
  punch_time: string;
  punch_label: string | null;
  location_id: string | null;
  device_id: string | null;
};

export type OpsPunchLocation = {
  id: string;
  code: string;
  name: string | null;
};

export type OpsStationManpowerPerson = {
  id: string;
  workerType: WorkerType;
  code: string;
  name: string;
  designation: string;
  designationCode: string;
  locationId: string;
  /** Set only with includeLeavers, for someone serving notice. */
  lastWorkingDate?: string | null;
  availability: "Working" | "Completed" | "On leave" | "Roster off" | "Not reported";
  today: {
    workMode?: string | null;
    wfhState?: string | null;
    approvedLeave?: boolean;
    shiftStartsAt?: string | null;
    shiftEndsAt?: string | null;
    rosterSetupStatus?: string | null;
    rosterSetupLabel?: string | null;
    earlyMinutes?: number;
    reported: boolean;
    lateMinutes: number;
    workMinutes: number;
    workMinutesRecorded?: boolean;
    missingPunch: boolean;
    rosterDayType: string | null;
    shiftName: string | null;
    shiftStartTime: string | null;
    shiftEndTime: string | null;
    shiftSource: string | null;
    inTime: string | null;
    outTime: string | null;
    expectedLocation: OpsPunchLocation;
    inLocation: OpsPunchLocation | null;
    outLocation: OpsPunchLocation | null;
    hasLocationMismatch: boolean;
  };
};

export type OpsStationManpowerResult = {
  asOf: string;
  people: OpsStationManpowerPerson[];
};

function relation<T>(value: Relation<T>): T | null {
  return Array.isArray(value) ? value[0] ?? null : value ?? null;
}

function biometricVariants(value: string | null | undefined) {
  const raw = String(value ?? "").trim();
  if (!raw) return [];
  const normalized = raw.replace(/^0+(?=\d)/, "") || "0";
  return [...new Set([raw, normalized, normalized.padStart(6, "0"), normalized.padStart(8, "0")])];
}

function biometricKey(value: string | null | undefined) {
  const raw = String(value ?? "").trim();
  return raw ? raw.replace(/^0+(?=\d)/, "") || "0" : "";
}

function shortDesignation(value: string | null | undefined) {
  const words = String(value ?? "").trim().replace(/[()./-]+/g, " ").split(/\s+/).filter(Boolean);
  if (!words.length) return "—";
  return words.filter((word) => !/^(and|of|the)$/i.test(word)).map((word) => word[0]).join("").toUpperCase().slice(0, 6) || "—";
}

function indiaPunchMinutes(value: string | null | undefined, punchDate: string) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: "Asia/Kolkata"
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === type)?.value ?? "";
  const localDate = `${part("year")}-${part("month")}-${part("day")}`;
  const base = Date.parse(`${punchDate}T00:00:00Z`);
  const local = Date.parse(`${localDate}T00:00:00Z`);
  const dayOffset = Number.isNaN(base) || Number.isNaN(local) ? 0 : Math.round((local - base) / 86400000);
  return Number(part("hour")) * 60 + Number(part("minute")) + dayOffset * 1440;
}

function shiftStartMinutes(value: string | null | undefined) {
  const match = String(value ?? "").match(/^(\d{1,2}):(\d{2})/);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

function isoWeekday(value: string) {
  const day = new Date(`${value}T00:00:00Z`).getUTCDay();
  return day === 0 ? 7 : day;
}

async function allRosterRows<T>(query: () => { range: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }> }) {
  const rows: T[] = [];
  for (let offset = 0; ; offset += 500) {
    const result = await query().range(offset, offset + 499);
    if (result.error) throw new Error(result.error.message);
    rows.push(...result.data ?? []);
    if ((result.data ?? []).length < 500) break;
  }
  return { data: rows, error: null };
}

export async function loadOpsStationManpower(
  companyId: string,
  locations: CodLocationRow[],
  asOf: string,
  /** includeLeavers keeps people serving notice until their last working day (rostering). */
  options: { historical?: boolean; includeLeavers?: boolean } = {}
): Promise<OpsStationManpowerResult> {
  if (!supabaseAdmin) throw new Error("Supabase service role key is not configured.");
  if (!locations.length) return { asOf, people: [] };
  const admin = supabaseAdmin;
  const locationIds = new Set(locations.map((location) => location.id));
  const employeeQuery = admin.from("employees")
    .select("id,employee_code,full_name,biometric_id,location_id,designation_id,people_lifecycle_status,last_working_date")
    .eq("company_id", companyId).is("deleted_at", null);
  const contractorQuery = admin.from("contractors")
    .select("id,dropx_id,full_name,biometric_id,location_id,designation,people_lifecycle_status,last_working_date")
    .eq("company_id", companyId).is("deleted_at", null);
  const engagementQuery = admin.from("hr_engagements")
    .select("id,worker_type,employee_id,contractor_id").eq("company_id", companyId);
  const designationQuery = admin.from("designations").select("id,name,code").eq("company_id", companyId);
  if (options.historical) {
    for (const query of [employeeQuery, contractorQuery]) query
      .or(`date_of_join.is.null,date_of_join.lte.${asOf}`)
      .or(`last_working_date.is.null,last_working_date.gte.${asOf}`)
      .or(`is_active.eq.true,last_working_date.gte.${asOf}`);
    engagementQuery.lte("start_date", asOf).or(`end_date.is.null,end_date.gte.${asOf}`);
  } else {
    for (const query of [employeeQuery, contractorQuery]) {
      query.eq("is_active", true);
      if (options.includeLeavers) query.or(rosterEligibleFilter(asOf));
      else query.not("people_lifecycle_status", "in", '("offboarding","offboarded")');
    }
    engagementQuery.eq("status", "active"); designationQuery.eq("is_active", true);
  }

  const [employeesResult, contractorsResult, engagementsResult, designationsResult] = await Promise.all([
    employeeQuery.limit(5000), contractorQuery.limit(5000), engagementQuery.limit(5000), designationQuery.limit(1000)
  ]);
  const initialError = employeesResult.error ?? contractorsResult.error ?? engagementsResult.error ?? designationsResult.error;
  if (initialError) throw new Error(initialError.message);

  const engagements = engagementsResult.data ?? [];
  const engagementIds = engagements.map((engagement) => engagement.id);
  const assignmentsResult = engagementIds.length ? await admin.from("hr_work_assignments")
    .select("engagement_id,location_id,designation_id,position_title,effective_from")
    .eq("company_id", companyId).eq("is_primary", true)
    .in("engagement_id", engagementIds)
    .lte("effective_from", asOf)
    .or(`effective_to.is.null,effective_to.gte.${asOf}`)
    .order("effective_from", { ascending: false })
    .limit(5000) : { data: [], error: null };
  if (assignmentsResult.error) throw new Error(assignmentsResult.error.message);

  const designationById = new Map((designationsResult.data ?? []).map((designation) => [designation.id, { name: designation.name, code: designation.code }]));
  const assignmentByEngagement = new Map<string, WorkAssignmentRow>();
  for (const assignment of (assignmentsResult.data ?? []) as WorkAssignmentRow[]) {
    if (!assignmentByEngagement.has(assignment.engagement_id)) assignmentByEngagement.set(assignment.engagement_id, assignment);
  }
  const engagementByWorker = new Map<string, typeof engagements[number]>();
  for (const engagement of engagements) {
    const workerId = engagement.worker_type === "employee" ? engagement.employee_id : engagement.contractor_id;
    if (workerId) engagementByWorker.set(`${engagement.worker_type}:${workerId}`, engagement);
  }

  const rawPeople = [
    ...(employeesResult.data ?? []).map((employee) => {
      const engagement = engagementByWorker.get(`employee:${employee.id}`);
      const assignment = engagement ? assignmentByEngagement.get(engagement.id) : null;
      const locationId = assignment?.location_id ?? employee.location_id;
      const designation = (assignment?.designation_id ? designationById.get(assignment.designation_id)?.name : null)
        ?? assignment?.position_title
        ?? (employee.designation_id ? designationById.get(employee.designation_id)?.name : null)
        ?? "Unassigned";
      const designationCode = (assignment?.designation_id ? designationById.get(assignment.designation_id)?.code : null)
        ?? (employee.designation_id ? designationById.get(employee.designation_id)?.code : null)
        ?? shortDesignation(designation);
      return {
        id: employee.id,
        workerType: "employee" as const,
        code: employee.employee_code ?? "—",
        name: employee.full_name,
        biometricId: employee.biometric_id,
        lastWorkingDate: rosterLastWorkingDate(employee.people_lifecycle_status, employee.last_working_date),
        locationId,
        designation,
        designationCode
      };
    }),
    ...(contractorsResult.data ?? []).map((contractor) => {
      const engagement = engagementByWorker.get(`contractor:${contractor.id}`);
      const assignment = engagement ? assignmentByEngagement.get(engagement.id) : null;
      const locationId = assignment?.location_id ?? contractor.location_id;
      const designation = (assignment?.designation_id ? designationById.get(assignment.designation_id)?.name : null)
        ?? assignment?.position_title
        ?? contractor.designation
        ?? "Unassigned";
      const designationCode = (assignment?.designation_id ? designationById.get(assignment.designation_id)?.code : null)
        ?? shortDesignation(designation);
      return {
        id: contractor.id,
        workerType: "contractor" as const,
        code: contractor.dropx_id ?? "—",
        name: contractor.full_name,
        biometricId: contractor.biometric_id,
        lastWorkingDate: rosterLastWorkingDate(contractor.people_lifecycle_status, contractor.last_working_date),
        locationId,
        designation,
        designationCode
      };
    })
  ].filter((person): person is typeof person & { locationId: string } => Boolean(person.locationId && locationIds.has(person.locationId)));

  const employeeIds = rawPeople.filter((person) => person.workerType === "employee").map((person) => person.id);
  const contractorIds = rawPeople.filter(person => person.workerType === "contractor").map(person => person.id);
  const leaveFilters = [employeeIds.length ? `employee_id.in.(${employeeIds.join(",")})` : "", contractorIds.length ? `contractor_id.in.(${contractorIds.join(",")})` : ""].filter(Boolean);
  const workerIds = rawPeople.map((person) => person.id);
  const enrolmentIds = [...new Set(rawPeople.flatMap((person) => biometricVariants(person.biometricId)))];
  const [attendanceResult, punchResult, datedRosterResult, weeklyPlansResult, leaveResult, holidayResult, rosterHints] = await Promise.all([
    admin.from("attendance_daily")
      .select("enrolment_id,worker_type,employee_id,contractor_id,in_time,out_time,punch_count,work_minutes,status,work_mode,wfh_scheduled_start_at,wfh_scheduled_end_at,wfh_credit_finalized_at")
      .eq("company_id", companyId).eq("punch_date", asOf).neq("status", "U").limit(5000),
    enrolmentIds.length ? admin.from("attendance_punches")
      .select("enrolment_id,punch_time,punch_label,location_id,device_id")
      .eq("company_id", companyId).eq("punch_date", asOf).eq("calculated", true)
      .in("enrolment_id", enrolmentIds).order("punch_time", { ascending: true }).limit(5000) : Promise.resolve({ data: [], error: null }),
    workerIds.length ? allRosterRows(() => admin.from("hr_roster_entries")
      .select("worker_type,worker_id,roster_date,day_type,hr_shifts(id,name,code,start_time,end_time,grace_in_minutes,grace_out_minutes),hr_roster_plans!inner(id,status,roster_kind,effective_from,superseded_at,revision_no,updated_at)")
      .eq("company_id", companyId).eq("roster_date", asOf).in("worker_id", workerIds).eq("hr_roster_plans.status", "approved").eq("hr_roster_plans.roster_kind", "dated").order("id")) : Promise.resolve({ data: [], error: null }),
    allRosterRows(() => admin.from("hr_roster_plans")
      .select("id,status,roster_kind,effective_from,superseded_at,revision_no,updated_at")
      .eq("company_id", companyId).eq("status", "approved").eq("roster_kind", "recurring_weekly").lte("effective_from", asOf).order("id")),
    leaveFilters.length ? admin.from("hr_leave_requests")
      .select("employee_id,contractor_id").eq("company_id", companyId).eq("status", "approved").or(leaveFilters.join(",")).lte("start_date", asOf).gte("end_date", asOf).limit(5000) : Promise.resolve({ data: [], error: null }),
    admin.from("hr_payroll_calendar_days")
      .select("calendar_date,day_type,name,location_id")
      .eq("company_id", companyId)
      .eq("is_active", true)
      .eq("calendar_date", asOf)
      .in("day_type", ["paid_holiday", "working_day"])
      .limit(5000),
    loadRosterSetupHints(admin, companyId, workerIds, asOf)
  ]);
  const detailError = attendanceResult.error ?? punchResult.error ?? datedRosterResult.error ?? weeklyPlansResult.error ?? leaveResult.error ?? holidayResult.error;
  if (detailError) throw new Error(detailError.message);
  const calendarDays = (holidayResult.data ?? []) as Array<{ calendar_date: string; day_type: string; name: string | null; location_id: string | null }>;
  const calendarDayFor = (locationId: string) => {
    const matches = calendarDays.filter((day) => !day.location_id || day.location_id === locationId);
    matches.sort((left, right) => Number(Boolean(right.location_id)) - Number(Boolean(left.location_id)));
    return matches[0] ?? null;
  };
  const punchRows = (punchResult.data ?? []) as AttendancePunchRow[];
  const punchDeviceIds = [...new Set(punchRows.map((punch) => punch.device_id).filter((id): id is string => Boolean(id)))];
  const punchDevicesResult = punchDeviceIds.length ? await admin.from("biometric_devices")
    .select("id,location_id")
    .eq("company_id", companyId).in("id", punchDeviceIds).limit(5000) : { data: [], error: null };
  if (punchDevicesResult.error) throw new Error(punchDevicesResult.error.message);
  const deviceLocationById = new Map((punchDevicesResult.data ?? []).map((device) => [device.id, device.location_id]));
  const punchLocationIds = [...new Set([
    ...punchRows.map((punch) => punch.location_id),
    ...(punchDevicesResult.data ?? []).map((device) => device.location_id)
  ].filter((id): id is string => Boolean(id)))];
  const externalPunchLocationsResult = punchLocationIds.length ? await admin.from("stations")
    .select("id,station_code,station_name")
    .eq("company_id", companyId).in("id", punchLocationIds).limit(5000) : { data: [], error: null };
  if (externalPunchLocationsResult.error) throw new Error(externalPunchLocationsResult.error.message);
  const locationById = new Map<string, OpsPunchLocation>();
  for (const location of [...locations, ...(externalPunchLocationsResult.data ?? [])]) {
    locationById.set(location.id, { id: location.id, code: location.station_code, name: location.station_name ?? null });
  }
  const punchesByEnrolment = new Map<string, AttendancePunchRow[]>();
  for (const punch of punchRows) {
    const key = biometricKey(punch.enrolment_id);
    if (!key) continue;
    const rows = punchesByEnrolment.get(key) ?? [];
    rows.push(punch);
    punchesByEnrolment.set(key, rows);
  }
  // People were already scoped to authorised current locations above. A transfer
  // must not hide their approved recurring plan just because it was saved elsewhere.
  const activeWeeklyPlans = weeklyPlansResult.data.filter(plan => isRosterPlanActiveOn(plan, asOf));
  const activeWeeklyPlanIds = activeWeeklyPlans.map((plan) => plan.id);
  const weeklyEntriesResult = activeWeeklyPlanIds.length && workerIds.length ? await allRosterRows(() => admin.from("hr_roster_entries")
    .select("plan_id,worker_type,worker_id,roster_date,day_type,hr_shifts(id,name,code,start_time,end_time,grace_in_minutes,grace_out_minutes)")
    .eq("company_id", companyId).in("plan_id", activeWeeklyPlanIds).in("worker_id", workerIds).order("id")) : { data: [], error: null };
  const weeklyPlanById = new Map(activeWeeklyPlans.map((plan) => [plan.id, plan]));
  const rosterRows = [
    ...(datedRosterResult.data ?? []),
    ...(weeklyEntriesResult.data ?? []).filter((row) => isoWeekday(row.roster_date) === isoWeekday(asOf)).map((row) => ({
      ...row,
      roster_date: asOf,
      hr_roster_plans: weeklyPlanById.get(row.plan_id) ?? null
    }))
  ];

  const attendanceByWorker = new Map<string, AttendanceRow>();
  const personByBiometric = new Map<string, typeof rawPeople[number]>();
  for (const person of rawPeople) for (const variant of biometricVariants(person.biometricId)) personByBiometric.set(`${person.workerType}:${variant}`, person);
  for (const attendance of (attendanceResult.data ?? []) as AttendanceRow[]) {
    const normalizedWorkerType = String(attendance.worker_type ?? "").toLowerCase();
    const workerType: WorkerType | null = normalizedWorkerType === "employee"
      ? "employee"
      : normalizedWorkerType === "individual_contract" || (normalizedWorkerType === "contractor" && Boolean(attendance.contractor_id))
        ? "contractor"
        : null;
    // People attendance calls independent contractors `individual_contract`.
    // Legacy bare `contractor` rows without contractor_id are Workforce data.
    if (!workerType) continue;
    const workerId = workerType === "employee" ? attendance.employee_id : attendance.contractor_id;
    const biometricPerson = biometricVariants(attendance.enrolment_id).map((variant) => personByBiometric.get(`${workerType}:${variant}`)).find(Boolean);
    const key = workerId ? `${workerType}:${workerId}` : biometricPerson ? `${biometricPerson.workerType}:${biometricPerson.id}` : "";
    if (key) attendanceByWorker.set(key, attendance);
  }
  const leaveEmployeeIds = new Set((leaveResult.data ?? []).map((leave) => leave.employee_id));
  const leaveContractorIds = new Set((leaveResult.data ?? []).map(leave => leave.contractor_id));

  const people = rawPeople.map((person): OpsStationManpowerPerson => {
    const roster = rosterRows.filter((row) => {
      const plan = relation(row.hr_roster_plans as Relation<{ status: string; roster_kind: string | null; effective_from: string | null; superseded_at: string | null; revision_no: number | null }>);
      return row.worker_type === person.workerType && row.worker_id === person.id && isRosterPlanActiveOn(plan, asOf);
    }).sort((left, right) => {
      // Ties on roster_kind/revision_no/effective_from happen for real when
      // two approved dated plans briefly cover the same week - updated_at
      // then id make the pick deterministic and prefer the most recently
      // published one instead of an arbitrary row order.
      const leftPlan = relation(left.hr_roster_plans as Relation<{ id: string | null; roster_kind: string | null; effective_from: string | null; revision_no: number | null; updated_at: string | null }>);
      const rightPlan = relation(right.hr_roster_plans as Relation<{ id: string | null; roster_kind: string | null; effective_from: string | null; revision_no: number | null; updated_at: string | null }>);
      return compareRosterPlanPreference(leftPlan, rightPlan);
    })[0];
    const calendar = calendarDayFor(person.locationId);
    // Holiday Master wins over a working or week-off roster, matching People attendance / payroll.
    const rosterDayType = calendar?.day_type === "paid_holiday"
      ? "holiday"
      : calendar?.day_type === "working_day" && roster?.day_type === "weekly_off"
        ? "working"
        : roster?.day_type
          ? String(roster.day_type)
          : null;
    const rosterShift = rosterDayType === "working" ? relation(roster?.hr_shifts as Relation<Shift>) : null;
    const shift = rosterShift;
    const shiftSource = calendar?.day_type === "paid_holiday"
      ? (calendar.name ? `Holiday · ${calendar.name}` : "Holiday")
      : rosterShift
        ? "Active approved roster"
        : null;
    const attendance = attendanceByWorker.get(`${person.workerType}:${person.id}`);
    const punches = punchesByEnrolment.get(biometricKey(attendance?.enrolment_id ?? person.biometricId)) ?? [];
    const sameInstant = (left: string | null | undefined, right: string) => Boolean(left) && new Date(left!).getTime() === new Date(right).getTime();
    const inPunch = punches.find((punch) => sameInstant(attendance?.in_time, punch.punch_time)) ?? punches[0] ?? null;
    const outPunch = attendance?.out_time
      ? punches.find((punch) => sameInstant(attendance.out_time, punch.punch_time)) ?? punches[punches.length - 1] ?? null
      : null;
    const expectedLocation = locationById.get(person.locationId) ?? { id: person.locationId, code: "Assigned location", name: null };
    // Legacy biometric rows store the person's assigned location on the punch.
    // The device mapping is the physical punch location and therefore wins for
    // biometric evidence. App/GPS punches have no device and use location_id.
    const evidenceLocationId = (punch: AttendancePunchRow | null) => punch
      ? (punch.device_id ? deviceLocationById.get(punch.device_id) : null) ?? punch.location_id
      : null;
    const inLocationId = evidenceLocationId(inPunch);
    const outLocationId = evidenceLocationId(outPunch);
    const inLocation = inLocationId ? locationById.get(inLocationId) ?? { id: inLocationId, code: "Unknown location", name: null } : null;
    const outLocation = outLocationId ? locationById.get(outLocationId) ?? { id: outLocationId, code: "Unknown location", name: null } : null;
    const hasLocationMismatch = Boolean(
      (inLocation && inLocation.id !== person.locationId)
      || (outLocation && outLocation.id !== person.locationId)
      || (inLocation && outLocation && inLocation.id !== outLocation.id)
    );
    const actualStart = indiaPunchMinutes(attendance?.in_time, asOf);
    const scheduledStart = shiftStartMinutes(shift?.start_time);
    const lateMinutes = actualStart !== null && scheduledStart !== null
      ? Math.max(0, actualStart - scheduledStart - Number(shift?.grace_in_minutes ?? 0))
      : 0;
    const bounds = shiftBounds(asOf, shift?.start_time, shift?.end_time);
    const actualEnd = attendance?.out_time ? Date.parse(attendance.out_time) : NaN;
    const earlyMinutes = bounds.shiftEndsAt && attendance?.in_time && Number(attendance.punch_count ?? 0) >= 2 && actualEnd > Date.parse(attendance.in_time)
      ? Math.max(0, (shiftPunchMinute(bounds.shiftEndsAt, asOf)! - shiftPunchMinute(attendance.out_time, asOf)!) - Number(shift?.grace_out_minutes ?? 0)) : 0;
    const wfhState = wfhCreditState(attendance ?? {});
    const reported = Boolean(attendance?.in_time);
    const missingPunch = reported && (Number(attendance?.punch_count ?? 0) < 2 || !attendance?.out_time);
    const onLeave = person.workerType === "employee" ? leaveEmployeeIds.has(person.id) : leaveContractorIds.has(person.id);
    const scheduledRest = rosterDayType === "weekly_off" || rosterDayType === "holiday";
    const availability = onLeave ? "On leave"
      : !reported && scheduledRest ? "Roster off"
        : !reported ? "Not reported"
          : missingPunch ? "Working" : "Completed";
    return {
      id: person.id,
      workerType: person.workerType,
      code: person.code,
      name: person.name,
      designation: person.designation,
      designationCode: person.designationCode,
      locationId: person.locationId,
      ...(options.includeLeavers ? { lastWorkingDate: person.lastWorkingDate } : {}),
      availability,
      today: {
        ...bounds,
        rosterSetupStatus: roster || calendar ? null : rosterHints.get(`${person.workerType}:${person.id}`)?.status ?? null,
        rosterSetupLabel: roster || calendar ? null : rosterHints.get(`${person.workerType}:${person.id}`)?.label ?? null,
        earlyMinutes,
        workMode: attendance?.work_mode ?? null,
        wfhState,
        approvedLeave: onLeave,
        reported,
        lateMinutes,
        workMinutes: Number(attendance?.work_minutes ?? 0),
        workMinutesRecorded: attendance?.work_minutes != null,
        missingPunch,
        rosterDayType,
        // Keep holiday / week-off shiftName empty so week-off Excel and timetable
        // filters (`!shiftName`) still include paid holidays with the off bucket.
        shiftName: shift ? `${shift.name} · ${formatShiftClock(shift.start_time)}-${formatShiftClock(shift.end_time)}` : null,
        shiftStartTime: shift?.start_time ?? null,
        shiftEndTime: shift?.end_time ?? null,
        shiftSource,
        inTime: attendance?.in_time ?? null,
        outTime: attendance?.out_time ?? null,
        expectedLocation,
        inLocation,
        outLocation,
        hasLocationMismatch
      }
    };
  }).sort((left, right) => left.name.localeCompare(right.name));

  return { asOf, people };
}
