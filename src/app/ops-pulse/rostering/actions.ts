"use server";

import { revalidatePath } from "next/cache";
import * as XLSX from "xlsx";
import { hasPermission, isCompanyOwner, requirePagePermission, type AuthorizationContext } from "@/lib/authorization";
import { requireCompanyId } from "@/lib/company-scope";
import {
  addRosterDays,
  canUseRosterLocation,
  indiaToday,
  canApproveOpsRosterHr,
  findWeekOffCapViolation,
  loadOpsRosterCapabilities,
  loadOpsRosteringPolicy,
  resolveOpsRosterApprovalRoute,
  resolveOpsRosterLocationScopeIds,
  rosterSubmissionWindowError,
  rosterMonday,
  rosterPlanLocationIds
} from "@/lib/ops-pulse/rostering";
import { nextRosterOccurrenceOnOrAfter, rosterMonthMinWeekStart } from "@/lib/ops-pulse/roster-interactions";
import { isRosterChangePastDeadline, rosterChangeDeadlineMessage } from "@/lib/roster-change-deadline";
import {
  expandRosterPatternDates,
  expandTemplateEntryAcrossWindow,
  normalizeRosterCell,
  recurringRosterDays,
  resolveActiveRosterShift,
  resolveRosterBulkUploadWindow
} from "@/lib/ops-pulse/recurring-roster-import";
import { loadOpsStationManpower } from "@/lib/ops-pulse/station-manpower";
import { isAfterLastWorkingDay, lastWorkingDayMessage } from "@/lib/roster-last-working-day";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { retireFullyReplacedRosterPlans } from "@/lib/roster-supersession";

type RosterChange = {
  workerType: "employee" | "contractor";
  workerId: string;
  date: string;
  dayType?: "working" | "weekly_off";
  shiftId?: string | null;
  notes?: string | null;
  remove?: boolean;
};

type PreparedRosterEntry = {
  workerType: "employee" | "contractor";
  workerId: string;
  rosterDate: string;
  dayType: "working" | "weekly_off";
  shiftId: string | null;
  notes: string | null;
};

type ActionResult = {
  ok: true;
  message: string;
  planId?: string;
  periodStart?: string;
  periodEnd?: string;
  rosterKind?: string;
  entries?: PreparedRosterEntry[];
  /**
   * True when this call actually wrote to hr_roster_plans (recalled a pending-approval
   * plan, or realigned/reused an existing open draft) — the server has something new to
   * tell other viewers, so a follow-up router.refresh() is worthwhile. False when the
   * result is purely computed in-memory from the approved baseline (no draft exists yet):
   * nothing changed server-side, so there is nothing for a refresh to reconcile, and the
   * caller's own local optimistic state is already the complete, correct picture.
   */
  persisted?: boolean;
} | { ok: false; message: string };

function db() {
  if (!supabaseAdmin) throw new Error("Database service is unavailable.");
  return supabaseAdmin;
}

function validDate(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
}

function rosterCutoffMessage(hour: number) {
  return `${rosterChangeDeadlineMessage(hour)} Past and locked dates cannot be edited.`;
}

/** Ops workspace treats null planning_channel as Ops (legacy rows). */
function isOpsPlanningChannel(value: string | null | undefined) {
  return value == null || value === "ops";
}

/** Same lock window as grid save — import must not bypass it. Tomorrow stays editable until today's configured deadline hour. */
function isOpsRosterChangePastCutoff(input: {
  rosterKind: string | null | undefined;
  templateOrDate: string;
  cutoffAsOf: string;
  changeDeadlineHour: number;
  nowMs?: number;
}) {
  const cutoffDate = input.rosterKind === "recurring_weekly"
    ? nextRosterOccurrenceOnOrAfter(input.templateOrDate, input.cutoffAsOf)
    : input.templateOrDate;
  return isRosterChangePastDeadline(cutoffDate, input.changeDeadlineHour, input.nowMs ?? Date.now());
}

async function assertPlanner(authorization: AuthorizationContext) {
  const capabilities = await loadOpsRosterCapabilities(authorization);
  if (!capabilities.canPlan) throw new Error("Your designation is not authorised to plan rosters. Contact HR.");
  return capabilities;
}

async function authorisedStation(companyId: string, authorization: AuthorizationContext, locationId: string) {
  const locationScopeIds = await resolveOpsRosterLocationScopeIds(authorization);
  if (!locationId || !canUseRosterLocation(authorization, locationId, locationScopeIds)) {
    throw new Error("This station is outside your OpsPulse location access.");
  }
  const result = await db().from("stations")
    .select("id,station_code,station_name")
    .eq("company_id", companyId)
    .eq("id", locationId)
    .eq("is_active", true)
    .or("hide_from_location_list.is.null,hide_from_location_list.eq.false")
    .maybeSingle();
  if (result.error) throw new Error(result.error.message);
  if (!result.data) throw new Error("This station is not available.");
  return result.data;
}

async function loadPlan(companyId: string, authorization: AuthorizationContext, planId: string) {
  const locationScopeIds = await resolveOpsRosterLocationScopeIds(authorization);
  const result = await db().from("hr_roster_plans")
    .select("id,name,period_start,period_end,status,location_id,created_by,submitted_by,roster_kind,effective_from,revision_no,supersedes_plan_id,hr_roster_plan_locations(location_id)")
    .eq("company_id", companyId)
    .eq("id", planId)
    .maybeSingle();
  if (result.error) throw new Error(result.error.message);
  if (!result.data || !rosterPlanLocationIds(result.data).every((locationId) => canUseRosterLocation(authorization, locationId, locationScopeIds))) {
    throw new Error("This roster is outside your OpsPulse location access.");
  }
  return result.data;
}

function refreshRosterViews() {
  revalidatePath("/ops-pulse/rostering");
  revalidatePath("/rostering");
  revalidatePath("/attendance");
  revalidatePath("/people-pulse");
  revalidatePath("/payroll");
}

type ApprovedWeekEntry = {
  worker_type: string;
  worker_id: string;
  roster_date: string;
  day_type: string;
  shift_id: string | null;
  notes: string | null;
};

