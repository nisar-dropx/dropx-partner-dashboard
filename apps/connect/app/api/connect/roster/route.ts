import { resolveSsaApprovalManager } from "../../../../../../src/lib/ssa-approval-manager";
import { NextResponse } from "next/server";
import { requireConnectAccount, type ConnectAccount } from "../../../../src/lib/connect-auth";
import { userFacingError } from "../../../../src/lib/user-facing-error";
import { formatShiftClock, preferActiveRosterRowsByKey } from "@/lib/roster-plan-preference";
import { isRosterChangePastDeadline, normalizeRosterChangeDeadlineHour, rosterChangeDeadlineMessage } from "@/lib/roster-change-deadline";
import { supabaseAdmin } from "../../../../src/lib/supabase-admin";
import { workforceOperatingDays } from "../../../../src/lib/workforce-operating-schedule";

type WorkerType = "employee" | "contractor";
type WorkerIdentity = { workerType: WorkerType; workerId: string };
type Shift = { id: string; name: string; code: string; start_time: string; end_time: string };
type PlanMeta = { id?: string; status: string; roster_kind?: string; effective_from?: string; superseded_at?: string | null; revision_no?: number | null; updated_at?: string | null };
type Entry = { id: string; company_id: string; plan_id: string; worker_type: WorkerType; worker_id: string; roster_date: string; day_type: "working" | "weekly_off"; shift_id: string | null; location_id: string | null; hr_shifts?: Shift | Shift[] | null; hr_roster_plans?: PlanMeta | PlanMeta[] | null };
type SwapRow = {
  id: string; requester_entry_id: string; partner_entry_id: string;
  requester_worker_type: WorkerType; requester_worker_id: string;
  partner_worker_type: WorkerType; partner_worker_id: string;
  requester_shift_id: string | null; partner_shift_id: string | null;
  requester_day_type: "working" | "weekly_off"; partner_day_type: "working" | "weekly_off";
  roster_date: string; status: string; requester_note: string | null; partner_note: string | null; manager_note?: string | null; requested_at: string;
};
type WorkforceOperatingSchedule = {
  id: string;
  operating_pincode: string;
  weekly_off_day: number;
  effective_from: string;
  effective_to: string | null;
};

function db() { if (!supabaseAdmin) throw new Error("Database configuration is unavailable."); return supabaseAdmin; }
function clean(value: unknown) { return String(value ?? "").trim(); }
function relation<T>(value: T | T[] | null | undefined): T | null { return Array.isArray(value) ? value[0] ?? null : value ?? null; }
function todayIndia() { return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()); }
function addDays(value: string, days: number) { const date = new Date(`${value}T00:00:00Z`); date.setUTCDate(date.getUTCDate() + days); return date.toISOString().slice(0, 10); }
const ROSTER_VIEW_DAYS = Math.min(35, Math.max(7, Number(process.env.CONNECT_ROSTER_VIEW_DAYS ?? 30) || 30));
function appWorkerType(profileType: string): WorkerType | null { return profileType === "employee" || profileType === "contractor" ? profileType : null; }
function identityKey(identity: WorkerIdentity) { return `${identity.workerType}:${identity.workerId}`; }
function isOwnIdentity(workerType: WorkerType, workerId: string, identities: WorkerIdentity[]) { return identities.some((identity) => identity.workerType === workerType && identity.workerId === workerId); }
function shiftOf(entry: Entry) { return relation(entry.hr_shifts); }
function planOf(entry: Entry) { return relation(entry.hr_roster_plans); }
function hasAssignedWorkingShift(entry: Entry) { return entry.day_type === "weekly_off" || Boolean(entry.shift_id && shiftOf(entry)); }
function rosterAssignmentKey(entry: Entry) {
  if (entry.day_type === "weekly_off") return "weekly_off";
  const shift = shiftOf(entry);
  return shift
    ? `working:${formatShiftClock(shift.start_time)}:${formatShiftClock(shift.end_time)}`
    : "working:unassigned";
}
function isMeaningfulRosterSwap(requester: Entry, partner: Entry) {
  return hasAssignedWorkingShift(requester)
    && hasAssignedWorkingShift(partner)
    && rosterAssignmentKey(requester) !== rosterAssignmentKey(partner);
}
function isoWeekday(date: string) {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return day === 0 ? 7 : day;
}
function projectedEntryId(sourceEntryId: string, date: string) { return `preview:${sourceEntryId}:${date}`; }
function projectedSelection(value: string) {
  const match = /^preview:([0-9a-f-]{36}):(\d{4}-\d{2}-\d{2})$/i.exec(value);
  return match ? { sourceEntryId: match[1], date: match[2] } : null;
}

/** HO / corporate office locations keep cross-designation swaps; stations do not. */
function isHeadOfficeLocation(station: {
  station_code?: string | null;
  station_name?: string | null;
  location_models?: { code?: string | null; name?: string | null } | { code?: string | null; name?: string | null }[] | null;
}) {
  const model = relation(station.location_models);
  const value = `${model?.name ?? ""} ${model?.code ?? ""} ${station.station_code ?? ""} ${station.station_name ?? ""}`.toLowerCase();
  return /\bho\b|head office|corporate office/.test(value);
}