/** Current week = dated assignment for that date, else the repeating weekday, else the same weekday last week. */
async function collectApprovedWeekEntries(
  companyId: string,
  authorization: AuthorizationContext,
  locationId: string,
  periodStart: string,
  periodEnd: string
): Promise<ApprovedWeekEntry[]> {
  const station = await authorisedStation(companyId, authorization, locationId);
  const previous = await db().from("hr_roster_plans")
    .select("id,hr_roster_entries(worker_type,worker_id,location_id,roster_date,day_type,shift_id,notes)")
    .eq("company_id", companyId)
    .eq("location_id", locationId)
    .eq("roster_kind", "recurring_weekly")
    .eq("status", "approved")
    .is("superseded_at", null)
    .order("effective_from", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (previous.error) throw new Error(previous.error.message);

  const currentPeople = await loadOpsStationManpower(companyId, [station], indiaToday(), { includeLeavers: true });
  const allowedPeople = new Map(currentPeople.people.map((person) => [`${person.workerType}:${person.id}`, person]));
  const byKey = new Map<string, ApprovedWeekEntry>();
  const put = (entry: ApprovedWeekEntry) => {
    const person = allowedPeople.get(`${entry.worker_type}:${entry.worker_id}`);
    if (!person || isAfterLastWorkingDay(entry.roster_date, person.lastWorkingDate)) return;
    byKey.set(`${entry.worker_type}:${entry.worker_id}:${entry.roster_date}`, entry);
  };

  for (const entry of previous.data?.hr_roster_entries ?? []) {
    for (const expanded of expandTemplateEntryAcrossWindow(entry, periodStart, periodEnd)) {
      put({
        worker_type: expanded.worker_type,
        worker_id: expanded.worker_id,
        roster_date: expanded.roster_date,
        day_type: expanded.day_type,
        shift_id: expanded.shift_id,
        notes: expanded.notes
      });
    }
  }

  const lookbackStart = addRosterDays(periodStart, -7);
  const datedApproved = await db().from("hr_roster_entries")
    .select("worker_type,worker_id,roster_date,day_type,shift_id,notes,hr_roster_plans!inner(status,roster_kind,location_id,superseded_at,revision_no)")
    .eq("company_id", companyId)
    .eq("hr_roster_plans.status", "approved")
    .eq("hr_roster_plans.roster_kind", "dated")
    .eq("hr_roster_plans.location_id", locationId)
    .is("hr_roster_plans.superseded_at", null)
    .gte("roster_date", lookbackStart)
    .lte("roster_date", periodEnd);
  if (datedApproved.error) throw new Error(datedApproved.error.message);
  const datedRows = [...(datedApproved.data ?? [])].sort((left, right) => {
    const leftPlan = Array.isArray(left.hr_roster_plans) ? left.hr_roster_plans[0] : left.hr_roster_plans;
    const rightPlan = Array.isArray(right.hr_roster_plans) ? right.hr_roster_plans[0] : right.hr_roster_plans;
    return Number(leftPlan?.revision_no ?? 0) - Number(rightPlan?.revision_no ?? 0);
  });
  const previousWeek = new Map<string, ApprovedWeekEntry>();
  for (const entry of datedRows) {
    const row = {
      worker_type: entry.worker_type,
      worker_id: entry.worker_id,
      roster_date: entry.roster_date,
      day_type: entry.day_type,
      shift_id: entry.shift_id,
      notes: entry.notes
    };
    if (entry.roster_date < periodStart) previousWeek.set(`${entry.worker_type}:${entry.worker_id}:${entry.roster_date}`, row);
    else put(row);
  }

  for (const person of currentPeople.people) {
    for (let offset = 0; offset < 7; offset += 1) {
      const rosterDate = addRosterDays(periodStart, offset);
      if (rosterDate > periodEnd) break;
      const key = `${person.workerType}:${person.id}:${rosterDate}`;
      if (byKey.has(key)) continue;
      const carried = previousWeek.get(`${person.workerType}:${person.id}:${addRosterDays(rosterDate, -7)}`);
      if (!carried) continue;
      put({ ...carried, roster_date: rosterDate });
    }
  }

  return [...byKey.values()];
}

async function seedOpsDatedDraftEntries(
  companyId: string,
  authorization: AuthorizationContext,
  planId: string,
  locationId: string,
  periodStart: string,
  periodEnd: string
) {
  const cleared = await db().from("hr_roster_entries").delete().eq("company_id", companyId).eq("plan_id", planId);
  if (cleared.error) throw new Error(cleared.error.message);
  const rows = (await collectApprovedWeekEntries(companyId, authorization, locationId, periodStart, periodEnd)).map((entry) => ({
    company_id: companyId,
    plan_id: planId,
    location_id: locationId,
    ...entry
  }));
  if (rows.length) {
    const inserted = await db().from("hr_roster_entries").insert(rows);
    if (inserted.error) throw new Error(`The roster draft was prepared, but its pattern could not be copied: ${inserted.error.message}`);
  }
}

async function realignOpsDatedDraft(
  companyId: string,
  authorization: AuthorizationContext,
  plan: { id: string; name?: string | null; period_start: string; period_end?: string | null; roster_kind?: string | null; location_id?: string | null },
  periodStart: string,
  periodEnd: string,
  reseeds = true
) {
  const needsRealign = plan.period_start !== periodStart
    || plan.period_end !== periodEnd
    || plan.roster_kind === "recurring_weekly";
  if (!needsRealign) {
    const entries = await db().from("hr_roster_entries")
      .select("worker_type,worker_id,roster_date,day_type,shift_id,notes")
      .eq("company_id", companyId)
      .eq("plan_id", plan.id);
    if (entries.error) throw new Error(entries.error.message);
    return {
      id: plan.id,
      period_start: periodStart,
      period_end: periodEnd,
      hr_roster_entries: entries.data ?? []
    };
  }

  // Derive a fresh name from the existing name's station-code prefix so the
  // DB column stays in sync after realignment (plan.name is set at creation
  // and never updated otherwise, leaving stale dates in the Connect inbox).
  const namePrefix = plan.name?.split(" roster · ")[0] ?? "";
  const freshName = namePrefix ? `${namePrefix} roster · ${periodStart} → ${periodEnd}` : undefined;

  const updated = await db().from("hr_roster_plans")
    .update({
      ...(freshName ? { name: freshName } : {}),
      period_start: periodStart,
      period_end: periodEnd,
      effective_from: periodStart,
      roster_kind: "dated",
      updated_by: authorization.userId,
      updated_at: new Date().toISOString()
    })
    .eq("company_id", companyId)
    .eq("id", plan.id)
    .in("status", ["draft", "returned"])
    .select("id,period_start,period_end")
    .maybeSingle();
  if (updated.error) throw new Error(updated.error.message);
  if (!updated.data) throw new Error("This roster is no longer editable.");
  if (reseeds && plan.location_id) {
    await seedOpsDatedDraftEntries(companyId, authorization, plan.id, plan.location_id, periodStart, periodEnd);
  }
  const entries = await db().from("hr_roster_entries")
    .select("worker_type,worker_id,roster_date,day_type,shift_id,notes")
    .eq("company_id", companyId)
    .eq("plan_id", plan.id);
  if (entries.error) throw new Error(entries.error.message);
  return {
    id: updated.data.id,
    period_start: periodStart,
    period_end: periodEnd,
    hr_roster_entries: entries.data ?? []
  };
}

async function archiveOpsRosterApprovalRound(companyId: string, planId: string) {
  const [planResult, stepsResult] = await Promise.all([
    db().from("hr_roster_plans").select("status,decision_note,approval_history").eq("company_id", companyId).eq("id", planId).maybeSingle(),
    db().from("hr_roster_approval_steps").select("stage_no,stage_type,status,decision_note,decided_at,decided_by,approver_user_id").eq("company_id", companyId).eq("plan_id", planId).order("stage_no")
  ]);
  if (planResult.error) throw new Error(planResult.error.message);
  if (stepsResult.error) throw new Error(stepsResult.error.message);
  const priorHistory = Array.isArray(planResult.data?.approval_history) ? planResult.data.approval_history : [];
  const steps = stepsResult.data ?? [];
  if (!steps.length && !planResult.data?.decision_note) return;
  const nextHistory = [...priorHistory, {
    round: priorHistory.length + 1,
    archivedAt: new Date().toISOString(),
    planStatus: planResult.data?.status ?? null,
    decisionNote: planResult.data?.decision_note ?? null,
    steps: steps.map((step) => ({
      stage_no: step.stage_no,
      stage_type: step.stage_type,
      status: step.status,
      decision_note: step.decision_note,
      decided_at: step.decided_at,
      approver_user_id: step.approver_user_id
    }))
  }];
  const saved = await db().from("hr_roster_plans").update({ approval_history: nextHistory }).eq("company_id", companyId).eq("id", planId);
  if (saved.error) throw new Error(saved.error.message);
}

/** First roster for a station that has never had an approved pattern. */
async function createBlankOpsDatedDraft(
  companyId: string,
  authorization: AuthorizationContext,
  station: { id: string; station_code: string },
  start: string,
  end: string
) {
  const created = await db().from("hr_roster_plans").insert({
    company_id: companyId,
    name: `${station.station_code} roster · ${start} → ${end}`,
    location_id: station.id,
    period_start: start,
    period_end: end,
    roster_kind: "dated",
    effective_from: start,
    revision_no: 1,
    created_by: authorization.userId,
    updated_by: authorization.userId,
    planning_channel: "ops"
  }).select("id").single();
  const duplicate = created.error?.code === "23505" || /duplicate key|unique constraint/i.test(created.error?.message ?? "");
  if (duplicate) {
    const existing = await db().from("hr_roster_plans")
      .select("id")
      .eq("company_id", companyId)
      .eq("location_id", station.id)
      .eq("planning_channel", "ops")
      .eq("roster_kind", "dated")
      .in("status", ["draft", "returned"])
      .eq("period_start", start)
      .eq("period_end", end)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (existing.error) throw new Error(existing.error.message);
    if (existing.data) return existing.data.id;
  }
  if (created.error || !created.data) throw new Error(created.error?.message ?? "The Ops roster draft could not be created.");
  const linked = await db().from("hr_roster_plan_locations").insert({ company_id: companyId, plan_id: created.data.id, location_id: station.id });
  if (linked.error) {
    await db().from("hr_roster_plans").delete().eq("company_id", companyId).eq("id", created.data.id);
    throw new Error(linked.error.message);
  }
  return created.data.id;
}

function mapPreparedEntries(entries: Array<{ worker_type: string; worker_id: string; roster_date: string; day_type: string; shift_id: string | null; notes: string | null }>): PreparedRosterEntry[] {
  return entries.map((entry) => ({
    workerType: entry.worker_type as "employee" | "contractor",
    workerId: entry.worker_id,
    rosterDate: entry.roster_date,
    dayType: entry.day_type as "working" | "weekly_off",
    shiftId: entry.shift_id,
    notes: entry.notes
  }));
}

export async function prepareOpsRoster(locationId: string, viewWeekStart?: string): Promise<ActionResult> {
  try {
    const authorization = await requirePagePermission("ops_rostering", "add");
    const companyId = requireCompanyId(authorization);
    await assertPlanner(authorization);
    const station = await authorisedStation(companyId, authorization, locationId);
    const currentWeek = rosterMonday(indiaToday());
    // Anchor a freshly-prepared dated draft to whatever upcoming week the caller was
    // actually viewing, not always "this week" — otherwise a user who navigated several
    // weeks ahead before their first edit gets yanked back to the current week's 7-day
    // window as soon as editing starts. Never anchor earlier than the current week
    // (edits are upcoming-only). Recalling an existing pending-approval plan below keeps
    // ITS OWN period instead — that plan already has a defined submission window, and
    // realigning it to an unrelated future week the viewer happened to be scrolled to
    // would be destructive, not helpful.
    const requestedStart = viewWeekStart && /^\d{4}-\d{2}-\d{2}$/.test(viewWeekStart) ? rosterMonday(viewWeekStart) : currentWeek;
    const start = requestedStart < currentWeek ? currentWeek : requestedStart;
    const end = addRosterDays(start, 6);

    const openResult = await db().from("hr_roster_plans")
      .select("id,status,period_start,period_end,roster_kind,location_id,planning_channel,hr_roster_entries(worker_type,worker_id,roster_date,day_type,shift_id,notes)")
      .eq("company_id", companyId)
      .eq("location_id", locationId)
      .in("roster_kind", ["dated", "recurring_weekly"])
      .in("status", ["draft", "returned", "pending_approval"])
      .order("created_at", { ascending: false })
      .limit(20);
    if (openResult.error) throw new Error(openResult.error.message);
    const open = (openResult.data ?? []).find((plan) => isOpsPlanningChannel(plan.planning_channel)) ?? null;

    if (open?.status === "pending_approval") {
      await archiveOpsRosterApprovalRound(companyId, open.id);
      const cleared = await db().from("hr_roster_approval_steps").delete().eq("company_id", companyId).eq("plan_id", open.id);
      if (cleared.error) throw new Error(cleared.error.message);
      const now = new Date().toISOString();
      const recalled = await db().from("hr_roster_plans")
        .update({
          status: "returned",
          planning_channel: "ops",
          approver_user_id: null,
          decided_at: null,
          decision_note: null,
          updated_by: authorization.userId,
          updated_at: now
        })
        .eq("company_id", companyId)
        .eq("id", open.id)
        .eq("status", "pending_approval")
        .select("id,period_start,period_end,roster_kind,location_id")
        .maybeSingle();
      if (recalled.error) throw new Error(recalled.error.message);
      if (!recalled.data) throw new Error("This roster is no longer awaiting approval.");
      // Recalling keeps the plan's OWN already-defined period and submitted entries —
      // do not reseed from the approved baseline (that wiped the planner's draft).
      const recallStart = recalled.data.period_start ?? start;
      const recallEnd = recalled.data.period_end ?? addRosterDays(recallStart, 6);
      const aligned = await realignOpsDatedDraft(companyId, authorization, recalled.data, recallStart, recallEnd, false);
      refreshRosterViews();
      return {
        ok: true,
        planId: aligned.id,
        periodStart: recallStart,
        periodEnd: recallEnd,
        rosterKind: "dated",
        entries: mapPreparedEntries(aligned.hr_roster_entries ?? []),
        message: "Pending approval recalled. Update week offs or shifts, save, then submit for approval again.",
        persisted: true
      };
    }

    if (open) {
      const needsRealign = open.period_start !== start || open.period_end !== end || open.roster_kind === "recurring_weekly";
      const aligned = await realignOpsDatedDraft(
        companyId,
        authorization,
        open,
        needsRealign ? start : (open.period_start ?? start),
        needsRealign ? end : (open.period_end ?? end),
        needsRealign
      );
      return {
        ok: true,
        planId: aligned.id,
        periodStart: aligned.period_start,
        periodEnd: aligned.period_end,
        rosterKind: "dated",
        entries: mapPreparedEntries(aligned.hr_roster_entries ?? []),
        message: "The open roster change is ready.",
        persisted: true
      };
    }

    // No Ops draft yet — show the same week People shows: dated day, else repeating weekday, else last week.
    const previous = await db().from("hr_roster_plans")
      .select("id")
      .eq("company_id", companyId)
      .eq("location_id", locationId)
      .eq("status", "approved")
      .in("roster_kind", ["dated", "recurring_weekly"])
      .limit(1)
      .maybeSingle();
    if (previous.error) throw new Error(previous.error.message);
    if (!previous.data) {
      const planId = await createBlankOpsDatedDraft(companyId, authorization, station, start, end);
      refreshRosterViews();
      return {
        ok: true,
        planId,
        periodStart: start,
        periodEnd: end,
        rosterKind: "dated",
        entries: [],
        message: "A new roster draft is ready. Add shifts or week offs, then save.",
        persisted: true
      };
    }
    const projected = (await collectApprovedWeekEntries(companyId, authorization, locationId, start, end)).map((entry) => ({
      workerType: entry.worker_type as "employee" | "contractor",
      workerId: entry.worker_id,
      rosterDate: entry.roster_date,
      dayType: entry.day_type as "working" | "weekly_off",
      shiftId: entry.shift_id,
      notes: entry.notes
    }));
    return {
      ok: true,
      planId: previous.data.id,
      periodStart: start,
      periodEnd: end,
      rosterKind: "dated",
      entries: projected,
      message: "Showing this week's approved roster, including last week's pattern where a day is still open. Save a change to start an Ops draft for approval.",
      // Nothing was written to hr_roster_plans — this is the approved baseline projected
      // in-memory. The caller's local optimistic state is already complete and correct;
      // no follow-up refresh is needed (there is nothing new for the server to say).
      persisted: false
    };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "The roster change could not be prepared." };
  }
}