async function stationSameDesignationFlags(companyId: string, locationIds: string[]) {
  const unique = [...new Set(locationIds.filter(Boolean))];
  const flags = new Map<string, boolean>();
  if (!unique.length) return flags;
  for (const id of unique) flags.set(id, true);
  const stations = await db().from("stations")
    .select("id,station_code,station_name,location_models(code,name)")
    .eq("company_id", companyId)
    .in("id", unique);
  if (stations.error) throw new Error(stations.error.message);
  for (const row of stations.data ?? []) {
    flags.set(String(row.id), !isHeadOfficeLocation(row as {
      station_code?: string | null;
      station_name?: string | null;
      location_models?: { code?: string | null; name?: string | null } | { code?: string | null; name?: string | null }[] | null;
    }));
  }
  return flags;
}

async function resolveWorkerDesignationIds(companyId: string, workers: Array<{ workerType: WorkerType; workerId: string }>) {
  const unique = [...new Map(workers.map((worker) => [identityKey(worker), worker])).values()];
  const designations = new Map<string, string | null>();
  for (const worker of unique) designations.set(identityKey(worker), null);
  if (!unique.length) return designations;

  const today = todayIndia();
  const employeeIds = unique.filter((worker) => worker.workerType === "employee").map((worker) => worker.workerId);
  const contractorIds = unique.filter((worker) => worker.workerType === "contractor").map((worker) => worker.workerId);
  const engagementResults = await Promise.all([
    employeeIds.length
      ? db().from("hr_engagements").select("id,worker_type,employee_id,contractor_id").eq("company_id", companyId).eq("worker_type", "employee").eq("status", "active").in("employee_id", employeeIds)
      : Promise.resolve({ data: [] as Array<{ id: string; worker_type: string; employee_id: string | null; contractor_id: string | null }>, error: null }),
    contractorIds.length
      ? db().from("hr_engagements").select("id,worker_type,employee_id,contractor_id").eq("company_id", companyId).eq("worker_type", "contractor").eq("status", "active").in("contractor_id", contractorIds)
      : Promise.resolve({ data: [] as Array<{ id: string; worker_type: string; employee_id: string | null; contractor_id: string | null }>, error: null })
  ]);
  const engagementError = engagementResults.find((result) => result.error)?.error;
  if (engagementError) throw new Error(engagementError.message);

  const engagementToWorker = new Map<string, string>();
  for (const engagement of engagementResults.flatMap((result) => result.data ?? [])) {
    if (engagement.worker_type === "employee" && engagement.employee_id) {
      engagementToWorker.set(String(engagement.id), `employee:${engagement.employee_id}`);
    } else if (engagement.worker_type === "contractor" && engagement.contractor_id) {
      engagementToWorker.set(String(engagement.id), `contractor:${engagement.contractor_id}`);
    }
  }
  const engagementIds = [...engagementToWorker.keys()];
  if (!engagementIds.length) return designations;

  const assignments = await db().from("hr_work_assignments")
    .select("engagement_id,designation_id,effective_from")
    .eq("company_id", companyId)
    .in("engagement_id", engagementIds)
    .eq("is_primary", true)
    .lte("effective_from", today)
    .or(`effective_to.is.null,effective_to.gte.${today}`)
    .order("effective_from", { ascending: false });
  if (assignments.error) throw new Error(assignments.error.message);

  const seenEngagements = new Set<string>();
  for (const assignment of assignments.data ?? []) {
    const engagementId = String(assignment.engagement_id);
    if (seenEngagements.has(engagementId)) continue;
    seenEngagements.add(engagementId);
    const workerKey = engagementToWorker.get(engagementId);
    if (workerKey) designations.set(workerKey, assignment.designation_id ? String(assignment.designation_id) : null);
  }
  return designations;
}

function sameStationDesignation(requesterDesignationId: string | null | undefined, partnerDesignationId: string | null | undefined) {
  return Boolean(requesterDesignationId) && requesterDesignationId === partnerDesignationId;
}

async function resolveWorkerIdentities(account: ConnectAccount, workerType: WorkerType) {
  const canonical = { workerType, workerId: account.id } satisfies WorkerIdentity;
  const workerColumn = workerType === "employee" ? "employee_id" : "contractor_id";
  const engagement = await db().from("hr_engagements").select("person_id").eq("company_id", account.companyId).eq("worker_type", workerType).eq(workerColumn, account.id).eq("status", "active").limit(1).maybeSingle();
  if (engagement.error) throw new Error(engagement.error.message);
  if (!engagement.data?.person_id) return [canonical];
  const aliases = await db().from("hr_engagements").select("worker_type,employee_id,contractor_id").eq("company_id", account.companyId).eq("person_id", engagement.data.person_id);
  if (aliases.error) throw new Error(aliases.error.message);
  const identities: WorkerIdentity[] = [canonical];
  for (const row of aliases.data ?? []) {
    if (row.worker_type === "employee" && row.employee_id) identities.push({ workerType: "employee", workerId: String(row.employee_id) });
    if (row.worker_type === "contractor" && row.contractor_id) identities.push({ workerType: "contractor", workerId: String(row.contractor_id) });
  }
  return [...new Map(identities.map((identity) => [identityKey(identity), identity])).values()];
}

async function expandRecurringOwnEntries(account: ConnectAccount, workerType: WorkerType, identities: WorkerIdentity[], start: string, direct: Entry[]) {
  const preferredDirect = preferActiveRosterRowsByKey(
    direct,
    (entry) => entry.roster_date,
    (entry) => entry.roster_date,
    (entry) => planOf(entry)
  );
  const byDate = new Map<string, Entry>();
  for (const entry of preferredDirect.values()) {
    const current = byDate.get(entry.roster_date);
    if (!current || (entry.worker_type === workerType && entry.worker_id === account.id)) {
      byDate.set(entry.roster_date, entry);
    }
  }
  let locationId = direct.find((entry) => entry.location_id)?.location_id ?? null;
  if (!locationId) {
    const today = todayIndia();
    const workerColumn = workerType === "employee" ? "employee_id" : "contractor_id";
    const engagement = await db().from("hr_engagements").select("id").eq("company_id", account.companyId).eq("worker_type", workerType).eq(workerColumn, account.id).eq("status", "active").maybeSingle();
    if (!engagement.data) return direct;
    const assignment = await db().from("hr_work_assignments").select("location_id").eq("company_id", account.companyId).eq("engagement_id", engagement.data.id).eq("is_primary", true).lte("effective_from", today).or(`effective_to.is.null,effective_to.gte.${today}`).order("effective_from", { ascending: false }).limit(1).maybeSingle();
    locationId = assignment.data?.location_id ?? null;
  }
  if (!locationId) return [...byDate.values()].sort((left, right) => left.roster_date.localeCompare(right.roster_date));

  const patternResults = await Promise.all(identities.map((identity) => db().from("hr_roster_entries")
    .select("id,company_id,plan_id,worker_type,worker_id,roster_date,day_type,shift_id,location_id,hr_shifts(id,name,code,start_time,end_time),hr_roster_plans!inner(id,status,roster_kind,effective_from,superseded_at,revision_no,updated_at)")
    .eq("company_id", account.companyId).eq("worker_type", identity.workerType).eq("worker_id", identity.workerId)
    .eq("location_id", locationId)
    .eq("hr_roster_plans.status", "approved")
    .eq("hr_roster_plans.roster_kind", "recurring_weekly")));
  const patternError = patternResults.find((result) => result.error)?.error;
  if (patternError) throw new Error(patternError.message);
  const patternRows = patternResults.flatMap((result) => result.data ?? []);
  if (!patternRows.length) return [...byDate.values()].sort((left, right) => left.roster_date.localeCompare(right.roster_date));

  const index = new Map<string, Array<{ effectiveFrom: string; supersededAt: string | null; revisionNo: number; entry: Entry }>>();
  for (const row of patternRows) {
    const entry = row as unknown as Entry;
    const plan = relation(entry.hr_roster_plans);
    if (!plan?.effective_from) continue;
    const key = String(isoWeekday(entry.roster_date));
    index.set(key, [...(index.get(key) ?? []), {
      effectiveFrom: plan.effective_from,
      supersededAt: plan.superseded_at ?? null,
      revisionNo: Number(plan.revision_no ?? 0),
      entry
    }]);
  }
  for (const values of index.values()) {
    values.sort((left, right) => right.effectiveFrom.localeCompare(left.effectiveFrom) || right.revisionNo - left.revisionNo);
  }

  const expanded = [...byDate.values()];
  for (let offset = 0; offset < ROSTER_VIEW_DAYS; offset += 1) {
    const date = addDays(start, offset);
    if (byDate.has(date)) continue;
    const match = index.get(String(isoWeekday(date)))?.find((candidate) => candidate.effectiveFrom <= date && (!candidate.supersededAt || date < candidate.supersededAt));
    if (!match) continue;
    expanded.push({ ...match.entry, id: projectedEntryId(match.entry.id, date), roster_date: date });
  }
  return expanded.sort((left, right) => left.roster_date.localeCompare(right.roster_date));
}

async function expandRecurringColleagueEntries(companyId: string, locations: string[], start: string, direct: Entry[]) {
  if (!locations.length) return direct;
  const patternResult = await db().from("hr_roster_entries")
    .select("id,company_id,plan_id,worker_type,worker_id,roster_date,day_type,shift_id,location_id,hr_shifts(id,name,code,start_time,end_time),hr_roster_plans!inner(id,status,roster_kind,effective_from,superseded_at,revision_no,updated_at)")
    .eq("company_id", companyId).in("location_id", locations)
    .eq("hr_roster_plans.status", "approved")
    .eq("hr_roster_plans.roster_kind", "recurring_weekly");
  if (patternResult.error) throw new Error(patternResult.error.message);

  const directKeys = new Set(direct.map((entry) => `${entry.worker_type}:${entry.worker_id}:${entry.location_id}:${entry.roster_date}`));
  const index = new Map<string, Array<{ effectiveFrom: string; supersededAt: string | null; revisionNo: number; entry: Entry }>>();
  const keysByWeekday = new Map<number, Set<string>>();
  for (const row of patternResult.data ?? []) {
    const entry = row as unknown as Entry;
    const plan = planOf(entry);
    if (!plan?.effective_from || !entry.location_id) continue;
    const weekday = isoWeekday(entry.roster_date);
    const key = `${entry.worker_type}:${entry.worker_id}:${entry.location_id}:${weekday}`;
    index.set(key, [...(index.get(key) ?? []), {
      effectiveFrom: plan.effective_from,
      supersededAt: plan.superseded_at ?? null,
      revisionNo: Number(plan.revision_no ?? 0),
      entry
    }]);
    keysByWeekday.set(weekday, new Set([...(keysByWeekday.get(weekday) ?? []), key]));
  }
  for (const values of index.values()) {
    values.sort((left, right) => right.effectiveFrom.localeCompare(left.effectiveFrom) || right.revisionNo - left.revisionNo);
  }

  const expanded = [...direct];
  for (let offset = 0; offset < ROSTER_VIEW_DAYS; offset += 1) {
    const date = addDays(start, offset);
    for (const key of keysByWeekday.get(isoWeekday(date)) ?? []) {
      const match = index.get(key)?.find((candidate) => candidate.effectiveFrom <= date && (!candidate.supersededAt || date < candidate.supersededAt));
      if (!match) continue;
      const directKey = `${match.entry.worker_type}:${match.entry.worker_id}:${match.entry.location_id}:${date}`;
      if (directKeys.has(directKey)) continue;
      expanded.push({ ...match.entry, id: projectedEntryId(match.entry.id, date), roster_date: date });
      directKeys.add(directKey);
    }
  }
  return expanded;
}