/**
 * Read-only view of an upcoming week: the approved roster for it (dated day, else
 * the repeating weekday). Writes nothing and starts no draft, so a viewer can move
 * past a one-week dated roster without recalling or creating anything.
 */
export async function loadOpsRosterWeekReadOnly(locationId: string, weekStart: string): Promise<ActionResult> {
  try {
    const authorization = await requirePagePermission("ops_rostering", "access");
    const companyId = requireCompanyId(authorization);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(weekStart ?? ""))) throw new Error("Choose a valid week.");
    const today = indiaToday();
    const minWeek = rosterMonthMinWeekStart(today);
    const requested = rosterMonday(weekStart);
    // Past weeks in the current month are view-only; never open earlier than the month floor.
    const start = requested < minWeek ? minWeek : requested;
    const end = addRosterDays(start, 6);
    // collectApprovedWeekEntries checks the station is inside this user's location access.
    const entries = await collectApprovedWeekEntries(companyId, authorization, locationId, start, end);
    return { ok: true, message: "", periodStart: start, periodEnd: end, rosterKind: "dated", entries: mapPreparedEntries(entries), persisted: false };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "That week could not be loaded." };
  }
}

export async function saveOpsRosterAssignments(input: { planId: string; changes: RosterChange[]; viewWeekStart?: string }): Promise<ActionResult> {
  try {
    const authorization = await requirePagePermission("ops_rostering", "edit");
    const companyId = requireCompanyId(authorization);
    await assertPlanner(authorization);
    if (!input?.planId || !Array.isArray(input.changes) || !input.changes.length || input.changes.length > 3000) {
      return { ok: false, message: "Save between 1 and 3,000 roster changes at a time." };
    }
    let plan = await loadPlan(companyId, authorization, input.planId);
    if (plan.status === "approved") {
      plan = await materializeOpsDraftFromApproved(companyId, authorization, plan, input.viewWeekStart);
    }
    if (!["draft", "returned"].includes(plan.status) || !plan.location_id) return { ok: false, message: "This roster is no longer editable." };
    const planId = plan.id;
    const station = await authorisedStation(companyId, authorization, plan.location_id);
    const [manpower, shifts, policy] = await Promise.all([
      loadOpsStationManpower(companyId, [station], indiaToday(), { includeLeavers: true }),
      db().from("hr_shifts").select("id").eq("company_id", companyId).eq("is_active", true),
      loadOpsRosteringPolicy(companyId, plan.location_id)
    ]);
    if (shifts.error) throw new Error(shifts.error.message);
    const people = new Map(manpower.people.map((person) => [`${person.workerType}:${person.id}`, person]));
    const shiftIds = new Set((shifts.data ?? []).map((shift) => shift.id));
    const today = indiaToday();
    const cutoffAsOf = input.viewWeekStart && validDate(input.viewWeekStart) && input.viewWeekStart > today
      ? input.viewWeekStart
      : today;
    const unique = new Map<string, RosterChange>();
    for (const change of input.changes) unique.set(`${change.workerType}:${change.workerId}:${change.date}`, change);
    for (const change of unique.values()) {
      const person = people.get(`${change.workerType}:${change.workerId}`);
      const validAssignment = change.remove || (change.dayType === "weekly_off" || (change.dayType === "working" && Boolean(change.shiftId && shiftIds.has(change.shiftId))));
      if (!person || !validDate(change.date) || change.date < plan.period_start || change.date > plan.period_end || !validAssignment) {
        return { ok: false, message: "A selected person, shift or date is outside this roster." };
      }
      if (!change.remove && person.lastWorkingDate && isAfterLastWorkingDay(change.date, person.lastWorkingDate)) {
        return { ok: false, message: lastWorkingDayMessage(person.name, person.lastWorkingDate) };
      }
      if (isOpsRosterChangePastCutoff({
        rosterKind: plan.roster_kind,
        templateOrDate: change.date,
        cutoffAsOf,
        changeDeadlineHour: policy.changeDeadlineHour
      })) {
        return { ok: false, message: rosterCutoffMessage(policy.changeDeadlineHour) };
      }
    }

    const weekOffViolation = await findWeekOffCapViolation(companyId, planId, [...unique.values()]);
    if (weekOffViolation) {
      const person = manpower.people.find((item) => item.workerType === weekOffViolation.workerType && item.id === weekOffViolation.workerId);
      return { ok: false, message: `${person?.name ?? "This person"} already has a week off in the week of ${weekOffViolation.weekStart}. Only 1 week off is allowed per week.` };
    }

    const touched = await db().from("hr_roster_plans")
      .update({ updated_by: authorization.userId, updated_at: new Date().toISOString() })
      .eq("company_id", companyId)
      .eq("id", planId)
      .in("status", ["draft", "returned"])
      .select("id")
      .maybeSingle();
    if (touched.error || !touched.data) throw new Error(touched.error?.message ?? "This roster is no longer editable.");

    const upserts = [...unique.values()].filter((change) => !change.remove).map((change) => ({
      company_id: companyId,
      plan_id: planId,
      worker_type: change.workerType,
      worker_id: change.workerId,
      location_id: plan.location_id,
      roster_date: change.date,
      day_type: change.dayType,
      shift_id: change.dayType === "weekly_off" ? null : change.shiftId,
      notes: change.notes?.trim() || null
    }));
    if (upserts.length) {
      const saved = await db().from("hr_roster_entries").upsert(upserts, { onConflict: "company_id,plan_id,worker_type,worker_id,roster_date" });
      if (saved.error) throw new Error(saved.error.message);
    }
    for (const change of [...unique.values()].filter((item) => item.remove)) {
      const removed = await db().from("hr_roster_entries").delete()
        .eq("company_id", companyId)
        .eq("plan_id", planId)
        .eq("worker_type", change.workerType)
        .eq("worker_id", change.workerId)
        .eq("roster_date", change.date);
      if (removed.error) throw new Error(removed.error.message);
    }
    refreshRosterViews();
    return {
      ok: true,
      planId,
      periodStart: plan.period_start,
      periodEnd: plan.period_end,
      rosterKind: plan.roster_kind ?? "dated",
      message: `${unique.size} roster ${unique.size === 1 ? "change" : "changes"} saved.`
    };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "Roster changes could not be saved." };
  }
}