async function accountFrom(url: URL, body?: Record<string, unknown>) {
  const accountId = clean(body?.accountId ?? url.searchParams.get("accountId"));
  const profileType = clean(body?.profileType ?? url.searchParams.get("profileType"));
  const workerType = appWorkerType(profileType);
  if (!accountId || !workerType) throw new Error("Roster is available for employees and independent contractors.");
  const account = await requireConnectAccount(profileType as ConnectAccount["profileType"], accountId);
  const identities = await resolveWorkerIdentities(account, workerType);
  return { account, workerType, identities };
}

function assertSwapBeforeCutoff(_requester: Entry, _partner: Entry, rosterDate: string, deadlineHour: number) {
  if (isRosterChangePastDeadline(rosterDate, deadlineHour)) {
    throw new Error(rosterChangeDeadlineMessage(deadlineHour));
  }
}

async function loadRosterChangeDeadlineHour(companyId: string) {
  const settings = await db().from("hr_company_settings").select("roster_change_deadline_hour").eq("company_id", companyId).maybeSingle();
  if (settings.error) throw new Error(settings.error.message);
  return normalizeRosterChangeDeadlineHour(settings.data?.roster_change_deadline_hour);
}

async function immediateManager(companyId: string, workerType: WorkerType, workerId: string) {
  const ssaManager = await resolveSsaApprovalManager({ companyId, workerType, workerId });
  if (ssaManager) return ssaManager.userId;
  const today = todayIndia();
  const workerColumn = workerType === "employee" ? "employee_id" : "contractor_id";
  const engagement = await db().from("hr_engagements").select("id").eq("company_id", companyId).eq("worker_type", workerType).eq(workerColumn, workerId).eq("status", "active").maybeSingle();
  if (engagement.error || !engagement.data) throw new Error(engagement.error?.message ?? "Your People engagement is not configured.");
  const assignment = await db().from("hr_work_assignments").select("id").eq("company_id", companyId).eq("engagement_id", engagement.data.id).eq("is_primary", true).lte("effective_from", today).or(`effective_to.is.null,effective_to.gte.${today}`).order("effective_from", { ascending: false }).limit(1).maybeSingle();
  if (assignment.error || !assignment.data) throw new Error(assignment.error?.message ?? "Your current work assignment is not configured.");
  const reporting = await db().from("hr_reporting_relationships").select("manager_assignment_id").eq("company_id", companyId).eq("subject_assignment_id", assignment.data.id).eq("relationship_type", "solid_line").eq("is_primary", true).lte("effective_from", today).or(`effective_to.is.null,effective_to.gte.${today}`).order("effective_from", { ascending: false }).limit(1).maybeSingle();
  if (reporting.error || !reporting.data) throw new Error(reporting.error?.message ?? "Your immediate reporting manager is not configured.");
  const managerAssignment = await db().from("hr_work_assignments").select("engagement_id").eq("company_id", companyId).eq("id", reporting.data.manager_assignment_id).maybeSingle();
  if (managerAssignment.error || !managerAssignment.data) throw new Error(managerAssignment.error?.message ?? "Manager assignment is inactive.");
  const managerEngagement = await db().from("hr_engagements").select("person_id").eq("company_id", companyId).eq("id", managerAssignment.data.engagement_id).eq("status", "active").maybeSingle();
  if (managerEngagement.error || !managerEngagement.data) throw new Error(managerEngagement.error?.message ?? "Manager engagement is inactive.");
  const link = await db().from("hr_user_person_links").select("user_id,status").eq("company_id", companyId).eq("person_id", managerEngagement.data.person_id).maybeSingle();
  if (link.error || !link.data || link.data.status !== "active") throw new Error(link.error?.message ?? "Your manager does not have an active People login.");
  return link.data.user_id;
}

async function notifyWorker(input: { companyId: string; workerType: WorkerType; workerId: string; event: string; sourceKey: string; title: string; body: string; data?: Record<string, unknown> }) {
  await db().from("mob_app_notifications").upsert({ company_id: input.companyId, recipient_profile_type: input.workerType, recipient_account_id: input.workerId, event_code: input.event, source_key: input.sourceKey, title: input.title, body: input.body, route: "roster", data: input.data ?? {}, push_status: "not_configured" }, { onConflict: "company_id,event_code,source_key,recipient_account_id", ignoreDuplicates: true });
}