async function materializeOpsDraftFromApproved(
  companyId: string,
  authorization: AuthorizationContext,
  approved: Awaited<ReturnType<typeof loadPlan>>,
  viewWeekStart?: string
) {
  if (!approved.location_id) throw new Error("This roster has no station.");
  const currentWeek = rosterMonday(indiaToday());
  // Anchor the new dated draft to whatever upcoming week the caller was actually
  // editing when Save was pressed directly from the approved/recurring view — not
  // always "this week" — otherwise a change made on a future week gets rejected as
  // "outside this roster" because the freshly materialized draft only covers the
  // current week's 7 days. Never anchor earlier than the current week.
  const requestedStart = viewWeekStart && /^\d{4}-\d{2}-\d{2}$/.test(viewWeekStart) ? rosterMonday(viewWeekStart) : currentWeek;
  const anchorStart = requestedStart < currentWeek ? currentWeek : requestedStart;
  const existingOpsResult = await db().from("hr_roster_plans")
    .select("id,name,period_start,period_end,status,location_id,created_by,submitted_by,roster_kind,effective_from,revision_no,supersedes_plan_id,planning_channel,hr_roster_plan_locations(location_id)")
    .eq("company_id", companyId)
    .eq("location_id", approved.location_id)
    .in("roster_kind", ["dated", "recurring_weekly"])
    .in("status", ["draft", "returned"])
    .order("updated_at", { ascending: false })
    .limit(20);
  if (existingOpsResult.error) throw new Error(existingOpsResult.error.message);
  const existingOps = (existingOpsResult.data ?? []).find((plan) => isOpsPlanningChannel(plan.planning_channel)) ?? null;
  if (existingOps) {
    const end = addRosterDays(anchorStart, 6);
    const needsRealign = existingOps.roster_kind !== "dated"
      || existingOps.period_start !== anchorStart
      || existingOps.period_end !== end;
    if (needsRealign) {
      await realignOpsDatedDraft(companyId, authorization, existingOps, anchorStart, end, true);
    } else if (existingOps.planning_channel == null) {
      await db().from("hr_roster_plans").update({ planning_channel: "ops", updated_by: authorization.userId, updated_at: new Date().toISOString() }).eq("company_id", companyId).eq("id", existingOps.id);
    }
    return loadPlan(companyId, authorization, existingOps.id);
  }

  const station = await authorisedStation(companyId, authorization, approved.location_id);
  const start = anchorStart;
  const end = addRosterDays(start, 6);
  const revision = Number(approved.revision_no ?? 0) + 1;
  const created = await db().from("hr_roster_plans").insert({
    company_id: companyId,
    name: `${station.station_code} roster · ${start} → ${end}`,
    location_id: approved.location_id,
    period_start: start,
    period_end: end,
    roster_kind: "dated",
    effective_from: start,
    supersedes_plan_id: approved.id,
    revision_no: revision,
    created_by: authorization.userId,
    updated_by: authorization.userId,
    planning_channel: "ops"
  }).select("id,name,period_start,period_end,status,location_id,created_by,submitted_by,roster_kind,effective_from,revision_no,supersedes_plan_id").single();
  if (created.error || !created.data) throw new Error(created.error?.message ?? "The Ops roster draft could not be created.");

  const linked = await db().from("hr_roster_plan_locations").insert({ company_id: companyId, plan_id: created.data.id, location_id: approved.location_id });
  if (linked.error) {
    await db().from("hr_roster_plans").delete().eq("company_id", companyId).eq("id", created.data.id);
    throw new Error(linked.error.message);
  }

  await seedOpsDatedDraftEntries(companyId, authorization, created.data.id, approved.location_id, start, end);
  return { ...created.data, hr_roster_plan_locations: [{ location_id: approved.location_id }] };
}

function lastFullWeekStart(periodStart: string, periodEnd: string) {
  const containing = rosterMonday(periodStart);
  let cursor = containing < periodStart ? addRosterDays(containing, 7) : containing;
  let chosen: string | null = null;
  while (addRosterDays(cursor, 6) <= periodEnd) {
    chosen = cursor;
    cursor = addRosterDays(cursor, 7);
  }
  return chosen;
}

/** An approved week becomes the pattern that repeats on later weeks. */
async function syncRecurringBaselineFromDatedPlan(
  companyId: string,
  authorization: AuthorizationContext,
  plan: { id: string; location_id: string | null; period_start: string; period_end: string; roster_kind?: string | null }
) {
  if (plan.roster_kind !== "dated" || !plan.location_id) return;
  const weekStart = lastFullWeekStart(plan.period_start, plan.period_end);
  if (!weekStart) return;
  const weekEnd = addRosterDays(weekStart, 6);
  const source = await db().from("hr_roster_entries")
    .select("worker_type,worker_id,roster_date,day_type,shift_id,notes")
    .eq("company_id", companyId)
    .eq("plan_id", plan.id)
    .gte("roster_date", weekStart)
    .lte("roster_date", weekEnd);
  if (source.error) throw new Error(source.error.message);
  const byWorker = new Map<string, typeof source.data>();
  for (const entry of source.data ?? []) {
    const key = `${entry.worker_type}:${entry.worker_id}`;
    byWorker.set(key, [...(byWorker.get(key) ?? []), entry]);
  }
  const complete = [...byWorker.values()].filter((rows) => new Set(rows.map((row) => row.roster_date)).size === 7);
  if (!complete.length) return;

  // Idempotence is per approved source, not per station/week. A same-week
  // approval must replace the repeating pattern for its included people.
  const existing = await db().from("hr_roster_plans")
    .select("id")
    .eq("company_id", companyId)
    .eq("location_id", plan.location_id)
    .eq("roster_kind", "recurring_weekly")
    .eq("status", "approved")
    .eq("supersedes_plan_id", plan.id)
    .limit(1);
  if (existing.error) throw new Error(existing.error.message);
  if (existing.data?.length) return;
  const revisions = await db().from("hr_roster_plans")
    .select("revision_no").eq("company_id", companyId).eq("location_id", plan.location_id)
    .eq("roster_kind", "recurring_weekly").eq("effective_from", weekStart)
    .order("revision_no", { ascending: false }).limit(1);
  if (revisions.error) throw new Error(revisions.error.message);

  const station = await authorisedStation(companyId, authorization, plan.location_id);
  const created = await db().from("hr_roster_plans").insert({
    company_id: companyId,
    name: `${station.station_code} repeating roster · ${weekStart}`,
    location_id: plan.location_id,
    period_start: weekStart,
    period_end: weekEnd,
    roster_kind: "recurring_weekly",
    effective_from: weekStart,
    revision_no: Number(revisions.data?.[0]?.revision_no ?? 0) + 1,
    supersedes_plan_id: plan.id,
    // Publish only after all source entries have been copied successfully.
    status: "draft",
    created_by: authorization.userId,
    updated_by: authorization.userId,
    planning_channel: "ops",
    decided_at: new Date().toISOString(),
    decision_note: "Repeating pattern taken from the latest approved week."
  }).select("id").single();
  if (created.error || !created.data) throw new Error(created.error?.message ?? "The repeating roster could not be saved.");
  const linked = await db().from("hr_roster_plan_locations").insert({ company_id: companyId, plan_id: created.data.id, location_id: plan.location_id });
  if (linked.error) {
    await db().from("hr_roster_plans").delete().eq("company_id", companyId).eq("id", created.data.id);
    throw new Error(linked.error.message);
  }
  const copied = await db().from("hr_roster_entries").insert(complete.flat().map((entry) => ({
    company_id: companyId,
    plan_id: created.data.id,
    worker_type: entry.worker_type,
    worker_id: entry.worker_id,
    location_id: plan.location_id,
    roster_date: entry.roster_date,
    day_type: entry.day_type,
    shift_id: entry.shift_id,
    notes: entry.notes
  })));
  if (copied.error) throw new Error(copied.error.message);
  const published = await db().from("hr_roster_plans").update({ status: "approved" })
    .eq("company_id", companyId).eq("id", created.data.id).eq("status", "draft").select("id").single();
  if (published.error || !published.data) throw new Error(published.error?.message ?? "The repeating roster could not be published.");
  await retireFullyReplacedRosterPlans(db(), companyId, created.data.id);
}

async function publishPlan(companyId: string, authorization: AuthorizationContext, plan: Awaited<ReturnType<typeof loadPlan>>, note: string, preserveSubmission = false) {
  const now = new Date().toISOString();
  const approvalUpdate: Record<string, unknown> = {
      status: "approved",
      approver_user_id: null,
      updated_by: authorization.userId,
      updated_at: now,
      decided_at: now,
      decision_note: note
  };
  if (!preserveSubmission) {
    approvalUpdate.submitted_at = now;
    approvalUpdate.submitted_by = authorization.userId;
  }
  const approved = await db().from("hr_roster_plans")
    .update(approvalUpdate)
    .eq("company_id", companyId)
    .eq("id", plan.id)
    .in("status", ["draft", "returned", "pending_approval"])
    .select("id")
    .maybeSingle();
  if (approved.error || !approved.data) throw new Error(approved.error?.message ?? "This roster is no longer available.");
  if (plan.roster_kind === "recurring_weekly" && plan.location_id && plan.effective_from) {
    await retireFullyReplacedRosterPlans(db(), companyId, plan.id);
    // Blanket-supersede any older recurring plans that retireFullyReplacedRosterPlans
    // left alive because they were not fully replaced (e.g. a person missing their
    // weekly-off entry). A newer effective_from means this plan governs going forward
    // for everyone, matching the behaviour of the Connect manager approval path.
    const ended = await db().from("hr_roster_plans")
      .update({ superseded_at: plan.effective_from })
      .eq("company_id", companyId)
      .eq("location_id", plan.location_id)
      .eq("roster_kind", "recurring_weekly")
      .eq("status", "approved")
      .is("superseded_at", null)
      .neq("id", plan.id)
      .lt("effective_from", plan.effective_from);
    if (ended.error) throw new Error(ended.error.message);
  }
  if (plan.roster_kind === "dated" && plan.location_id && plan.period_start && plan.period_end) {
    await syncRecurringBaselineFromDatedPlan(companyId, authorization, {
      id: plan.id,
      location_id: plan.location_id,
      period_start: plan.period_start,
      period_end: plan.period_end,
      roster_kind: plan.roster_kind
    });
  }
}

export async function cancelOpsRosterDraft(planId: string): Promise<ActionResult> {
  try {
    const authorization = await requirePagePermission("ops_rostering", "edit");
    const companyId = requireCompanyId(authorization);
    await assertPlanner(authorization);
    const plan = await loadPlan(companyId, authorization, planId);
    if (!["draft", "returned"].includes(plan.status)) {
      return { ok: false, message: "Only an open draft can be cancelled. The approved roster is unchanged." };
    }
    const channel = await db().from("hr_roster_plans").select("planning_channel").eq("company_id", companyId).eq("id", planId).maybeSingle();
    if (channel.error) throw new Error(channel.error.message);
    if (!isOpsPlanningChannel(channel.data?.planning_channel)) {
      return { ok: false, message: "This roster was not drafted in Ops, so it cannot be cancelled here." };
    }
    if (channel.data?.planning_channel == null) {
      await db().from("hr_roster_plans").update({ planning_channel: "ops" }).eq("company_id", companyId).eq("id", planId);
    }
    const removed = await db().from("hr_roster_plans")
      .delete()
      .eq("company_id", companyId)
      .eq("id", planId)
      .in("status", ["draft", "returned"])
      .select("id,planning_channel")
      .maybeSingle();
    if (removed.error) throw new Error(removed.error.message);
    if (!removed.data || !isOpsPlanningChannel(removed.data.planning_channel)) {
      return { ok: false, message: "This draft is no longer available to cancel." };
    }
    refreshRosterViews();
    return { ok: true, message: "Draft cancelled. The approved roster is unchanged." };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "The draft could not be cancelled." };
  }
}

export async function submitOpsRoster(planId: string): Promise<ActionResult> {
  try {
    const authorization = await requirePagePermission("ops_rostering", "edit");
    const companyId = requireCompanyId(authorization);
    await assertPlanner(authorization);
    const plan = await loadPlan(companyId, authorization, planId);
    if (!["draft", "returned"].includes(plan.status) || !["dated", "recurring_weekly"].includes(plan.roster_kind ?? "") || !plan.location_id || !plan.effective_from) {
      return { ok: false, message: "This roster is not available for submission." };
    }
    const channel = await db().from("hr_roster_plans").select("planning_channel").eq("company_id", companyId).eq("id", planId).maybeSingle();
    if (channel.error) throw new Error(channel.error.message);
    if (channel.data?.planning_channel === "people") {
      return { ok: false, message: "This draft belongs to People rostering. Submit it from People instead." };
    }
    const station = await authorisedStation(companyId, authorization, plan.location_id);
    const people = await loadOpsStationManpower(companyId, [station], indiaToday(), { includeLeavers: true });
    const count = await db().from("hr_roster_entries").select("id", { count: "exact", head: true }).eq("company_id", companyId).eq("plan_id", planId);
    if (count.error) throw new Error(count.error.message);
    if (!people.people.length || !count.count) return { ok: false, message: "Add at least one roster assignment before applying this roster." };
    const policy = await loadOpsRosteringPolicy(companyId, plan.location_id);
    const today = indiaToday();
    if (plan.roster_kind === "recurring_weekly") {
      const submissionWindowError = rosterSubmissionWindowError({
        isReplacement: Boolean(plan.supersedes_plan_id),
        effectiveFrom: plan.effective_from,
        today,
        leadDays: policy.submissionLeadDays
      });
      if (submissionWindowError) return { ok: false, message: submissionWindowError };
    } else if (plan.period_end < today) {
      return { ok: false, message: "This dated roster only covers past days and cannot be submitted." };
    }
    const route = await resolveOpsRosterApprovalRoute(authorization, policy, plan.location_id);
    if (route.direct) {
      await publishPlan(companyId, authorization, plan, "Applied under Rostering Policy");
      refreshRosterViews();
      return { ok: true, message: plan.roster_kind === "dated" ? "Dated roster applied." : "Weekly roster applied." };
    }
    if (route.error || !route.steps.length) return { ok: false, message: route.error ?? "No roster approval route is configured." };
    const cleared = await db().from("hr_roster_approval_steps").delete().eq("company_id", companyId).eq("plan_id", planId);
    if (cleared.error) throw new Error(cleared.error.message);
    const staged = await db().from("hr_roster_approval_steps").insert(route.steps.map((step, index) => ({
      company_id: companyId,
      plan_id: planId,
      stage_no: step.stageNo,
      stage_type: step.stageType,
      approver_user_id: step.approverUserId,
      route_id: step.routeId ?? null,
      resolved_via: step.resolvedVia ?? null,
      original_approver_person_id: step.originalApproverPersonId ?? null,
      fallback_reason: step.fallbackReason ?? null,
      status: index === 0 ? "pending" : "waiting"
    })));
    if (staged.error) throw new Error(staged.error.message);
    const now = new Date().toISOString();
    const submitted = await db().from("hr_roster_plans").update({
      status: "pending_approval",
      approver_user_id: route.steps[0].approverUserId,
      submitted_at: now,
      submitted_by: authorization.userId,
      updated_by: authorization.userId,
      updated_at: now,
      decision_note: null
    }).eq("company_id", companyId).eq("id", planId).in("status", ["draft", "returned"]).select("id").maybeSingle();
    if (submitted.error || !submitted.data) throw new Error(submitted.error?.message ?? "This roster is no longer editable.");
    refreshRosterViews();
    return { ok: true, message: `Roster sent for approval. ${route.summary}` };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "The roster could not be submitted." };
  }
}