async function rosterPayload(account: ConnectAccount, workerType: WorkerType, identities: WorkerIdentity[]) {
  const start = todayIndia();
  const end = addDays(start, ROSTER_VIEW_DAYS - 1);
  const entryResults = await Promise.all(identities.map((identity) => db().from("hr_roster_entries")
    .select("id,company_id,plan_id,worker_type,worker_id,roster_date,day_type,shift_id,location_id,hr_shifts(id,name,code,start_time,end_time),hr_roster_plans!inner(id,status,roster_kind,effective_from,superseded_at,revision_no,updated_at)")
    .eq("company_id", account.companyId).eq("worker_type", identity.workerType).eq("worker_id", identity.workerId)
    .gte("roster_date", start).lte("roster_date", end).eq("hr_roster_plans.status", "approved").order("roster_date")));
  const entryError = entryResults.find((result) => result.error)?.error;
  if (entryError) throw new Error(entryError.message);
  const directEntries = entryResults.flatMap((result) => result.data ?? []) as unknown as Entry[];
  const own = await expandRecurringOwnEntries(account, workerType, identities, start, directEntries);
  const locations = [...new Set(own.map((entry) => entry.location_id).filter(Boolean))] as string[];
  let colleagueEntries: Entry[] = [];
  if (locations.length) {
    const colleagues = await db().from("hr_roster_entries")
      .select("id,company_id,plan_id,worker_type,worker_id,roster_date,day_type,shift_id,location_id,hr_shifts(id,name,code,start_time,end_time),hr_roster_plans!inner(id,status,roster_kind,effective_from,superseded_at,revision_no,updated_at)")
      .eq("company_id", account.companyId).in("location_id", locations).gte("roster_date", start).lte("roster_date", end).eq("hr_roster_plans.status", "approved");
    if (colleagues.error) throw new Error(colleagues.error.message);
    const preferredColleagues = [...preferActiveRosterRowsByKey(
      (colleagues.data ?? []) as unknown as Entry[],
      (entry) => entry.roster_date,
      (entry) => `${entry.worker_type}:${entry.worker_id}:${entry.roster_date}`,
      (entry) => planOf(entry)
    ).values()];
    colleagueEntries = await expandRecurringColleagueEntries(account.companyId, locations, start, preferredColleagues);
  }
  const swapColumns = "id,requester_entry_id,partner_entry_id,requester_worker_type,requester_worker_id,partner_worker_type,partner_worker_id,requester_shift_id,partner_shift_id,requester_day_type,partner_day_type,roster_date,status,requester_note,partner_note,requested_at";
  const swapColumnsWithNote = `${swapColumns},manager_note`;
  let swapResults = await Promise.all(identities.flatMap((identity) => [
    db().from("hr_roster_swap_requests").select(swapColumnsWithNote).eq("company_id", account.companyId).eq("requester_worker_type", identity.workerType).eq("requester_worker_id", identity.workerId).order("requested_at", { ascending: false }).limit(30),
    db().from("hr_roster_swap_requests").select(swapColumnsWithNote).eq("company_id", account.companyId).eq("partner_worker_type", identity.workerType).eq("partner_worker_id", identity.workerId).order("requested_at", { ascending: false }).limit(30)
  ]));
  if (swapResults.some((result) => result.error && /manager_note/i.test(result.error.message))) {
    swapResults = await Promise.all(identities.flatMap((identity) => [
      db().from("hr_roster_swap_requests").select(swapColumns).eq("company_id", account.companyId).eq("requester_worker_type", identity.workerType).eq("requester_worker_id", identity.workerId).order("requested_at", { ascending: false }).limit(30),
      db().from("hr_roster_swap_requests").select(swapColumns).eq("company_id", account.companyId).eq("partner_worker_type", identity.workerType).eq("partner_worker_id", identity.workerId).order("requested_at", { ascending: false }).limit(30)
    ])) as typeof swapResults;
  }
  const swapError = swapResults.find((result) => result.error)?.error;
  if (swapError) throw new Error(swapError.message);
  const swaps = [...new Map(swapResults.flatMap((result) => result.data ?? []).map((item) => [item.id, item])).values()]
    .sort((left, right) => String(right.requested_at).localeCompare(String(left.requested_at)))
    .slice(0, 30) as unknown as SwapRow[];
  const participantEntries = [
    ...colleagueEntries.map((item) => ({ worker_type: item.worker_type, worker_id: item.worker_id })),
    ...swaps.flatMap((item) => [
      { worker_type: item.requester_worker_type, worker_id: item.requester_worker_id },
      { worker_type: item.partner_worker_type, worker_id: item.partner_worker_id }
    ])
  ];
  const employeeIds = [...new Set(participantEntries.filter((item) => item.worker_type === "employee").map((item) => item.worker_id))];
  const contractorIds = [...new Set(participantEntries.filter((item) => item.worker_type === "contractor").map((item) => item.worker_id))];
  const storedShiftIds = [...new Set(swaps.flatMap((item) => [item.requester_shift_id, item.partner_shift_id]).filter(Boolean))] as string[];
  const [employees, contractors, storedShifts] = await Promise.all([
    employeeIds.length ? db().from("employees").select("id,employee_code,full_name").in("id", employeeIds) : Promise.resolve({ data: [], error: null }),
    contractorIds.length ? db().from("contractors").select("id,dropx_id,full_name").in("id", contractorIds) : Promise.resolve({ data: [], error: null }),
    storedShiftIds.length ? db().from("hr_shifts").select("id,name,code,start_time,end_time").in("id", storedShiftIds) : Promise.resolve({ data: [], error: null })
  ]);
  if (employees.error || contractors.error || storedShifts.error) throw new Error(employees.error?.message ?? contractors.error?.message ?? storedShifts.error?.message ?? "Roster could not be loaded.");
  const names = new Map<string, { name: string; code: string }>();
  for (const item of employees.data ?? []) names.set(`employee:${item.id}`, { name: item.full_name, code: item.employee_code });
  for (const item of contractors.data ?? []) names.set(`contractor:${item.id}`, { name: item.full_name, code: item.dropx_id });
  const shifts = new Map<string, Shift>();
  for (const item of storedShifts.data ?? []) shifts.set(item.id, item as Shift);
  const leadHours = await loadRosterChangeDeadlineHour(account.companyId);
  const entriesById = new Map([...own, ...colleagueEntries].map((entry) => [entry.id, entry]));
  const colleagueWorkers = colleagueEntries.map((item) => ({ workerType: item.worker_type, workerId: item.worker_id }));
  const [designationByWorker, stationDesignationRequired] = await Promise.all([
    resolveWorkerDesignationIds(account.companyId, [...identities, ...colleagueWorkers]),
    stationSameDesignationFlags(account.companyId, locations)
  ]);
  const requesterDesignationId = identities
    .map((identity) => designationByWorker.get(identityKey(identity)) ?? null)
    .find((value) => Boolean(value)) ?? null;
  const days = own.map((entry) => {
    const requireSameDesignation = Boolean(entry.location_id && stationDesignationRequired.get(entry.location_id));
    const meaningfulPartners = colleagueEntries.filter((candidate) => candidate.id !== entry.id
      && candidate.roster_date === entry.roster_date
      && candidate.location_id === entry.location_id
      && !isOwnIdentity(candidate.worker_type, candidate.worker_id, identities)
      && isMeaningfulRosterSwap(entry, candidate)
      && (!requireSameDesignation || sameStationDesignation(
        requesterDesignationId,
        designationByWorker.get(`${candidate.worker_type}:${candidate.worker_id}`) ?? null
      )));
    const partners = meaningfulPartners.filter((candidate) => {
      try { assertSwapBeforeCutoff(entry, candidate, entry.roster_date, leadHours); return true; }
      catch { return false; }
    }).map((candidate) => ({ id: candidate.id, workerType: candidate.worker_type, workerId: candidate.worker_id, ...names.get(`${candidate.worker_type}:${candidate.worker_id}`), dayType: candidate.day_type, shift: candidate.day_type === "weekly_off" ? null : shiftOf(candidate) }));
    const canSwap = !meaningfulPartners.length || Boolean(partners.length);
    return {
      id: entry.id, date: entry.roster_date, dayType: entry.day_type, locationId: entry.location_id,
      shift: entry.day_type === "weekly_off" ? null : shiftOf(entry),
      isProjected: entry.id.startsWith("preview:"), canSwap, partners
    };
  });
  const requests = swaps.map((request) => {
    const requesterEntry = entriesById.get(request.requester_entry_id);
    const partnerEntry = entriesById.get(request.partner_entry_id);
    const isRequester = isOwnIdentity(request.requester_worker_type, request.requester_worker_id, identities);
    const counterpartKey = isRequester
      ? `${request.partner_worker_type}:${request.partner_worker_id}`
      : `${request.requester_worker_type}:${request.requester_worker_id}`;
    return {
      id: request.id,
      date: request.roster_date,
      status: request.status,
      note: request.requester_note,
      managerNote: "manager_note" in request ? request.manager_note : null,
      requestedAt: request.requested_at,
      isRequester,
      isPartner: !isRequester,
      counterpart: names.get(counterpartKey) ?? { name: "Colleague", code: "" },
      requesterShift: request.requester_day_type === "weekly_off" ? null : (requesterEntry ? shiftOf(requesterEntry) : null) ?? (request.requester_shift_id ? shifts.get(request.requester_shift_id) ?? null : null),
      partnerShift: request.partner_day_type === "weekly_off" ? null : (partnerEntry ? shiftOf(partnerEntry) : null) ?? (request.partner_shift_id ? shifts.get(request.partner_shift_id) ?? null : null),
      requesterDayType: request.requester_day_type,
      partnerDayType: request.partner_day_type
    };
  });
  return { days, leadHours, requests, self: { workerType, workerId: account.id }, viewDays: ROSTER_VIEW_DAYS };
}

/**
 * Delivery Associates work by operating area, rather than clock shifts. This
 * is a read-only view of the Workforce-owned pincode and weekly-off schedule.
 */
async function workforceRosterPayload(account: ConnectAccount) {
  const start = todayIndia();
  const end = addDays(start, ROSTER_VIEW_DAYS - 1);
  const assignments = await db().from("workforce_operating_schedules")
    .select("id,operating_pincode,weekly_off_day,effective_from,effective_to")
    .eq("company_id", account.companyId)
    .eq("workforce_id", account.id)
    .lte("effective_from", end)
    .or(`effective_to.is.null,effective_to.gte.${start}`)
    .order("effective_from", { ascending: false });
  if (assignments.error) throw new Error(assignments.error.message);

  const schedule = (assignments.data ?? []) as unknown as WorkforceOperatingSchedule[];
  const days = workforceOperatingDays(schedule,start,ROSTER_VIEW_DAYS);

  return {
    days,
    leadHours: 0,
    requests: [],
    self: { workerType: "workforce", workerId: account.id },
    viewDays: ROSTER_VIEW_DAYS,
    readOnly: true,
    source: "workforce" as const,
    operatingPincode: schedule.find((item) => item.effective_from <= start && (!item.effective_to || item.effective_to >= start))?.operating_pincode ?? null
  };
}

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const accountId = clean(url.searchParams.get("accountId"));
    const profileType = clean(url.searchParams.get("profileType"));
    if (profileType === "workforce") {
      if (!accountId) throw new Error("Select your Workforce account.");
      const account = await requireConnectAccount("workforce", accountId);
      return NextResponse.json(await workforceRosterPayload(account), { headers: { "Cache-Control": "private, no-store" } });
    }
    const { account, workerType, identities } = await accountFrom(url);
    return NextResponse.json(await rosterPayload(account, workerType, identities), { headers: { "Cache-Control": "private, no-store" } });
  }
  catch (error) { return NextResponse.json({ error: userFacingError(error, "Unable to load roster.") }, { status: 400 }); }
}