export async function importOpsRosterWorkbook(formData: FormData): Promise<ActionResult> {
  try {
    const authorization = await requirePagePermission("ops_rostering", "edit");
    const companyId = requireCompanyId(authorization);
    await assertPlanner(authorization);
    const planId = String(formData.get("plan_id") ?? "").trim();
    const file = formData.get("workbook");
    if (!planId) return { ok: false, message: "Open an editable roster before uploading." };
    if (!(file instanceof File) || !file.size || file.size > 15_000_000) {
      return { ok: false, message: "Choose a CSV or Excel file smaller than 15 MB." };
    }

    let window;
    try {
      window = resolveRosterBulkUploadWindow({
        mode: String(formData.get("roster_period") ?? "week"),
        rosterMonth: String(formData.get("roster_month") ?? ""),
        weekStart: String(formData.get("week_start") ?? ""),
        today: indiaToday()
      });
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : "Choose a valid roster period." };
    }

    let plan = await loadPlan(companyId, authorization, planId);
    if (plan.status === "approved") {
      plan = await materializeOpsDraftFromApproved(companyId, authorization, plan);
    }
    if (!["draft", "returned"].includes(plan.status) || !plan.location_id || !["dated", "recurring_weekly"].includes(plan.roster_kind ?? "")) {
      return { ok: false, message: "This roster is no longer editable. Recall or prepare a draft first." };
    }
    if (plan.period_start !== window.periodStart || plan.period_end !== window.periodEnd || plan.roster_kind === "recurring_weekly") {
      await realignOpsDatedDraft(companyId, authorization, plan, window.periodStart, window.periodEnd, false);
      plan = await loadPlan(companyId, authorization, plan.id);
    }

    const station = await authorisedStation(companyId, authorization, plan.location_id);
    const [manpower, shifts, policy] = await Promise.all([
      loadOpsStationManpower(companyId, [station], indiaToday(), { includeLeavers: true }),
      db().from("hr_shifts").select("id,code").eq("company_id", companyId).eq("is_active", true),
      loadOpsRosteringPolicy(companyId, plan.location_id)
    ]);
    if (shifts.error) throw new Error(shifts.error.message);

    const byCode = new Map(manpower.people.map((person) => [String(person.code).trim().toUpperCase(), person]));
    const shiftByCode = new Map((shifts.data ?? []).map((shift) => [String(shift.code).trim().toUpperCase(), shift.id]));
    const today = indiaToday();
    const cutoffAsOf = window.periodStart > today ? window.periodStart : today;
    const workbook = XLSX.read(Buffer.from(await file.arrayBuffer()), { type: "buffer", cellDates: false });
    const firstSheet = workbook.SheetNames[0];
    if (!firstSheet) return { ok: false, message: "The workbook has no readable sheet." };
    const sourceRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(workbook.Sheets[firstSheet], { defval: "", raw: true });
    if (!sourceRows.length) return { ok: false, message: "The workbook has no roster rows." };

    const readColumn = (source: Record<string, unknown>, aliases: string[]) => {
      const match = Object.entries(source).find(([key]) => aliases.includes(key.trim().toUpperCase().replace(/[\s-]+/g, "_")));
      return match?.[1] ?? "";
    };
    const normalizeDate = (value: unknown) => {
      if (typeof value === "number") {
        const parsed = XLSX.SSF.parse_date_code(value);
        return parsed ? `${parsed.y}-${String(parsed.m).padStart(2, "0")}-${String(parsed.d).padStart(2, "0")}` : "";
      }
      const text = String(value ?? "").trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
      const match = text.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/);
      return match ? `${match[3]}-${match[2].padStart(2, "0")}-${match[1].padStart(2, "0")}` : "";
    };

    const sample = sourceRows[0] ?? {};
    const hasWideDays = recurringRosterDays.some((day) => Object.keys(sample).some((key) => key.trim().toUpperCase().replace(/[\s-]+/g, "_") === day));
    const upserts: Array<{
      company_id: string;
      plan_id: string;
      worker_type: string;
      worker_id: string;
      location_id: string;
      roster_date: string;
      day_type: "working" | "weekly_off";
      shift_id: string | null;
      notes: string | null;
    }> = [];
    const removals: Array<{ workerType: string; workerId: string; date: string }> = [];
    const errors: string[] = [];
    let skippedCutoff = 0;
    let skippedAfterLastDay = 0;

    const pastCutoff = (date: string) => isOpsRosterChangePastCutoff({
      rosterKind: "dated",
      templateOrDate: date,
      cutoffAsOf,
      changeDeadlineHour: policy.changeDeadlineHour
    });

    if (hasWideDays) {
      for (const [index, source] of sourceRows.entries()) {
        const code = String(readColumn(source, ["DROPX_ID", "PEOPLE_ID", "EMPLOYEE_ID", "CONTRACTOR_ID"])).trim().toUpperCase();
        const locationCode = String(readColumn(source, ["LOCATION_CODE", "LOCATION", "STATION_CODE"])).trim().toUpperCase();
        const person = byCode.get(code);
        const rowErrors: string[] = [];
        if (locationCode && locationCode !== String(station.station_code).trim().toUpperCase()) rowErrors.push("station code must match this Ops station");
        if (!code) rowErrors.push("People ID is missing");
        else if (!person) rowErrors.push("People ID is not active at this station");

        for (const day of recurringRosterDays) {
          const cell = normalizeRosterCell(readColumn(source, [day, `${day}_SHIFT`, day.slice(0, 3)]));
          for (const date of expandRosterPatternDates(window.writeStart, window.writeEnd, day)) {
            if (pastCutoff(date)) {
              skippedCutoff += 1;
              continue;
            }
            if (cell.kind === "clear") {
              if (person) removals.push({ workerType: person.workerType, workerId: person.id, date });
              continue;
            }
            const shiftId = cell.kind === "working" ? resolveActiveRosterShift(shiftByCode, cell.shiftCode) : null;
            if (cell.kind === "working" && !shiftId) rowErrors.push(`${day.toLowerCase()} shift code is inactive or invalid`);
            else if (person && isAfterLastWorkingDay(date, person.lastWorkingDate)) skippedAfterLastDay += 1;
            else if (person) {
              upserts.push({
                company_id: companyId,
                plan_id: plan.id,
                worker_type: person.workerType,
                worker_id: person.id,
                location_id: plan.location_id!,
                roster_date: date,
                day_type: cell.kind,
                shift_id: shiftId,
                notes: null
              });
            }
          }
        }
        if (rowErrors.length && errors.length < 12) errors.push(`Row ${index + 2}: ${[...new Set(rowErrors)].join(", ")}`);
      }
    } else {
      for (const [index, source] of sourceRows.entries()) {
        const codeRaw = String(readColumn(source, ["DROPX_ID", "PEOPLE_ID", "EMPLOYEE_ID", "CONTRACTOR_ID"])).trim();
        const date = normalizeDate(readColumn(source, ["DATE", "ROSTER_DATE"]));
        const shiftRaw = String(readColumn(source, ["SHIFT_CODE", "SHIFT"])).trim();
        const locationCode = String(readColumn(source, ["LOCATION_CODE", "LOCATION", "STATION_CODE"])).trim().toUpperCase();
        const rawDay = String(readColumn(source, ["DAY_TYPE", "TYPE"])).trim().toLowerCase().replace(/[\s-]+/g, "_") || "working";
        const day = ["weekly_off", "week_off", "off", "wo"].includes(rawDay) ? "weekly_off" : rawDay === "working" || rawDay === "work" ? "working" : rawDay;
        const notes = String(readColumn(source, ["NOTES", "REMARKS"])).trim();
        const person = byCode.get(codeRaw.toUpperCase());
        const shift = day === "weekly_off" ? null : resolveActiveRosterShift(shiftByCode, shiftRaw);
        if (date && date >= window.writeStart && date <= window.writeEnd && pastCutoff(date)) {
          skippedCutoff += 1;
          continue;
        }
        const problem = !codeRaw ? "People ID is missing"
          : !person ? "People ID is not active at this station"
          : locationCode && locationCode !== String(station.station_code).trim().toUpperCase() ? "station code must match this Ops station"
          : !date || date < window.writeStart || date > window.writeEnd ? `date is outside the selected ${window.mode === "week" ? "week" : "month"}`
          : !["working", "weekly_off"].includes(day) ? "day type must be working or weekly_off"
          : day === "working" && !shift ? "shift code is missing or inactive"
          : null;
        if (problem) {
          if (errors.length < 8) errors.push(`Row ${index + 2}: ${problem}`);
          continue;
        }
        if (isAfterLastWorkingDay(date, person!.lastWorkingDate)) {
          skippedAfterLastDay += 1;
          continue;
        }
        upserts.push({
          company_id: companyId,
          plan_id: plan.id,
          worker_type: person!.workerType,
          worker_id: person!.id,
          location_id: plan.location_id!,
          roster_date: date,
          day_type: day as "working" | "weekly_off",
          shift_id: shift ?? null,
          notes: notes || null
        });
      }
    }

    if (errors.length) {
      return {
        ok: false,
        message: `Nothing imported. Fix ${errors.join("; ")}${sourceRows.length > errors.length ? ". Other rows may also need attention." : "."}`
      };
    }
    if (!upserts.length && !removals.length) {
      return {
        ok: false,
        message: skippedCutoff
          ? `Nothing imported. ${skippedCutoff} cell${skippedCutoff === 1 ? "" : "s"} fell on past or locked dates and were skipped.`
          : skippedAfterLastDay ? "Nothing imported. Every cell fell after the person's last working day."
          : "The workbook did not contain any roster cells to import for the selected period."
      };
    }
    if (upserts.length + removals.length > 25_000) return { ok: false, message: "The workbook exceeds 25,000 roster cells." };

    const weekOffViolation = await findWeekOffCapViolation(companyId, plan.id, [
      ...upserts.map((row) => ({ workerType: row.worker_type as "employee" | "contractor", workerId: row.worker_id, date: row.roster_date, dayType: row.day_type })),
      ...removals.map((row) => ({ workerType: row.workerType as "employee" | "contractor", workerId: row.workerId, date: row.date, remove: true }))
    ]);
    if (weekOffViolation) {
      return { ok: false, message: `Nothing imported. A person already has (or the file assigns) more than 1 week off in the week of ${weekOffViolation.weekStart}. Only 1 week off is allowed per week.` };
    }

    const touched = await db().from("hr_roster_plans")
      .update({ updated_by: authorization.userId, updated_at: new Date().toISOString() })
      .eq("company_id", companyId)
      .eq("id", plan.id)
      .in("status", ["draft", "returned"])
      .select("id")
      .maybeSingle();
    if (touched.error || !touched.data) throw new Error(touched.error?.message ?? "This roster is no longer editable.");

    if (upserts.length) {
      const saved = await db().from("hr_roster_entries").upsert(upserts, { onConflict: "company_id,plan_id,worker_type,worker_id,roster_date" });
      if (saved.error) throw new Error(saved.error.message);
    }
    for (const removal of removals) {
      const removed = await db().from("hr_roster_entries").delete()
        .eq("company_id", companyId)
        .eq("plan_id", plan.id)
        .eq("worker_type", removal.workerType)
        .eq("worker_id", removal.workerId)
        .eq("roster_date", removal.date);
      if (removed.error) throw new Error(removed.error.message);
    }

    const trimmedEarly = await db().from("hr_roster_entries").delete().eq("company_id", companyId).eq("plan_id", plan.id).lt("roster_date", window.writeStart);
    if (trimmedEarly.error) throw new Error(trimmedEarly.error.message);
    const trimmedLate = await db().from("hr_roster_entries").delete().eq("company_id", companyId).eq("plan_id", plan.id).gt("roster_date", window.writeEnd);
    if (trimmedLate.error) throw new Error(trimmedLate.error.message);

    const refreshed = await db().from("hr_roster_entries")
      .select("worker_type,worker_id,roster_date,day_type,shift_id,notes")
      .eq("company_id", companyId)
      .eq("plan_id", plan.id);
    if (refreshed.error) throw new Error(refreshed.error.message);

    refreshRosterViews();
    const cellCount = upserts.length + removals.length;
    const skipNote = (skippedCutoff ? ` · ${skippedCutoff} past/locked day${skippedCutoff === 1 ? "" : "s"} skipped` : "")
      + (skippedAfterLastDay ? ` · ${skippedAfterLastDay} day${skippedAfterLastDay === 1 ? "" : "s"} after a last working day skipped` : "");
    return {
      ok: true,
      planId: plan.id,
      periodStart: window.periodStart,
      periodEnd: window.periodEnd,
      rosterKind: "dated",
      entries: mapPreparedEntries(refreshed.data ?? []),
      message: `${cellCount} roster ${cellCount === 1 ? "cell" : "cells"} imported for ${window.label}${skipNote}. Review, then submit for approval.`
    };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "The workbook could not be imported." };
  }
}