export async function POST(request: Request) {
  try {
    const body = await request.json() as Record<string, unknown>;
    const { account, workerType, identities } = await accountFrom(new URL(request.url), body);
    const requesterEntryId = clean(body.requesterEntryId); const partnerEntryId = clean(body.partnerEntryId); const requestedDate = clean(body.rosterDate); const note = clean(body.note).slice(0, 500);
    if (!requesterEntryId || !partnerEntryId || requesterEntryId === partnerEntryId) throw new Error("Select a valid shift partner.");
    const requesterSelection = projectedSelection(requesterEntryId);
    const partnerSelection = projectedSelection(partnerEntryId);
    if ((requesterSelection && requesterSelection.date !== requestedDate) || (partnerSelection && partnerSelection.date !== requestedDate)) throw new Error("The selected recurring shift does not match this date.");
    const requesterSourceId = requesterSelection?.sourceEntryId ?? requesterEntryId;
    const partnerSourceId = partnerSelection?.sourceEntryId ?? partnerEntryId;
    const entries = await db().from("hr_roster_entries").select("id,company_id,plan_id,worker_type,worker_id,roster_date,day_type,shift_id,location_id,hr_shifts(id,name,code,start_time,end_time),hr_roster_plans!inner(id,status,roster_kind,effective_from,superseded_at,revision_no,updated_at)").eq("company_id", account.companyId).in("id", [requesterSourceId, partnerSourceId]);
    if (entries.error || entries.data?.length !== 2) throw new Error(entries.error?.message ?? "One of the roster entries is unavailable.");
    const requester = entries.data.find((item) => item.id === requesterSourceId) as unknown as Entry;
    const partner = entries.data.find((item) => item.id === partnerSourceId) as unknown as Entry;
    if (!isOwnIdentity(requester.worker_type, requester.worker_id, identities)) throw new Error("You can request a swap only for your own roster.");
    if (planOf(requester)?.status !== "approved" || planOf(partner)?.status !== "approved") throw new Error("Only approved roster shifts can be swapped.");
    const rosterDate = requestedDate || requester.roster_date;
    if (requesterSelection?.date !== partnerSelection?.date && requesterSelection && partnerSelection) throw new Error("Choose a colleague from the same date.");
    if (requester.location_id !== partner.location_id) throw new Error("Choose a colleague from the same location.");
    if (!isMeaningfulRosterSwap(requester, partner)) throw new Error("Choose a colleague whose roster is different for this date.");
    if (requester.location_id) {
      const stationDesignationRequired = await stationSameDesignationFlags(account.companyId, [requester.location_id]);
      if (stationDesignationRequired.get(requester.location_id)) {
        const designations = await resolveWorkerDesignationIds(account.companyId, [
          { workerType: requester.worker_type, workerId: requester.worker_id },
          { workerType: partner.worker_type, workerId: partner.worker_id }
        ]);
        const requesterDesignationId = designations.get(`${requester.worker_type}:${requester.worker_id}`) ?? null;
        const partnerDesignationId = designations.get(`${partner.worker_type}:${partner.worker_id}`) ?? null;
        if (!sameStationDesignation(requesterDesignationId, partnerDesignationId)) {
          throw new Error("Choose a colleague with the same designation.");
        }
      }
    }
    assertSwapBeforeCutoff(requester, partner, rosterDate, await loadRosterChangeDeadlineHour(account.companyId));
    // People policy: roster_swap = immediate reporting manager only (no L2 / HR).
    const managerUserId = await immediateManager(account.companyId, requester.worker_type, requester.worker_id);
    if (!managerUserId) throw new Error("No reporting manager is set for this person, so the swap cannot be sent for approval.");
    const approvalSteps = [{
      step_name: "Immediate reporting manager approval",
      approver_user_id: managerUserId,
      approver_person_id: null,
      route_id: null,
      resolved_via: "reporting_chain",
      original_approver_person_id: null,
      fallback_reason: null
    }];
    let created = await db().rpc("hr_create_roster_swap_request_v2", {
      p_company_id: account.companyId,
      p_requester_source_entry_id: requester.id,
      p_partner_source_entry_id: partner.id,
      p_roster_date: rosterDate,
      p_requester_worker_type: requester.worker_type,
      p_requester_worker_id: requester.worker_id,
      p_approval_steps: approvalSteps,
      p_requester_note: note || null
    });
    if (created.error && /Could not find the function|schema cache|does not exist/i.test(created.error.message)) {
      created = await db().rpc("hr_create_roster_swap_request", { p_company_id: account.companyId, p_requester_source_entry_id: requester.id, p_partner_source_entry_id: partner.id, p_roster_date: rosterDate, p_requester_worker_type: requester.worker_type, p_requester_worker_id: requester.worker_id, p_approver_user_id: managerUserId, p_requester_note: note || null });
    }
    if (created.error) throw new Error(created.error.message);
    const requestId = String(created.data);
    await notifyWorker({ companyId: account.companyId, workerType: partner.worker_type, workerId: partner.worker_id, event: "roster_swap_requested", sourceKey: requestId, title: "Shift swap request", body: `${account.name ?? account.reference ?? "A colleague"} wants to swap the ${rosterDate} shift with you.`, data: { requestId, rosterDate } });
    return NextResponse.json({ ok: true, notice: "Swap request sent to your colleague." });
  } catch (error) { return NextResponse.json({ error: userFacingError(error, "Unable to request the shift swap.") }, { status: 400 }); }
}

export async function PATCH(request: Request) {
  try {
    const body = await request.json() as Record<string, unknown>;
    const { account, identities } = await accountFrom(new URL(request.url), body);
    const requestId = clean(body.requestId); const action = clean(body.action); const note = clean(body.note).slice(0, 500);
    if (!requestId || !["accept", "reject", "cancel"].includes(action)) throw new Error("Choose a valid swap action.");
    const current = await db().from("hr_roster_swap_requests").select("*").eq("company_id", account.companyId).eq("id", requestId).maybeSingle();
    if (current.error || !current.data) throw new Error(current.error?.message ?? "Swap request was not found.");
    if (action === "cancel") {
      if (!isOwnIdentity(current.data.requester_worker_type, current.data.requester_worker_id, identities) || !["pending_partner", "pending_manager"].includes(current.data.status)) throw new Error("This swap request cannot be cancelled.");
      const cancelled = await db().rpc("hr_cancel_roster_swap", { p_company_id: account.companyId, p_request_id: requestId, p_requester_worker_type: current.data.requester_worker_type, p_requester_worker_id: current.data.requester_worker_id });
      if (cancelled.error) throw new Error(cancelled.error.message);
      await notifyWorker({ companyId: account.companyId, workerType: current.data.partner_worker_type, workerId: current.data.partner_worker_id, event: "roster_swap_cancelled", sourceKey: requestId, title: "Shift swap cancelled", body: `The swap request for ${current.data.roster_date} was cancelled.` });
      return NextResponse.json({ ok: true, notice: "Swap request cancelled." });
    }
    if (!isOwnIdentity(current.data.partner_worker_type, current.data.partner_worker_id, identities)) throw new Error("This swap request is assigned to another colleague.");
    const response = await db().rpc("hr_partner_decide_roster_swap", { p_company_id: account.companyId, p_request_id: requestId, p_partner_worker_type: current.data.partner_worker_type, p_partner_worker_id: current.data.partner_worker_id, p_accept: action === "accept", p_note: note || null });
    if (response.error) throw new Error(response.error.message);
    const decided = response.data as typeof current.data;
    await notifyWorker({ companyId: account.companyId, workerType: decided.requester_worker_type, workerId: decided.requester_worker_id, event: action === "accept" ? "roster_swap_partner_accepted" : "roster_swap_rejected", sourceKey: requestId, title: action === "accept" ? "Swap partner accepted" : "Shift swap declined", body: action === "accept" ? `Your colleague accepted. Manager approval is now pending for ${decided.roster_date}.` : `Your colleague declined the swap for ${decided.roster_date}.` });
    if (action === "accept") {
      // hr_partner_decide_roster_swap's return isn't formally typed against
      // hr_roster_swap_requests's own columns, so read approver_user_id
      // defensively - if the RPC's shape ever changes, skip the manager
      // notification instead of writing a bad/undefined recipient_user_id.
      const approverUserId = (response.data as Record<string, unknown> | null)?.approver_user_id;
      if (typeof approverUserId === "string" && approverUserId) {
        await db().from("people_web_notifications").upsert({ company_id: account.companyId, recipient_user_id: approverUserId, event_code: "roster_swap_approval_required", title: "Shift swap awaiting approval", body: `Both people accepted a shift swap for ${decided.roster_date}.`, href: "/approvals", source_key: requestId, data: { requestId, rosterDate: decided.roster_date } }, { onConflict: "company_id,event_code,source_key,recipient_user_id", ignoreDuplicates: true });
      }
    }
    return NextResponse.json({ ok: true, notice: action === "accept" ? "Accepted. Sent to the reporting manager." : "Swap request declined." });
  } catch (error) { return NextResponse.json({ error: userFacingError(error, "Unable to update the shift swap.") }, { status: 400 }); }
}