export async function decideOpsRoster(input: { planId: string; stepId: string; decision: "approved" | "returned" | "rejected"; note: string }): Promise<ActionResult> {
  try {
    const authorization = await requirePagePermission("ops_rostering", "edit");
    const companyId = requireCompanyId(authorization);
    if (!input.planId || !input.stepId || !["approved", "returned", "rejected"].includes(input.decision)) return { ok: false, message: "Select a valid roster decision." };
    if (input.decision !== "approved" && input.note.trim().length < 3) return { ok: false, message: "Add a short reason before returning or rejecting the roster." };
    const stepResult = await db().from("hr_roster_approval_steps")
      .select("id,stage_no,stage_type,approver_user_id,status")
      .eq("company_id", companyId)
      .eq("plan_id", input.planId)
      .eq("id", input.stepId)
      .maybeSingle();
    if (stepResult.error) throw new Error(stepResult.error.message);
    const step = stepResult.data;
    if (!step || step.status !== "pending") return { ok: false, message: "This approval is no longer pending." };
    const plan = await loadPlan(companyId, authorization, input.planId);
    if (plan.status !== "pending_approval") return { ok: false, message: "This roster is no longer awaiting approval." };
    // The HR stage is an open slot with no named approver. Only the HR Head may act on it.
    // Unlike a named manager-chain step, that open slot has no structural guarantee the acting
    // user isn't also the person who submitted this roster for approval — someone who
    // both plans a station's roster and is HR Head could otherwise approve their
    // own submission at this stage. The manager-chain stage doesn't need this check: its
    // candidates are already built with the submitter stripped out (see
    // locationRosterApprovalChain), so any approver_user_id assigned there is guaranteed
    // to be someone other than the submitter.
    const isOpenHrSlot = step.stage_type === "hr" && !step.approver_user_id;
    const authorised = step.approver_user_id === authorization.userId
      || (isOpenHrSlot && canApproveOpsRosterHr(authorization) && plan.submitted_by !== authorization.userId)
      || (!isOpenHrSlot && isCompanyOwner(authorization));
    if (!authorised) {
      return {
        ok: false,
        message: isOpenHrSlot && plan.submitted_by === authorization.userId
          ? "You submitted this roster — another HR approver must decide it."
          : "This approval belongs to another approver."
      };
    }
    const now = new Date().toISOString();
    const decided = await db().from("hr_roster_approval_steps").update({
      status: input.decision,
      decision_note: input.note.trim() || null,
      decided_by: authorization.userId,
      decided_at: now,
      updated_at: now
    }).eq("company_id", companyId).eq("id", step.id).eq("status", "pending");
    if (decided.error) throw new Error(decided.error.message);
    if (input.decision !== "approved") {
      const skipped = await db().from("hr_roster_approval_steps").update({ status: "skipped", updated_at: now }).eq("company_id", companyId).eq("plan_id", input.planId).eq("status", "waiting");
      if (skipped.error) throw new Error(skipped.error.message);
      const finished = await db().from("hr_roster_plans").update({ status: input.decision, decision_note: input.note.trim(), decided_at: now, approver_user_id: null, updated_by: authorization.userId, updated_at: now }).eq("company_id", companyId).eq("id", input.planId).eq("status", "pending_approval");
      if (finished.error) throw new Error(finished.error.message);
    } else {
      const waiting = await db().from("hr_roster_approval_steps")
        .select("id,stage_type,approver_user_id")
        .eq("company_id", companyId)
        .eq("plan_id", input.planId)
        .eq("status", "waiting")
        .order("stage_no");
      if (waiting.error) throw new Error(waiting.error.message);

      // Build the set of users who have already approved this plan (in this round).
      const alreadyApprovedSteps = await db().from("hr_roster_approval_steps")
        .select("approver_user_id")
        .eq("company_id", companyId)
        .eq("plan_id", input.planId)
        .eq("status", "approved")
        .not("approver_user_id", "is", null);
      if (alreadyApprovedSteps.error) throw new Error(alreadyApprovedSteps.error.message);
      const alreadyApprovedUserIds = new Set(
        (alreadyApprovedSteps.data ?? []).map((s) => s.approver_user_id).filter((id): id is string => Boolean(id))
      );
      // Also include the current actor (they just approved step.id above).
      if (authorization.userId) alreadyApprovedUserIds.add(authorization.userId);

      let activated: { id: string; approver_user_id: string | null } | null = null;
      for (const nextStep of waiting.data ?? []) {
        const isHr = nextStep.stage_type === "hr" || !nextStep.approver_user_id;
        if (!isHr) {
          // Skip this step if its named approver has already approved an earlier stage.
          if (nextStep.approver_user_id && alreadyApprovedUserIds.has(nextStep.approver_user_id)) {
            const skippedDuplicate = await db().from("hr_roster_approval_steps").update({
              status: "skipped",
              decision_note: "Approver already approved an earlier stage — skipped to avoid duplicate approval",
              decided_at: now,
              updated_at: now
            }).eq("company_id", companyId).eq("id", nextStep.id).eq("status", "waiting");
            if (skippedDuplicate.error) throw new Error(skippedDuplicate.error.message);
            continue;
          }
          const profile = await db().from("profiles").select("id,is_active").eq("id", nextStep.approver_user_id).maybeSingle();
          if (profile.error) throw new Error(profile.error.message);
          if (!profile.data?.is_active) {
            const skippedMissing = await db().from("hr_roster_approval_steps").update({
              status: "skipped",
              decision_note: "Approver missing or inactive — auto-advanced to next manager",
              decided_at: now,
              updated_at: now
            }).eq("company_id", companyId).eq("id", nextStep.id).eq("status", "waiting");
            if (skippedMissing.error) throw new Error(skippedMissing.error.message);
            continue;
          }
        }
        const madePending = await db().from("hr_roster_approval_steps").update({ status: "pending", updated_at: now }).eq("company_id", companyId).eq("id", nextStep.id);
        if (madePending.error) throw new Error(madePending.error.message);
        activated = { id: nextStep.id, approver_user_id: nextStep.approver_user_id ?? null };
        break;
      }
      if (activated) {
        const routed = await db().from("hr_roster_plans").update({ approver_user_id: activated.approver_user_id, updated_by: authorization.userId, updated_at: now }).eq("company_id", companyId).eq("id", input.planId);
        if (routed.error) throw new Error(routed.error.message);
      } else {
        await publishPlan(companyId, authorization, plan, input.note.trim() || "All approvals complete", true);
      }
    }
    refreshRosterViews();
    return { ok: true, message: `Weekly roster ${input.decision}.` };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "The roster decision could not be saved." };
  }
}

export async function canEditOpsRoster(authorization: AuthorizationContext) {
  return hasPermission(authorization, "ops_rostering", "edit") && (await loadOpsRosterCapabilities(authorization)).canPlan;
}

export type OpsRosterApprovalPreviewCell = {
  date: string;
  dayType: "working" | "weekly_off" | "blank";
  shiftCode: string | null;
  shiftLabel: string | null;
  shiftColor: string | null;
};

export type OpsRosterApprovalPreviewPerson = {
  workerType: "employee" | "contractor";
  workerId: string;
  name: string;
  code: string;
  designation: string;
  days: OpsRosterApprovalPreviewCell[];
};

export type OpsRosterApprovalPreview = {
  planId: string;
  stationCode: string;
  periodStart: string;
  periodEnd: string;
  revisionNo: number;
  dates: string[];
  people: OpsRosterApprovalPreviewPerson[];
};

export async function loadOpsRosterApprovalPreview(planId: string): Promise<{ ok: true; preview: OpsRosterApprovalPreview } | { ok: false; message: string }> {
  try {
    const authorization = await requirePagePermission("ops_rostering", "access");
    const companyId = requireCompanyId(authorization);
    if (!planId) throw new Error("Choose a roster to view.");
    const plan = await db().from("hr_roster_plans")
      .select("id,location_id,period_start,period_end,revision_no,status,roster_kind,hr_roster_entries(worker_type,worker_id,roster_date,day_type,shift_id)")
      .eq("company_id", companyId)
      .eq("id", planId)
      .maybeSingle();
    if (plan.error) throw new Error(plan.error.message);
    if (!plan.data?.location_id || !plan.data.period_start || !plan.data.period_end) throw new Error("That roster could not be found.");
    const locationScopeIds = await resolveOpsRosterLocationScopeIds(authorization);
    if (!canUseRosterLocation(authorization, plan.data.location_id, locationScopeIds)) throw new Error("That station is outside your access.");
    const [stationResult, shiftResult] = await Promise.all([
      db().from("stations").select("id,station_code,station_name").eq("company_id", companyId).eq("id", plan.data.location_id).maybeSingle(),
      db().from("hr_shifts").select("id,code,name,start_time,end_time,color").eq("company_id", companyId).eq("is_active", true)
    ]);
    if (stationResult.error || shiftResult.error) throw new Error(stationResult.error?.message ?? shiftResult.error?.message ?? "Roster preview could not be loaded.");
    if (!stationResult.data) throw new Error("That station could not be found.");
    const manpower = await loadOpsStationManpower(companyId, [{
      id: stationResult.data.id,
      station_code: stationResult.data.station_code,
      station_name: stationResult.data.station_name
    }], indiaToday(), { includeLeavers: true });
    const shifts = new Map((shiftResult.data ?? []).map((shift) => [shift.id, shift]));
    const dates: string[] = [];
    for (let cursor = plan.data.period_start; cursor <= plan.data.period_end; cursor = addRosterDays(cursor, 1)) dates.push(cursor);
    const entries = plan.data.hr_roster_entries ?? [];
    const byPerson = new Map<string, typeof entries>();
    for (const entry of entries) {
      const key = `${entry.worker_type}:${entry.worker_id}`;
      byPerson.set(key, [...(byPerson.get(key) ?? []), entry]);
    }
    const peopleKeys = [...new Set([
      ...manpower.people.map((person) => `${person.workerType}:${person.id}`),
      ...byPerson.keys()
    ])];
    const people: OpsRosterApprovalPreviewPerson[] = peopleKeys.map((key) => {
      const [workerType, workerId] = key.split(":") as ["employee" | "contractor", string];
      const person = manpower.people.find((row) => row.workerType === workerType && row.id === workerId);
      const personEntries = byPerson.get(key) ?? [];
      const byDate = new Map(personEntries.map((entry) => [entry.roster_date, entry]));
      return {
        workerType,
        workerId,
        name: person?.name ?? (workerType === "employee" ? "Former employee" : "Former contractor"),
        code: person?.code ?? "",
        designation: person?.designation ?? "",
        days: dates.map((date) => {
          const entry = byDate.get(date);
          if (!entry) return { date, dayType: "blank" as const, shiftCode: null, shiftLabel: null, shiftColor: null };
          if (entry.day_type === "weekly_off") return { date, dayType: "weekly_off" as const, shiftCode: null, shiftLabel: "Week Off", shiftColor: null };
          const shift = entry.shift_id ? shifts.get(entry.shift_id) : null;
          const start = shift?.start_time?.slice(0, 5) ?? "";
          const end = shift?.end_time?.slice(0, 5) ?? "";
          return {
            date,
            dayType: "working" as const,
            shiftCode: shift?.code ?? null,
            shiftLabel: shift ? (start && end ? `${start}–${end}` : shift.name || shift.code) : "Shift",
            shiftColor: shift?.color ?? null
          };
        })
      };
    }).sort((left, right) => left.name.localeCompare(right.name) || left.code.localeCompare(right.code));
    return {
      ok: true,
      preview: {
        planId: plan.data.id,
        stationCode: stationResult.data?.station_code ?? "Station",
        periodStart: plan.data.period_start,
        periodEnd: plan.data.period_end,
        revisionNo: Number(plan.data.revision_no ?? 1),
        dates,
        people
      }
    };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "The roster could not be loaded." };
  }
}
