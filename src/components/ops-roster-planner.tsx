"use client";
import { ReportTable } from "@/components/report-table";


import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
  type CSSProperties,
  type DragEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent
} from "react";
import { CalendarDays, Check, ChevronLeft, ChevronRight, Clock3, Download, Eraser, GripVertical, PencilLine, Search, Send, Upload, UsersRound } from "lucide-react";
import { useRouter } from "next/navigation";
import { cancelOpsRosterDraft, importOpsRosterWorkbook, loadOpsRosterWeekReadOnly, prepareOpsRoster, saveOpsRosterAssignments, submitOpsRoster } from "@/app/ops-pulse/rostering/actions";
import { OpsRosterDecisionHistory } from "@/components/ops-roster-decision-history";
import type { OpsRosterDecision, OpsRosterEntry, OpsRosterHoliday, OpsRosterPerson, OpsRosterPlan, OpsRosterShift } from "@/lib/ops-pulse/rostering";
import { formatShiftClock } from "@/lib/roster-plan-preference";
import { isAfterLastWorkingDay, lastWorkingDayLabel, lastWorkingDayMessage } from "@/lib/roster-last-working-day";
import { isRosterChangePastDeadline, rosterChangeDeadlineMessage } from "@/lib/roster-change-deadline";
import {
  applyRosterDrop,
  decodeRosterDragPayload,
  findRosterWeekOffCapBreach,
  encodeRosterDragPayload,
  isPastRosterWeek,
  moveIsoDate,
  nextRosterOccurrenceOnOrAfter,
  recurringTemplateDate,
  rosterAssignmentToDragPayload,
  rosterCoverage,
  rosterMonthMaxWeekStart,
  rosterMonthMinWeekStart,
  rosterWeek,
  type RosterAssignmentValue,
  type RosterDragPayload,
  type RosterTool
} from "@/lib/ops-pulse/roster-interactions";
import styles from "./ops-roster-planner.module.css";

type PointerDragState = {
  pointerId: number;
  payload: RosterDragPayload;
  label: string;
  startX: number;
  startY: number;
  x: number;
  y: number;
  active: boolean;
};

type CellPickerState = {
  person: OpsRosterPerson;
  date: string;
  top: number;
  left: number;
};

type PeekedWeek = Extract<Awaited<ReturnType<typeof loadOpsRosterWeekReadOnly>>, { ok: true }>;

type PreparedEntry = {
  workerType: "employee" | "contractor";
  workerId: string;
  rosterDate: string;
  dayType: "working" | "weekly_off";
  shiftId: string | null;
  notes: string | null;
};

function personKey(person: Pick<OpsRosterPerson, "workerType" | "id">) { return `${person.workerType}:${person.id}`; }
function cellKey(person: Pick<OpsRosterPerson, "workerType" | "id">, date: string) { return `${personKey(person)}:${date}`; }
function compactTime(value: string) {
  const clock = formatShiftClock(value);
  return clock === "--:--" ? "" : clock;
}
function dayLabel(date: string) { return new Intl.DateTimeFormat("en-IN", { weekday: "short", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`)); }
function dateLabel(date: string) { return new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`)); }
function fullDateLabel(date: string) { return new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`)); }
function mondayOf(date: string) {
  const value = new Date(`${date}T00:00:00Z`);
  const day = value.getUTCDay() || 7;
  value.setUTCDate(value.getUTCDate() - (day - 1));
  return value.toISOString().slice(0, 10);
}
function currentIstMonth() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit" }).format(new Date());
}
type BulkPeriodMode = "week" | "month";
function remapCellKeyToTemplate(key: string, templateMonday: string) {
  const separator = key.lastIndexOf(":");
  return `${key.slice(0, separator)}:${recurringTemplateDate(templateMonday, key.slice(separator + 1))}`;
}
function initialAssignments(entries: Array<OpsRosterEntry | PreparedEntry>) {
  return new Map(entries.map((entry) => [
    `${entry.workerType}:${entry.workerId}:${entry.rosterDate}`,
    { dayType: entry.dayType, shiftId: entry.shiftId, notes: entry.notes } satisfies RosterAssignmentValue
  ]));
}
/**
 * Identity of "what the server's plan looks like," for recognizing an action's own
 * expected result regardless of how many render passes it takes to arrive. Includes
 * status so pending → returned (recall) refreshes entries instead of skipping the reset.
 */
function planShape(source: { id?: string | null; periodStart?: string | null; periodEnd?: string | null; rosterKind?: string | null; status?: string | null } | null) {
  return JSON.stringify([source?.id ?? null, source?.periodStart ?? null, source?.periodEnd ?? null, source?.rosterKind ?? null, source?.status ?? null]);
}

export function OpsRosterPlanner({
  stationId,
  stationCode,
  plan,
  blankPeriodStart,
  initialWeekStart,
  people,
  shifts,
  holidays,
  defaultShifts,
  canStart,
  editable,
  approvalSummary,
  approvalRequired,
  routeReady,
  today,
  nowIso,
  changeDeadlineHour,
  decisions,
  historyPeople
}: {
  stationId: string;
  stationCode: string;
  plan: OpsRosterPlan | null;
  blankPeriodStart: string;
  initialWeekStart: string;
  people: OpsRosterPerson[];
  shifts: OpsRosterShift[];
  holidays: OpsRosterHoliday[];
  defaultShifts: Record<string, string | null>;
  canStart: boolean;
  editable: boolean;
  approvalSummary: string;
  approvalRequired: boolean;
  routeReady: boolean;
  today: string;
  nowIso: string;
  changeDeadlineHour: number;
  decisions: OpsRosterDecision[];
  historyPeople: OpsRosterPerson[];
}) {
  const router = useRouter();
  const initial = useMemo(() => initialAssignments(plan?.entries ?? []), [plan?.entries]);
  const [assignments, setAssignments] = useState(initial);
  const [dirtyKeys, setDirtyKeys] = useState<Set<string>>(new Set());
  const [templateStart, setTemplateStart] = useState(plan?.periodStart ?? blankPeriodStart);
  const [livePeriodEnd, setLivePeriodEnd] = useState(plan?.periodEnd ?? moveIsoDate(plan?.periodStart ?? blankPeriodStart, 6));
  const [liveRecurring, setLiveRecurring] = useState(plan?.status === "approved" && plan?.rosterKind === "recurring_weekly");
  const [weekStart, setWeekStart] = useState(initialWeekStart);
  const [activePlanId, setActivePlanId] = useState<string | null>(plan?.id ?? null);
  const [query, setQuery] = useState("");
  const [workerType, setWorkerType] = useState("all");
  const [activeTool, setActiveTool] = useState<RosterTool | null>(shifts[0] ? { kind: "shift", shiftId: shifts[0].id } : null);
  const [selectedPeople, setSelectedPeople] = useState<Set<string>>(new Set());
  const [selectedDates, setSelectedDates] = useState<Set<string>>(new Set());
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [editingEnabled, setEditingEnabled] = useState(editable);
  const [cellPicker, setCellPicker] = useState<CellPickerState | null>(null);
  const [pointerDrag, setPointerDrag] = useState<PointerDragState | null>(null);
  const [dropTargetKey, setDropTargetKey] = useState<string | null>(null);
  const [draggingLabel, setDraggingLabel] = useState<string | null>(null);
  const [draggingAssignment, setDraggingAssignment] = useState(false);
  const [isPreparing, setIsPreparing] = useState(false);
  // Viewing an upcoming week loaded read-only, outside the plan the page opened with.
  const [isPeekedWeek, setIsPeekedWeek] = useState(false);
  const [isLoadingWeek, setIsLoadingWeek] = useState(false);
  const [isSaving, startSaving] = useTransition();
  const [isImporting, startImporting] = useTransition();
  const [excelFileName, setExcelFileName] = useState<string | null>(null);
  const [bulkPeriodMode, setBulkPeriodMode] = useState<BulkPeriodMode>("week");
  // Excel upload only ever targets upcoming periods: the week picker's floor is next
  // Monday (the current week is excluded — matches roster edits being upcoming-only),
  // and the month picker's floor is the current month (today's remaining days through
  // month end are still fair game to upload), with future months always available.
  const [bulkRosterMonth, setBulkRosterMonth] = useState(currentIstMonth);
  const [bulkWeekStart, setBulkWeekStart] = useState(() => mondayOf(moveIsoDate(today, 7)));
  const editingEnabledRef = useRef(editable);
  const pendingRecall = plan?.status === "pending_approval" && canStart && !editingEnabled;
  const assignmentsRef = useRef(initial);
  const activePlanIdRef = useRef<string | null>(plan?.id ?? null);
  const templateStartRef = useRef(plan?.periodStart ?? blankPeriodStart);
  const preparedPlanIdRef = useRef<string | null>(null);
  const preparingRef = useRef(false);
  // Records the plan "shape" (id/status/period/revision/kind) that an action handler
  // (prepare/save/submit/import) already expects the server to confirm, set right before
  // it calls router.refresh()/router.replace(). The reconciliation effect below compares
  // every incoming `plan` against this — NOT a one-shot flag or a pass counter — because
  // a single logical action can trigger more than one prop-update pass (save() fires both
  // router.replace() and router.refresh(), and a bare router.refresh() is not guaranteed
  // to map 1:1 to exactly one effect run either), and there is no reliable way to predict
  // how many passes will actually arrive. Comparing against the expected shape instead
  // works no matter how many (or how few) passes show up: every pass matching the
  // recorded shape is skipped, and it stops mattering once a genuinely different plan
  // state arrives (a real external change, or the action's own confirmed result).
  const expectedPlanShapeRef = useRef<string | null>(null);
  // Shares one in-flight prepareOpsRoster() call across concurrent callers
  // (right-click opening the picker, then picking an option) so they don't
  // double-prepare and race two router.refresh() calls against each other.
  const ensureEditingPromiseRef = useRef<Promise<boolean> | null>(null);
  // Weeks already loaded read-only, and the requests still in flight, so the next
  // week can be fetched ahead of the click and shown without a wait.
  const weekCacheRef = useRef(new Map<string, PeekedWeek>());
  const weekRequestsRef = useRef(new Map<string, Promise<PeekedWeek | null>>());
  const peekTokenRef = useRef(0);
  const pointerDragRef = useRef<PointerDragState | null>(null);
  const dragGhostRef = useRef<HTMLDivElement | null>(null);
  const suppressClickRef = useRef(false);
  const dragDropHandledRef = useRef(false);
  const activeDragPayloadRef = useRef<RosterDragPayload | null>(null);

  const isRecurring = liveRecurring;
  const minWeekStart = useMemo(() => rosterMonthMinWeekStart(today), [today]);
  const viewingPastWeek = useMemo(() => isPastRosterWeek(weekStart, initialWeekStart), [initialWeekStart, weekStart]);
  const dates = useMemo(() => {
    // Full Mon–Sun strip for browsing (past peeks and upcoming weeks past month-end).
    // Dated edit mode still clips to the open plan's own period.
    if (isRecurring || isPeekedWeek || viewingPastWeek) return rosterWeek(weekStart);
    return rosterWeek(weekStart).filter((date) => date >= templateStart && date <= livePeriodEnd);
  }, [isPeekedWeek, isRecurring, livePeriodEnd, templateStart, viewingPastWeek, weekStart]);
  const maxWeekStart = useMemo(() => rosterMonthMaxWeekStart(today), [today]);
  const holidayByDate = useMemo(() => new Map(holidays.map((holiday) => [holiday.calendarDate, holiday])), [holidays]);
  const shiftById = useMemo(() => new Map(shifts.map((shift) => [shift.id, shift])), [shifts]);
  const visiblePeople = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return people.filter((person) => (workerType === "all" || person.workerType === workerType)
      && (!needle || `${person.name} ${person.code} ${person.designation}`.toLowerCase().includes(needle)));
  }, [people, query, workerType]);
  const projectedAssignments = useMemo(() => {
    if (!isRecurring) return assignments;
    const projected = new Map<string, RosterAssignmentValue>();
    for (const person of visiblePeople) for (const date of dates) {
      const assignment = assignments.get(cellKey(person, recurringTemplateDate(templateStart, date)));
      if (assignment) projected.set(cellKey(person, date), assignment);
    }
    return projected;
  }, [assignments, dates, isRecurring, templateStart, visiblePeople]);
  const coverage = useMemo(() => {
    const byKey = new Map(visiblePeople.map((person) => [personKey(person), person]));
    return rosterCoverage([...byKey.keys()], dates, projectedAssignments, (key, date) => !isAfterLastWorkingDay(date, byKey.get(key)?.lastWorkingDate));
  }, [dates, projectedAssignments, visiblePeople]);
  const submissionCoverage = useMemo(() => {
    const coverageDates = isRecurring
      ? rosterWeek(templateStart)
      : rosterWeek(templateStart).filter((date) => date <= livePeriodEnd);
    let expected = 0;
    let ready = 0;
    for (const person of people) for (const date of coverageDates) {
      // A repeating roster is a 7-day template, so its dates say nothing about the last day.
      if (!isRecurring && isAfterLastWorkingDay(date, person.lastWorkingDate)) continue;
      expected += 1;
      if (assignments.has(cellKey(person, date))) ready += 1;
    }
    return { expected, ready, missing: Math.max(0, expected - ready) };
  }, [assignments, isRecurring, livePeriodEnd, people, templateStart]);
  const activeShift = activeTool?.kind === "shift" ? shiftById.get(activeTool.shiftId) : null;
  const interactionAllowed = (editingEnabled || canStart) && !isPreparing && !viewingPastWeek;
  const openDraftCancellable = Boolean(
    activePlanId
    && canStart
    && (editingEnabled || (plan && ["draft", "returned"].includes(plan.status)))
  );
  const cutoffMessage = rosterChangeDeadlineMessage(changeDeadlineHour);

  const lockReason = useCallback((date: string, _payload?: RosterDragPayload | null, _fallback?: RosterAssignmentValue) => {
    if (date < today) return "Past roster dates cannot be edited.";
    if (isRecurring && date < templateStartRef.current) return `This roster change starts on ${dateLabel(templateStartRef.current)}. Earlier dates are view only.`;
    if (!isRecurring && (date < templateStartRef.current || date > livePeriodEnd)) {
      return "This dated roster only covers its selected period. Dates outside it are view only.";
    }
    const templateOrDate = isRecurring ? recurringTemplateDate(templateStartRef.current, date) : date;
    const cutoffDate = isRecurring
      ? nextRosterOccurrenceOnOrAfter(templateOrDate, date > today ? date : today)
      : templateOrDate;
    return isRosterChangePastDeadline(cutoffDate, changeDeadlineHour, new Date(nowIso).getTime()) ? cutoffMessage : null;
  }, [changeDeadlineHour, cutoffMessage, isRecurring, livePeriodEnd, nowIso, today]);

  /** Someone's own last working day. A shift left over after it can be removed, never added. */
  const lastDayReason = useCallback((person: OpsRosterPerson, date: string, removing = false) =>
    !removing && person.lastWorkingDate && isAfterLastWorkingDay(date, person.lastWorkingDate)
      ? lastWorkingDayMessage(person.name, person.lastWorkingDate)
      : null, []);

  useEffect(() => {
    // A router.refresh()/router.replace() we triggered ourselves (prepare/save/submit/
    // import completing) brings back fresh props reflecting exactly what the action
    // handler already applied to local state. Re-running the full reset here would just
    // stomp that state back to stale values (e.g. dates snapping back, the Upload panel
    // disappearing, editing mode reverting). Compare against the SHAPE the action handler
    // already recorded as expected — not a pass count — because a single logical action
    // can trigger an unpredictable number of prop-update passes (save() fires both
    // router.replace() and router.refresh(); a bare router.refresh() alone is also not
    // guaranteed to map to exactly one pass). Every pass whose incoming plan matches the
    // expected shape is skipped, however many of them show up; it naturally stops
    // mattering once a genuinely different plan state arrives.
    // The roster changed (or may have): weeks fetched earlier are no longer trustworthy.
    weekCacheRef.current.clear();
    if (expectedPlanShapeRef.current !== null && expectedPlanShapeRef.current === planShape(plan)) {
      const nextPlanId = plan?.id ?? null;
      if (activePlanIdRef.current !== nextPlanId && nextPlanId) {
        activePlanIdRef.current = nextPlanId;
        setActivePlanId(nextPlanId);
      }
      return;
    }
    // Whatever expectation was recorded no longer matches — either no action is in
    // flight, or the server came back with something other than what was expected
    // (e.g. someone else changed the plan first). Either way, stop comparing against it.
    expectedPlanShapeRef.current = null;
    // Genuine external change (station switch remounts anyway via the page's key, so this
    // path is for the plan mutating for a reason other than our own in-flight action — e.g.
    // another user/process editing the same station). Don't discard unsaved local edits;
    // let the user decide instead of silently reverting their work.
    if (dirtyKeys.size > 0) {
      setMessage({
        tone: "error",
        text: "This roster changed elsewhere. Your unsaved edits were kept — save or discard them before reloading."
      });
      return;
    }
    editingEnabledRef.current = editable;
    setEditingEnabled(editable);
    activePlanIdRef.current = plan?.id ?? null;
    setActivePlanId(plan?.id ?? null);
    const nextTemplateStart = plan?.periodStart ?? blankPeriodStart;
    templateStartRef.current = nextTemplateStart;
    setTemplateStart(nextTemplateStart);
    setLivePeriodEnd(plan?.periodEnd ?? moveIsoDate(plan?.periodStart ?? blankPeriodStart, 6));
    setLiveRecurring(plan?.status === "approved" && plan?.rosterKind === "recurring_weekly");
    // The view must never sit below the plan's own dated period start — "today's week"
    // (initialWeekStart) can be earlier than a future-dated draft's templateStart, and
    // nothing else corrects that (the mirror-image upper-bound clamp against
    // maxWeekStart already exists as its own effect below; this is the lower-bound
    // equivalent for the non-recurring case, applied right where templateStart changes).
    setWeekStart(initialWeekStart < nextTemplateStart ? nextTemplateStart : initialWeekStart);
    preparedPlanIdRef.current = null;
    preparingRef.current = false;
    setIsPreparing(false);
    peekTokenRef.current += 1;
    setIsLoadingWeek(false);
    setIsPeekedWeek(false);
    assignmentsRef.current = initial;
    setAssignments(initial);
    setDirtyKeys(new Set());
    setSelectedPeople(new Set());
    setSelectedDates(new Set());
    setCellPicker(null);
    // `initial` deliberately excluded: it's a useMemo over plan?.entries, which the server
    // rebuilds via .map() on every request even when nothing changed, so it's never
    // referentially stable and would re-arm this effect on every render, defeating the
    // signature guard above. plan?.revisionNo only changes on a real save, so it's the
    // correct signal for "did the plan's content actually change" — the body above still
    // reads the freshly-computed `initial` value from this render's closure.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blankPeriodStart, editable, initialWeekStart, plan?.id, plan?.periodEnd, plan?.periodStart, plan?.revisionNo, plan?.rosterKind, plan?.status]);

  // Auto-refresh while a roster is awaiting approval so the planner sees the decision
  // (approved / returned / rejected) without needing to reload manually.
  // Skip the tick when a local action (recall/prepare) is already in flight — the action
  // calls router.refresh() itself on completion, and a concurrent refresh mid-prepare
  // would fire the reconciliation effect before expectedPlanShapeRef is set, causing it
  // to treat the in-progress prepare as an external change and reset local state.
  useEffect(() => {
    if (plan?.status !== "pending_approval") return;
    const id = setInterval(() => {
      if (!preparingRef.current) router.refresh();
    }, 30_000);
    return () => clearInterval(id);
  }, [plan?.status, router]);

  useEffect(() => {
    if (weekStart > maxWeekStart) setWeekStart(maxWeekStart);
  }, [maxWeekStart, weekStart]);

  // Mirror of the upper-bound clamp above: while editing a dated draft, the view must
  // never sit below the plan's own period start. Past-week peeks are exempt (read-only).
  useEffect(() => {
    if (isRecurring || viewingPastWeek || isPeekedWeek) return;
    if (weekStart < templateStart) setWeekStart(templateStart);
  }, [isPeekedWeek, isRecurring, templateStart, viewingPastWeek, weekStart]);

  // Shared core: prepare (or re-anchor) the editable dated draft to `targetWeekStart` and
  // apply the result to local state. Used both to START editing (ensureEditing, anchored
  // to whatever week is currently being viewed) and to WALK the already-open edit session
  // forward/back to an adjacent week (moveWeekForward/moveWeekBack while editing) — a
  // freshly-prepared dated draft only ever spans one 7-day window, so moving to another
  // week during the same session means re-anchoring that window, not just changing the
  // client-side view.
  const applyPreparedWeek = useCallback(async (targetWeekStart: string) => {
    // A read-only week still loading must not land on top of the editable one.
    peekTokenRef.current += 1;
    setIsLoadingWeek(false);
    preparingRef.current = true;
    setIsPreparing(true);
    setMessage({
      tone: "success",
      text: plan?.status === "pending_approval"
        ? "Recalling pending approval so you can edit…"
        : "Preparing an editable roster…"
    });
    let result: Awaited<ReturnType<typeof prepareOpsRoster>>;
    try {
      result = await prepareOpsRoster(stationId, targetWeekStart);
    } catch {
      preparingRef.current = false;
      setIsPreparing(false);
      setMessage({ tone: "error", text: "The editable roster could not be prepared. Please retry." });
      return false;
    }
    preparingRef.current = false;
    setIsPreparing(false);
    if (!result.ok || !result.planId || !result.periodStart) {
      setMessage({ tone: "error", text: result.message });
      return false;
    }
    const preparedAssignments = initialAssignments(result.entries ?? []);
    const preparedPeriodStart = result.periodStart;
    activePlanIdRef.current = result.planId;
    setActivePlanId(result.planId);
    preparedPlanIdRef.current = result.planId;
    templateStartRef.current = preparedPeriodStart;
    setTemplateStart(preparedPeriodStart);
    const preparedPeriodEnd = result.periodEnd ?? moveIsoDate(preparedPeriodStart, 6);
    setLivePeriodEnd(preparedPeriodEnd);
    setLiveRecurring(false);
    // Snap the view to the week that was actually requested (targetWeekStart), which is
    // also exactly what the server anchored the dated draft to (preparedPeriodStart).
    // This is always correct for every caller: ensureEditing passes the week already
    // being viewed (so this is a no-op for the view), while moveWeekForward/Back pass
    // the adjacent week they're re-anchoring the draft to (so the view must follow the
    // draft there). A "preserve current weekStart, only clamp if out of range" approach
    // was tried here before and was wrong: when moveWeekBack re-anchors a shorter/older
    // window, the stale (still-forward) weekStart could clamp down to preparedPeriodEnd
    // itself — a single Sunday rather than the new window's Monday — collapsing the
    // visible range to one day ("13 Sep to 13 Sep").
    setWeekStart(preparedPeriodStart);
    setIsPeekedWeek(false);
    weekCacheRef.current.clear();
    assignmentsRef.current = preparedAssignments;
    setAssignments(preparedAssignments);
    editingEnabledRef.current = true;
    setEditingEnabled(true);
    setDirtyKeys(new Set());
    setMessage({ tone: "success", text: result.message });
    // Only refresh when the server actually persisted something (recalled a pending
    // approval, or realigned an existing open draft) — in the common "no draft yet"
    // case, prepareOpsRoster computes everything in-memory from the approved baseline
    // without writing to hr_roster_plans, so the server has nothing new to report.
    // Refreshing anyway would re-fetch a plan whose status is still "approved" (no
    // draft exists), and since `editable` is derived from that status, a later
    // reconciliation pass would see editable=false and revert the very editing mode
    // this call just turned on — a guaranteed eventual revert, not a rare race, for as
    // long as this branch never persists a row. Skipping the refresh here removes that
    // failure mode entirely: local state is already the complete, correct picture.
    if (result.persisted) {
      expectedPlanShapeRef.current = planShape({
        id: result.planId,
        periodStart: preparedPeriodStart,
        periodEnd: preparedPeriodEnd,
        rosterKind: result.rosterKind ?? "dated",
        status: plan?.status === "pending_approval" ? "returned" : (plan?.status === "returned" ? "returned" : "draft")
      });
      router.refresh();
    }
    return true;
  }, [plan?.status, router, stationId]);

  const fetchWeek = useCallback((targetWeekStart: string): Promise<PeekedWeek | null> => {
    const ready = weekCacheRef.current.get(targetWeekStart);
    if (ready) return Promise.resolve(ready);
    const inFlight = weekRequestsRef.current.get(targetWeekStart);
    if (inFlight) return inFlight;
    const request = loadOpsRosterWeekReadOnly(stationId, targetWeekStart)
      .then((result) => {
        if (!result.ok || !result.periodStart) return null;
        weekCacheRef.current.set(targetWeekStart, result);
        return result;
      })
      .catch(() => null)
      .finally(() => { weekRequestsRef.current.delete(targetWeekStart); });
    weekRequestsRef.current.set(targetWeekStart, request);
    return request;
  }, [stationId]);

  // Fetch the following week in the background while this one is being read, so
  // pressing Next usually has nothing left to wait for.
  useEffect(() => {
    if (editingEnabled || isRecurring) return;
    const next = moveIsoDate(weekStart, 7);
    if (next > maxWeekStart || next <= livePeriodEnd) return;
    const timer = window.setTimeout(() => { void fetchWeek(next); }, 350);
    return () => window.clearTimeout(timer);
  }, [editingEnabled, fetchWeek, isRecurring, livePeriodEnd, maxWeekStart, weekStart]);

  const ensureEditing = useCallback(async () => {
    if (editingEnabledRef.current) return true;
    // Right-click-to-open-picker and the picker's own drop handler can both call this
    // in quick succession before the first prepare completes — share the one in-flight
    // call instead of firing prepareOpsRoster twice and racing two refreshes.
    if (ensureEditingPromiseRef.current) return ensureEditingPromiseRef.current;
    if (viewingPastWeek) {
      setMessage({ tone: "error", text: "Past weeks are view only. Move to this week or a future week to edit." });
      return false;
    }
    if (!canStart) {
      setMessage({
        tone: "error",
        text: plan?.status === "pending_approval"
          ? "This roster change is awaiting approval. You need planner access to recall and edit it."
          : "This roster is view only for your current access."
      });
      return false;
    }
    if (preparingRef.current) return false;
    const promise = applyPreparedWeek(weekStart);
    ensureEditingPromiseRef.current = promise;
    try {
      return await promise;
    } finally {
      ensureEditingPromiseRef.current = null;
    }
  }, [applyPreparedWeek, canStart, plan?.status, viewingPastWeek, weekStart]);

  const bulkWeekMonday = useMemo(() => mondayOf(bulkWeekStart || today), [bulkWeekStart, today]);
  const bulkWeekSunday = useMemo(() => moveIsoDate(bulkWeekMonday, 6), [bulkWeekMonday]);
  // Upload can only ever target upcoming periods — the current (in-progress) week/month
  // is excluded for the week picker, but the month picker still allows the rest of the
  // current month (today through month end) since a month covers more than "this week."
  const minBulkWeekStart = useMemo(() => mondayOf(moveIsoDate(today, 7)), [today]);
  const minBulkMonth = useMemo(() => currentIstMonth(), []);

  const importWorkbook = useCallback((formData: FormData) => {
    if (!activePlanIdRef.current) {
      setMessage({ tone: "error", text: "Prepare or recall an editable roster before uploading." });
      return;
    }
    formData.set("plan_id", activePlanIdRef.current);
    formData.set("roster_period", bulkPeriodMode);
    formData.set("roster_month", bulkRosterMonth);
    formData.set("week_start", bulkWeekMonday);
    startImporting(async () => {
      const result = await importOpsRosterWorkbook(formData);
      if (!result.ok) {
        setMessage({ tone: "error", text: result.message });
        return;
      }
      setExcelFileName(null);
      setMessage({ tone: "success", text: result.message });
      if (result.entries && result.periodStart) {
        const importedPeriodStart = result.periodStart;
        const next = initialAssignments(result.entries);
        assignmentsRef.current = next;
        setAssignments(next);
        templateStartRef.current = importedPeriodStart;
        setTemplateStart(importedPeriodStart);
        const importedPeriodEnd = result.periodEnd ?? moveIsoDate(importedPeriodStart, 6);
        setLivePeriodEnd(importedPeriodEnd);
        setLiveRecurring(false);
        // Same as ensureEditing: preserve the user's current view instead of snapping
        // back to the imported period's own start, unless the view is now out of range.
        setWeekStart((current) => (current < importedPeriodStart ? importedPeriodStart : current > importedPeriodEnd ? importedPeriodEnd : current));
        if (result.planId) {
          activePlanIdRef.current = result.planId;
          setActivePlanId(result.planId);
        }
        setDirtyKeys(new Set());
        expectedPlanShapeRef.current = planShape({ id: result.planId ?? activePlanIdRef.current, periodStart: importedPeriodStart, periodEnd: importedPeriodEnd, rosterKind: result.rosterKind ?? "dated" });
      }
      router.refresh();
    });
  }, [bulkPeriodMode, bulkRosterMonth, bulkWeekMonday, initialWeekStart, router]);

  useEffect(() => {
    if (!cellPicker) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") setCellPicker(null); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [cellPicker]);

  const commitDrop = useCallback((person: OpsRosterPerson, date: string, payload: RosterDragPayload) => {
    const assignmentDate = isRecurring ? recurringTemplateDate(templateStartRef.current, date) : date;
    const targetKey = cellKey(person, assignmentDate);
    if (payload.sourceKey === targetKey) return;
    setAssignments((current) => {
      const next = applyRosterDrop(current, targetKey, payload).assignments;
      assignmentsRef.current = next;
      return next;
    });
    setDirtyKeys((current) => new Set([...current, targetKey, ...(payload.sourceKey ? [payload.sourceKey] : [])]));
    setMessage(null);
  }, [isRecurring]);

  const assignmentAt = useCallback((person: OpsRosterPerson, date: string, fallback?: RosterAssignmentValue) => {
    const assignmentDate = isRecurring ? recurringTemplateDate(templateStartRef.current, date) : date;
    return assignmentsRef.current.get(cellKey(person, assignmentDate)) ?? fallback;
  }, [isRecurring]);

  // Ops allows at most one Week Off per person per Mon-Sun week. Checked here, before
  // the grid changes, so a second Week Off is refused on the spot instead of only
  // failing later at Save (saveOpsRosterAssignments keeps the same rule server-side).
  const weekOffCapMessage = useCallback((drops: Array<{ targetKey: string; payload: RosterDragPayload }>) => {
    const breach = findRosterWeekOffCapBreach(assignmentsRef.current, drops);
    if (!breach) return null;
    const person = people.find((item) => personKey(item) === breach.personKey);
    return `${person?.name ?? "This person"} already has a week off in the week of ${fullDateLabel(breach.weekStart)}. Only 1 week off is allowed per week.`;
  }, [people]);

  const dropPayload = useCallback(async (person: OpsRosterPerson, date: string, payload: RosterDragPayload | null) => {
    if (!payload) return;
    dragDropHandledRef.current = true;
    if (!editingEnabledRef.current && !(await ensureEditing())) return;
    const reason = lockReason(date, payload, assignmentAt(person, date)) ?? lastDayReason(person, date, payload.tool.kind === "clear");
    if (reason) {
      setMessage({ tone: "error", text: reason });
      return;
    }
    const currentPayload = payload.sourceKey && isRecurring
      ? { ...payload, sourceKey: remapCellKeyToTemplate(payload.sourceKey, templateStartRef.current) }
      : payload;
    const assignmentDate = isRecurring ? recurringTemplateDate(templateStartRef.current, date) : date;
    const capMessage = weekOffCapMessage([{ targetKey: cellKey(person, assignmentDate), payload: currentPayload }]);
    if (capMessage) {
      setMessage({ tone: "error", text: capMessage });
      setCellPicker(null);
      return;
    }
    commitDrop(person, date, currentPayload);
    setCellPicker(null);
  }, [assignmentAt, commitDrop, ensureEditing, isRecurring, lastDayReason, lockReason, weekOffCapMessage]);

  const removeAssignmentAtKey = useCallback((sourceKey: string) => {
    if (!editingEnabledRef.current) return;
    const key = isRecurring ? remapCellKeyToTemplate(sourceKey, templateStartRef.current) : sourceKey;
    setAssignments((current) => {
      if (!current.has(key)) return current;
      const next = new Map(current);
      next.delete(key);
      assignmentsRef.current = next;
      return next;
    });
    setDirtyKeys((current) => new Set([...current, key]));
    setMessage(null);
  }, [isRecurring]);

  function openCellPicker(person: OpsRosterPerson, date: string, rect: DOMRect) {
    const pickerWidth = 248;
    const pickerHeight = Math.min(320, 72 + shifts.length * 44);
    setCellPicker({ person, date, top: Math.min(rect.bottom + 6, window.innerHeight - pickerHeight - 8), left: Math.min(Math.max(8, rect.left), window.innerWidth - pickerWidth - 8) });
  }

  async function handleCellClick(person: OpsRosterPerson, date: string, assignment: RosterAssignmentValue | undefined, event: ReactMouseEvent<HTMLElement>) {
    if (suppressClickRef.current) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (!editingEnabledRef.current && !(await ensureEditing())) return;
    const currentAssignment = assignmentAt(person, date, assignment);
    const reason = lockReason(date, activeTool ? { tool: activeTool } : null, currentAssignment) ?? lastDayReason(person, date, Boolean(currentAssignment));
    if (reason) {
      setMessage({ tone: "error", text: reason });
      return;
    }
    if (currentAssignment) {
      openCellPicker(person, date, rect);
      return;
    }
    if (activeTool) {
      void dropPayload(person, date, { tool: activeTool });
      return;
    }
    openCellPicker(person, date, rect);
  }

  function handleCellContextMenu(person: OpsRosterPerson, date: string, event: ReactMouseEvent<HTMLElement>) {
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    void ensureEditing().then((ready) => {
      if (!ready) return;
      const reason = lockReason(date, null, assignmentAt(person, date)) ?? lastDayReason(person, date, Boolean(assignmentAt(person, date)));
      if (reason) setMessage({ tone: "error", text: reason });
      else openCellPicker(person, date, rect);
    });
  }

  function applyPickerTool(tool: RosterTool) {
    if (cellPicker) void dropPayload(cellPicker.person, cellPicker.date, { tool });
  }

  async function applyBulk() {
    if (!editingEnabledRef.current && !(await ensureEditing())) return;
    if (!activeTool || !selectedPeople.size || !selectedDates.size) {
      setMessage({ tone: "error", text: "Select people, days and a shift or Week Off first." });
      return;
    }
    const cells = people.filter((person) => selectedPeople.has(personKey(person))).flatMap((person) => [...selectedDates].map((date) => ({ person, date })));
    const bulkReason = (cell: (typeof cells)[number]) => lockReason(cell.date, { tool: activeTool }, assignmentAt(cell.person, cell.date))
      ?? lastDayReason(cell.person, cell.date, activeTool.kind === "clear");
    const locked = cells.find((cell) => bulkReason(cell));
    if (locked) {
      setMessage({ tone: "error", text: bulkReason(locked) ?? cutoffMessage });
      return;
    }
    // Checked as one batch, so applying Week Off to two selected days of the same
    // week is refused as a whole rather than half-applied.
    const capMessage = weekOffCapMessage(cells.map((cell) => ({
      targetKey: cellKey(cell.person, isRecurring ? recurringTemplateDate(templateStartRef.current, cell.date) : cell.date),
      payload: { tool: activeTool }
    })));
    if (capMessage) {
      setMessage({ tone: "error", text: capMessage });
      return;
    }
    for (const cell of cells) commitDrop(cell.person, cell.date, { tool: activeTool });
  }

  async function fillDefaultShifts() {
    if (!editingEnabledRef.current && !(await ensureEditing())) return;
    const fillDates = isRecurring
      ? rosterWeek(templateStartRef.current)
      : dates;
    const next = new Map(assignmentsRef.current);
    const dirty = new Set<string>();
    for (const person of people) {
      const shiftId = defaultShifts[personKey(person)];
      if (!shiftId || !shiftById.has(shiftId)) continue;
      for (const date of fillDates) {
        const cutoffDate = isRecurring
          ? nextRosterOccurrenceOnOrAfter(date, today)
          : date;
        if (isRosterChangePastDeadline(cutoffDate, changeDeadlineHour, new Date(nowIso).getTime())) continue;
        if (lastDayReason(person, date)) continue;
        const key = cellKey(person, date);
        if (next.has(key)) continue;
        next.set(key, { dayType: "working", shiftId, notes: null });
        dirty.add(key);
      }
    }
    if (!dirty.size) {
      setMessage({ tone: "error", text: "No empty cells could be filled. Assign default shifts in People profiles first." });
      return;
    }
    assignmentsRef.current = next;
    setAssignments(next);
    setDirtyKeys((current) => new Set([...current, ...dirty]));
    setMessage({ tone: "success", text: `${dirty.size} empty cell${dirty.size === 1 ? "" : "s"} filled from People profile shifts.` });
  }

  function save() {
    const planId = activePlanIdRef.current;
    if (!planId || !dirtyKeys.size) return;
    if (viewingPastWeek) {
      setMessage({ tone: "error", text: "Past weeks are view only and cannot be saved." });
      return;
    }
    const changes = [...dirtyKeys].map((key) => {
      const [workerTypeValue, workerId, date] = key.split(":");
      const assignment = assignments.get(key);
      return assignment
        ? { workerType: workerTypeValue as "employee" | "contractor", workerId, date, dayType: assignment.dayType, shiftId: assignment.shiftId, notes: assignment.notes }
        : { workerType: workerTypeValue as "employee" | "contractor", workerId, date, remove: true as const };
    });
    startSaving(async () => {
      const result = await saveOpsRosterAssignments({ planId, changes, viewWeekStart: weekStart });
      setMessage({ tone: result.ok ? "success" : "error", text: result.message });
      if (result.ok) {
        setDirtyKeys(new Set());
        const nextPlanId = result.planId ?? planId;
        activePlanIdRef.current = nextPlanId;
        setActivePlanId(nextPlanId);
        preparedPlanIdRef.current = nextPlanId;
        const nextStart = result.periodStart ?? templateStart;
        const nextEnd = result.periodEnd ?? livePeriodEnd;
        templateStartRef.current = nextStart;
        setTemplateStart(nextStart);
        setLivePeriodEnd(nextEnd);
        setLiveRecurring(false);
        setWeekStart(nextStart);
        setIsPeekedWeek(false);
        expectedPlanShapeRef.current = planShape({
          id: nextPlanId,
          periodStart: nextStart,
          periodEnd: nextEnd,
          rosterKind: result.rosterKind ?? "dated",
          status: plan?.status === "returned" ? "returned" : "draft"
        });
        router.replace(`/rostering?station=${encodeURIComponent(stationCode)}`);
        router.refresh();
      }
    });
  }

  function cancelDraft() {
    const planId = activePlanIdRef.current;
    if (!planId) return;
    if (!window.confirm("Cancel this draft? The approved roster will stay as it is.")) return;
    const savedDraft = plan?.status === "draft" || plan?.status === "returned" || planId !== plan?.id;
    if (!savedDraft) {
      editingEnabledRef.current = false;
      setEditingEnabled(false);
      setDirtyKeys(new Set());
      setMessage({ tone: "success", text: "Draft cancelled. The approved roster is unchanged." });
      router.refresh();
      return;
    }
    startSaving(async () => {
      const result = await cancelOpsRosterDraft(planId);
      setMessage({ tone: result.ok ? "success" : "error", text: result.message });
      if (result.ok) {
        expectedPlanShapeRef.current = null;
        editingEnabledRef.current = false;
        setEditingEnabled(false);
        setDirtyKeys(new Set());
        router.refresh();
      }
    });
  }

  function submit() {
    const planId = activePlanIdRef.current;
    if (!planId) return;
    startSaving(async () => {
      const result = await submitOpsRoster(planId);
      setMessage({ tone: result.ok ? "success" : "error", text: result.message });
      // No expected-shape guard here on purpose: submitting genuinely ends this editing
      // session (the plan moves to pending_approval, or is published and disappears from
      // the open set) — the resulting full reset to the fresh server state is the correct
      // behavior, not something to protect local state from.
      if (result.ok) router.refresh();
    });
  }

  // Navigation covers every Monday in the current calendar month (typically 4–5 weeks).
  // Weeks before the current week are always view-only peeks. While a dated draft is
  // open, moving to another upcoming week re-anchors the draft; past weeks require
  // cancelling or finishing the draft first.
  function showPeekedWeek(result: PeekedWeek, targetWeekStart: string) {
    const periodStart = result.periodStart ?? targetWeekStart;
    const peekedAssignments = initialAssignments(result.entries ?? []);
    templateStartRef.current = periodStart;
    setTemplateStart(periodStart);
    setLivePeriodEnd(result.periodEnd ?? moveIsoDate(periodStart, 6));
    setLiveRecurring(false);
    setWeekStart(periodStart);
    setIsPeekedWeek(true);
    assignmentsRef.current = peekedAssignments;
    setAssignments(peekedAssignments);
    setDirtyKeys(new Set());
  }

  async function peekWeek(targetWeekStart: string) {
    setMessage(null);
    const ready = weekCacheRef.current.get(targetWeekStart);
    if (ready) { showPeekedWeek(ready, targetWeekStart); return; }
    // Not fetched yet: move to the week straight away and show its cells as loading,
    // so the click answers at once instead of the old week sitting there.
    const token = ++peekTokenRef.current;
    const previous = { templateStart, livePeriodEnd, liveRecurring, weekStart, isPeekedWeek };
    templateStartRef.current = targetWeekStart;
    setTemplateStart(targetWeekStart);
    setLivePeriodEnd(moveIsoDate(targetWeekStart, 6));
    setLiveRecurring(false);
    setWeekStart(targetWeekStart);
    setIsPeekedWeek(true);
    setIsLoadingWeek(true);
    const result = await fetchWeek(targetWeekStart);
    if (token !== peekTokenRef.current) return;
    setIsLoadingWeek(false);
    if (!result) {
      templateStartRef.current = previous.templateStart;
      setTemplateStart(previous.templateStart);
      setLivePeriodEnd(previous.livePeriodEnd);
      setLiveRecurring(previous.liveRecurring);
      setWeekStart(previous.weekStart);
      setIsPeekedWeek(previous.isPeekedWeek);
      setMessage({ tone: "error", text: "That week could not be loaded. Please retry." });
      return;
    }
    showPeekedWeek(result, targetWeekStart);
  }

  // Back from a peeked week into the plan the page opened with: show that plan again
  // (it may be a draft or pending change, which the approved view above would not show).
  function restorePlanView(targetWeekStart: string) {
    const planStart = plan?.periodStart ?? blankPeriodStart;
    const planRecurring = plan?.status === "approved" && plan?.rosterKind === "recurring_weekly";
    templateStartRef.current = planStart;
    setTemplateStart(planStart);
    setLivePeriodEnd(plan?.periodEnd ?? moveIsoDate(planStart, 6));
    setLiveRecurring(planRecurring);
    setWeekStart(!planRecurring && targetWeekStart < planStart ? planStart : targetWeekStart);
    setIsPeekedWeek(false);
    assignmentsRef.current = initial;
    setAssignments(initial);
    setDirtyKeys(new Set());
  }

  async function moveWeekForward() {
    if (editingEnabled && !isRecurring) {
      if (dirtyKeys.size) {
        setMessage({ tone: "error", text: "Save your changes before moving to the next week." });
        return;
      }
      if (isPreparing) return;
      const next = moveIsoDate(weekStart, 7);
      if (next > maxWeekStart) return;
      await applyPreparedWeek(next);
      setSelectedDates(new Set());
      return;
    }
    const next = moveIsoDate(weekStart, 7);
    if (isRecurring) {
      if (next > maxWeekStart) return;
      setWeekStart(next);
    } else {
      if (next > maxWeekStart) return;
      if (next > livePeriodEnd) await peekWeek(next);
      else setWeekStart(next);
    }
    setSelectedDates(new Set());
  }

  async function moveWeekBack() {
    const next = moveIsoDate(weekStart, -7);
    const target = next < minWeekStart ? minWeekStart : next;
    if (target === weekStart) return;
    if (editingEnabled && !isRecurring) {
      if (dirtyKeys.size) {
        setMessage({ tone: "error", text: "Save your changes before moving to the previous week." });
        return;
      }
      if (isPreparing) return;
      if (target < initialWeekStart) {
        setMessage({ tone: "error", text: "Past weeks are view only. Cancel or submit this draft before browsing earlier weeks." });
        return;
      }
      await applyPreparedWeek(target);
      setSelectedDates(new Set());
      return;
    }
    if (target < initialWeekStart || isPeekedWeek || (!isRecurring && (target < templateStart || target > livePeriodEnd))) {
      const planStart = plan?.periodStart ?? blankPeriodStart;
      const planEnd = plan?.periodEnd ?? moveIsoDate(planStart, 6);
      const planRecurring = plan?.status === "approved" && plan?.rosterKind === "recurring_weekly";
      if (!isPastRosterWeek(target, initialWeekStart) && (planRecurring || (target >= planStart && target <= planEnd))) restorePlanView(target);
      else await peekWeek(target);
      setSelectedDates(new Set());
      return;
    }
    setWeekStart(target);
    setSelectedDates(new Set());
  }

  function beginNativeDrag(event: DragEvent, payload: RosterDragPayload, label: string) {
    if (!interactionAllowed) {
      event.preventDefault();
      return;
    }
    dragDropHandledRef.current = false;
    activeDragPayloadRef.current = payload;
    setDraggingAssignment(Boolean(payload.sourceKey));
    const encoded = encodeRosterDragPayload(payload);
    event.dataTransfer.setData("application/x-dropx-roster", encoded);
    event.dataTransfer.setData("text/plain", encoded);
    event.dataTransfer.effectAllowed = payload.sourceKey ? "move" : "copy";
    setDraggingLabel(label);
  }

  function finishNativeDrag() {
    const payload = activeDragPayloadRef.current;
    if (payload?.sourceKey && !dragDropHandledRef.current) removeAssignmentAtKey(payload.sourceKey);
    activeDragPayloadRef.current = null;
    dragDropHandledRef.current = false;
    setDraggingAssignment(false);
    setDraggingLabel(null);
    setDropTargetKey(null);
  }

  function decodeDrop(event: DragEvent) {
    return decodeRosterDragPayload(event.dataTransfer.getData("application/x-dropx-roster") || event.dataTransfer.getData("text/plain"));
  }

  function beginPointerDrag(event: ReactPointerEvent, payload: RosterDragPayload, label: string) {
    if (event.pointerType === "mouse" || !interactionAllowed) return;
    if (!(event.target as Element).closest("[data-roster-drag-handle]")) return;
    const state = { pointerId: event.pointerId, payload, label, startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY, active: false };
    activeDragPayloadRef.current = payload;
    dragDropHandledRef.current = false;
    pointerDragRef.current = state;
    setPointerDrag(state);
  }

  useEffect(() => {
    if (!pointerDrag) return;
    const handleMove = (event: PointerEvent) => {
      const current = pointerDragRef.current;
      if (!current || event.pointerId !== current.pointerId) return;
      const active = current.active || Math.hypot(event.clientX - current.startX, event.clientY - current.startY) > 7;
      const next = { ...current, x: event.clientX, y: event.clientY, active };
      pointerDragRef.current = next;
      if (!current.active && active) {
        setPointerDrag(next);
        if (current.payload.sourceKey) setDraggingAssignment(true);
      }
      if (!active) return;
      event.preventDefault();
      suppressClickRef.current = true;
      if (dragGhostRef.current) {
        dragGhostRef.current.style.left = `${event.clientX}px`;
        dragGhostRef.current.style.top = `${event.clientY}px`;
      }
      const target = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-roster-drop-key]");
      setDropTargetKey(target?.dataset.rosterDropKey ?? null);
    };
    const finish = (event: PointerEvent, cancelled = false) => {
      const current = pointerDragRef.current;
      if (!current || event.pointerId !== current.pointerId) return;
      if (current.active && !cancelled) {
        event.preventDefault();
        const target = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-roster-drop-key]");
        const person = people.find((candidate) => personKey(candidate) === target?.dataset.rosterPersonKey);
        const date = target?.dataset.rosterDate;
        if (person && date) void dropPayload(person, date, current.payload);
        else if (current.payload.sourceKey) removeAssignmentAtKey(current.payload.sourceKey);
      }
      pointerDragRef.current = null;
      setPointerDrag(null);
      setDropTargetKey(null);
      setDraggingAssignment(false);
      activeDragPayloadRef.current = null;
      if (current.active) window.setTimeout(() => { suppressClickRef.current = false; }, 0);
    };
    const handleUp = (event: PointerEvent) => finish(event);
    const handleCancel = (event: PointerEvent) => finish(event, true);
    document.addEventListener("pointermove", handleMove, { passive: false });
    document.addEventListener("pointerup", handleUp, { passive: false });
    document.addEventListener("pointercancel", handleCancel, { passive: false });
    return () => {
      document.removeEventListener("pointermove", handleMove);
      document.removeEventListener("pointerup", handleUp);
      document.removeEventListener("pointercancel", handleCancel);
    };
  }, [dropPayload, people, pointerDrag, removeAssignmentAtKey]);

  const allVisibleSelected = visiblePeople.length > 0 && visiblePeople.every((person) => selectedPeople.has(personKey(person)));
  const dockInstruction = interactionAllowed
    ? editingEnabled
      ? "Select a shift, click cells to assign, or drag between people and days."
      : pendingRecall
        ? "Pending approval — use Recall & edit to change this station roster."
        : "Click a cell to open an editable dated draft for this station."
    : "View only for your current access.";
  const status = editingEnabled && !plan ? "draft" : plan?.status ?? "blank";
  const templateHref = `/rostering/template?station=${encodeURIComponent(stationId)}${activePlanId ? `&plan=${encodeURIComponent(activePlanId)}` : ""}`;
  // Excel follows the same gate as the grid: only once an editable draft is open.
  const canUseExcel = editingEnabled && Boolean(activePlanId);
  const heroDetail = isRecurring
    ? `Effective ${fullDateLabel(plan?.effectiveFrom ?? plan?.periodStart ?? blankPeriodStart)} · v${plan?.revisionNo ?? 1} · repeats until replaced`
    : plan
      ? `Dated ${fullDateLabel(templateStart)} → ${fullDateLabel(livePeriodEnd)} · v${plan.revisionNo} · only these dates change`
      : "Start editing to prepare a dated Monday–Sunday roster for this station.";

  return <section className={`${styles.workspace}${draggingLabel || pointerDrag?.active ? ` ${styles.isDragging}` : ""}`}>
    <header className={styles.hero}>
      <div>
        <span>{status === "approved" ? "Current approved roster" : status === "blank" ? "No roster configured" : status === "pending_approval" ? "Awaiting approval" : "Roster change in progress"}</span>
        <h2>{stationCode} · {isRecurring ? "Monday to Sunday pattern" : "Dated roster"}</h2>
        <p>{heroDetail}</p>
      </div>
      <div className={styles.heroActions}>
        {canStart && !editingEnabled && !viewingPastWeek ? (
          <button className="button primary compact" type="button" onClick={() => void ensureEditing()} disabled={isPreparing}>
            <PencilLine size={14} />
            {isPreparing ? (pendingRecall ? "Recalling…" : "Preparing…") : pendingRecall ? "Recall & edit" : plan ? "Edit roster" : "Start roster"}
          </button>
        ) : null}
        {viewingPastWeek ? <span className={styles.status}>Past week · view only</span> : null}
        <div className={styles.stats}>
          <span><UsersRound size={15} /><strong>{people.length}</strong><small>active people</small></span>
          <span><CalendarDays size={15} /><strong>{submissionCoverage.ready}</strong><small>days assigned</small></span>
          <em className={`${styles.status} ${styles[String(status).replaceAll("_", "")] ?? ""}`}>{status.replaceAll("_", " ")}</em>
        </div>
      </div>
    </header>

    <div className={styles.toolbar}>
      <div className={styles.weekNavigation}>
        {weekStart > minWeekStart ? <button type="button" aria-label="Previous week" onClick={() => void moveWeekBack()} disabled={isPreparing || isLoadingWeek}><ChevronLeft size={16} /></button> : null}
        <span><CalendarDays size={15} /><strong>{dateLabel(dates[0] ?? weekStart)}</strong> to <strong>{dateLabel(dates[dates.length - 1] ?? dates[0] ?? weekStart)}</strong>{viewingPastWeek ? <small> · view only</small> : null}</span>
        <button type="button" aria-label="Next week" onClick={() => void moveWeekForward()} disabled={isPreparing || isLoadingWeek || (isRecurring || editingEnabled ? weekStart >= maxWeekStart : moveIsoDate(weekStart, 7) > maxWeekStart)}><ChevronRight size={16} /></button>
      </div>
      <label className={styles.search}><Search size={14} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search person, ID or designation" /></label>
      <select aria-label="People type" value={workerType} onChange={(event) => setWorkerType(event.target.value)}><option value="all">Employees & contractors</option><option value="employee">Employees</option><option value="contractor">Independent contractors</option></select>
    </div>

    <div className={styles.shiftDock} aria-label="Shift assignment tools">
      <div className={styles.dockIntro}><Clock3 size={17} /><span><strong>Assignment dock</strong><small>{dockInstruction}</small></span></div>
      <div className={styles.shiftScroll}>
        {shifts.length ? null : <span>No active shifts are available to assign.</span>}
        {shifts.map((shift) => {
          const tool = { kind: "shift" as const, shiftId: shift.id };
          return <button key={shift.id} type="button" draggable={interactionAllowed} aria-label={`${shift.code} ${compactTime(shift.startTime)}–${compactTime(shift.endTime)}`} aria-pressed={activeTool?.kind === "shift" && activeTool.shiftId === shift.id} onDragStart={(event) => beginNativeDrag(event, { tool }, shift.code)} onDragEnd={finishNativeDrag} onPointerDown={(event) => beginPointerDrag(event, { tool }, shift.code)} onClick={() => { if (!suppressClickRef.current) setActiveTool(tool); }} className={`${styles.shiftChip}${activeTool?.kind === "shift" && activeTool.shiftId === shift.id ? ` ${styles.active}` : ""}`} style={{ "--shift-color": shift.color || "#cb4b65" } as CSSProperties}><span className={styles.dragGrip} data-roster-drag-handle aria-hidden="true"><GripVertical size={12} /></span><span>{shift.code}</span><small>{compactTime(shift.startTime)}–{compactTime(shift.endTime)}</small></button>;
        })}
        <button type="button" draggable={interactionAllowed} aria-pressed={activeTool?.kind === "weekly_off"} onDragStart={(event) => beginNativeDrag(event, { tool: { kind: "weekly_off" } }, "Week Off")} onDragEnd={finishNativeDrag} onPointerDown={(event) => beginPointerDrag(event, { tool: { kind: "weekly_off" } }, "Week Off")} onClick={() => { if (!suppressClickRef.current) setActiveTool({ kind: "weekly_off" }); }} className={`${styles.shiftChip} ${styles.off}${activeTool?.kind === "weekly_off" ? ` ${styles.active}` : ""}`}><span className={styles.dragGrip} data-roster-drag-handle aria-hidden="true"><GripVertical size={12} /></span><span>Week Off</span><small>No shift</small></button>
        <button type="button" draggable={interactionAllowed} aria-pressed={activeTool?.kind === "clear"} onDragStart={(event) => beginNativeDrag(event, { tool: { kind: "clear" } }, "Remove")} onDragEnd={finishNativeDrag} onPointerDown={(event) => beginPointerDrag(event, { tool: { kind: "clear" } }, "Remove")} onClick={() => { if (!suppressClickRef.current) setActiveTool({ kind: "clear" }); }} className={`${styles.shiftChip} ${styles.clear}${activeTool?.kind === "clear" ? ` ${styles.active}` : ""}`}><span className={styles.dragGrip} data-roster-drag-handle aria-hidden="true"><GripVertical size={12} /></span><Eraser size={14} /><span>Remove</span></button>
      </div>
    </div>

    {editingEnabled ? <div className={styles.bulkBar}><span><UsersRound size={15} /><strong>{selectedPeople.size}</strong> people · <strong>{selectedDates.size}</strong> days</span><span className={styles.activeTool}>Applying: <strong>{activeShift?.code ?? (activeTool?.kind === "weekly_off" ? "Week Off" : activeTool?.kind === "clear" ? "Remove" : "Select a shift")}</strong></span><button type="button" className="button secondary small" onClick={() => void fillDefaultShifts()}>Fill default shifts</button><button type="button" className="button secondary small" onClick={() => void applyBulk()}>Apply to selected</button><button type="button" className="button primary small" onClick={save} disabled={!dirtyKeys.size || isSaving}>{isSaving ? "Saving…" : `Save ${dirtyKeys.size || ""} changes`}</button></div> : null}
    {message ? <div className={`message-panel ${message.tone === "error" ? "error" : "success"}`} role="status">{message.text}</div> : null}

    <div className={`${styles.calendarWrap}${isLoadingWeek ? ` ${styles.calendarLoading}` : ""}`} aria-busy={isLoadingWeek || undefined}>
      <ReportTable className={styles.calendar}>
        <thead><tr><th className={styles.personColumn}><label><input type="checkbox" checked={allVisibleSelected} onChange={() => setSelectedPeople(allVisibleSelected ? new Set() : new Set(visiblePeople.map(personKey)))} /> Person</label></th>{dates.map((date) => {
          const dayCoverage = coverage.get(date);
          const holiday = holidayByDate.get(date);
          return <th key={date} className={holiday ? styles.holiday : ""}><label><input type="checkbox" checked={selectedDates.has(date)} onChange={() => setSelectedDates((current) => { const next = new Set(current); if (next.has(date)) next.delete(date); else next.add(date); return next; })} /><span>{dayLabel(date)}<strong>{dateLabel(date)}</strong>{holiday ? <small title={holiday.name}>{holiday.name}</small> : null}</span></label><div className={styles.coverage}><span>{dayCoverage?.working ?? 0} on</span><span>{dayCoverage?.weeklyOff ?? 0} off</span><span className={(dayCoverage?.unassigned ?? 0) ? styles.warning : ""}>{dayCoverage?.unassigned ?? 0} open</span></div></th>;
        })}</tr></thead>
        <tbody>{visiblePeople.length ? visiblePeople.map((person) => <tr key={personKey(person)}><th className={styles.personColumn}><label><input type="checkbox" checked={selectedPeople.has(personKey(person))} onChange={() => setSelectedPeople((current) => { const next = new Set(current); if (next.has(personKey(person))) next.delete(personKey(person)); else next.add(personKey(person)); return next; })} /><span><strong>{person.name}</strong><small>{person.code} · {person.designation || (person.workerType === "employee" ? "Employee" : "Contractor")}</small><em>{person.workerType === "employee" ? "Employee" : "Independent contractor"}</em>{person.lastWorkingDate ? <em>Last day {lastWorkingDayLabel(person.lastWorkingDate)}</em> : null}</span></label></th>{dates.map((date) => {
          const assignmentDate = isRecurring ? recurringTemplateDate(templateStart, date) : date;
          const key = cellKey(person, assignmentDate);
          const afterLastDay = isAfterLastWorkingDay(date, person.lastWorkingDate);
          // A repeating pattern simply stops at the last working day. A dated shift saved
          // past it stays visible so it can be removed.
          const assignment = afterLastDay && isRecurring ? undefined : assignments.get(key);
          const shift = assignment?.shiftId ? shiftById.get(assignment.shiftId) : null;
          const assignmentPayload = assignment ? rosterAssignmentToDragPayload(assignment, key) : null;
          const assignmentLabel = assignment?.dayType === "weekly_off" ? "Week Off" : shift?.code ?? "Assignment";
          const pickerOpen = cellPicker?.person.id === person.id && cellPicker.person.workerType === person.workerType && cellPicker.date === date;
          const reason = lastDayReason(person, date) ?? lockReason(date, activeTool ? { tool: activeTool } : null, assignment);
          const lockedText = afterLastDay ? "After last day" : "Locked";
          const cellLabel = reason ?? (assignment ? `${assignmentLabel} for ${person.name} on ${dateLabel(date)}. Drag to move or click to change.` : `Assign ${activeShift?.code ?? "selected shift"} to ${person.name} on ${dateLabel(date)}`);
          return <td key={date} data-roster-drop-key={key} data-roster-person-key={personKey(person)} data-roster-date={date} className={`${holidayByDate.has(date) ? styles.holiday : ""} ${dirtyKeys.has(key) ? styles.dirty : ""} ${dropTargetKey === key ? styles.dropTarget : ""} ${pickerOpen ? styles.pickerOpen : ""} ${reason ? styles.locked : ""}`} onDragEnter={(event) => { if (interactionAllowed) { event.preventDefault(); setDropTargetKey(key); } }} onDragOver={(event) => { if (interactionAllowed) { event.preventDefault(); event.dataTransfer.dropEffect = event.dataTransfer.effectAllowed === "move" ? "move" : "copy"; setDropTargetKey(key); } }} onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropTargetKey((current) => current === key ? null : current); }} onDrop={(event) => { event.preventDefault(); const payload = decodeDrop(event); setDraggingLabel(null); setDropTargetKey(null); void dropPayload(person, date, payload); }}>
            <button type="button" aria-label={cellLabel} title={reason ?? undefined} aria-haspopup={editingEnabled && Boolean(assignment) && !reason ? "dialog" : undefined} aria-expanded={pickerOpen || undefined} disabled={!interactionAllowed} draggable={interactionAllowed && !reason && Boolean(assignmentPayload)} onDragStart={(event) => { if (assignmentPayload && !reason) beginNativeDrag(event, assignmentPayload, assignmentLabel); else event.preventDefault(); }} onDragEnd={finishNativeDrag} onPointerDown={(event) => { if (assignmentPayload && !reason) beginPointerDrag(event, assignmentPayload, assignmentLabel); }} onClick={(event) => void handleCellClick(person, date, assignment, event)} onContextMenu={(event) => handleCellContextMenu(person, date, event)} className={`${styles.cell} ${assignment?.dayType === "weekly_off" ? styles.cellOff : shift ? styles.working : styles.emptyCell}${pickerOpen ? ` ${styles.pickerOpen}` : ""}${reason ? ` ${styles.lockedCell}` : ""}`} style={shift ? { "--shift-color": shift.color || "#cb4b65" } as CSSProperties : undefined}>{assignmentPayload && !reason ? <span className={styles.cellDragGrip} data-roster-drag-handle aria-hidden="true"><GripVertical size={11} /></span> : null}{assignment?.dayType === "weekly_off" ? <><strong>Week Off</strong><small>{reason ? lockedText : "Rest day"}</small></> : shift ? <><strong>{shift.code}</strong><small>{reason ? lockedText : `${compactTime(shift.startTime)}–${compactTime(shift.endTime)}`}</small></> : <><span>{reason ? "–" : "+"}</span><small>{reason ? lockedText : "Assign"}</small></>}</button>
          </td>;
        })}</tr>) : <tr><td colSpan={Math.max(2, dates.length + 1)} className={styles.empty}>{workerType === "employee" ? "No active employees are assigned to this station. Independent contractors are listed under Employees & contractors." : workerType === "contractor" ? "No active independent contractors are assigned to this station." : "No active people are assigned to this station."}</td></tr>}</tbody>
      </ReportTable>
    </div>

    <div className={styles.legend}><span><i className={styles.workingLegend} /> Working shift</span><span><i className={styles.offLegend} /> Week off</span><span><i className={styles.holidayLegend} /> Holiday</span><span><i className={styles.dirtyLegend} /> Unsaved change</span>{dirtyKeys.size ? <strong><Check size={13} /> Review and save {dirtyKeys.size} changes</strong> : editingEnabled ? <strong>No unsaved changes</strong> : <strong>Saved roster pattern</strong>}</div>
    {!dates.length ? <div className="message-panel" role="status"><strong>No days in this week view.</strong> {openDraftCancellable ? "Cancel the open draft to restore the approved roster, or move to a week inside the draft period." : "Move to another week in this month."}</div> : null}
    {openDraftCancellable ? <footer className={styles.approvalLine}><span><strong>{!editingEnabled ? "Open draft on this station" : dirtyKeys.size ? `Save ${dirtyKeys.size} change${dirtyKeys.size === 1 ? "" : "s"} first` : !submissionCoverage.ready ? "Add at least one assignment" : !routeReady ? "Approval setup required" : submissionCoverage.missing ? `${submissionCoverage.missing} cells remain unassigned` : approvalRequired ? "Ready to submit" : "Ready to apply"}</strong><small>{!editingEnabled ? "Cancel restores the approved roster. Use Edit / Recall to continue changing this draft." : dirtyKeys.size ? "Unsaved assignments cannot be submitted." : !submissionCoverage.ready ? "A blank draft is kept safely and will not replace the current roster." : submissionCoverage.missing ? `${submissionCoverage.ready} assignments are ready. Unassigned people remain blank.` : approvalSummary}</small></span><span className={styles.approvalActions}><button type="button" className="button secondary compact" onClick={cancelDraft} disabled={isSaving}>Cancel draft</button>{editingEnabled ? <button type="button" className="button primary compact" onClick={submit} disabled={Boolean(dirtyKeys.size || !submissionCoverage.ready || !routeReady || isSaving || viewingPastWeek)}>{approvalRequired ? <Send size={14} /> : <Check size={14} />} {approvalRequired ? "Send for approval" : "Apply roster"}</button> : null}</span></footer> : null}
    {canUseExcel ? <section className={styles.excelPanel} aria-label="Station Excel upload">
      <div className={styles.excelHead}>
        <span className={styles.excelIcon} aria-hidden="true"><Upload size={16} /></span>
        <div>
          <strong>Excel upload</strong>
          <small>{stationCode} · week or month · dated (non-recurring) only</small>
        </div>
        <span className={styles.excelBadge}>Draft only</span>
        <span className={styles.excelBadgeMuted}>Submit for approval after import</span>
      </div>

      <div className={styles.excelPeriod}>
        <div className={styles.excelPeriodToggle} role="group" aria-label="Upload period">
          <button type="button" className={bulkPeriodMode === "week" ? styles.excelPeriodActive : undefined} onClick={() => setBulkPeriodMode("week")}>Week</button>
          <button type="button" className={bulkPeriodMode === "month" ? styles.excelPeriodActive : undefined} onClick={() => setBulkPeriodMode("month")}>Month</button>
        </div>
        {bulkPeriodMode === "week" ? (
          <label className={styles.excelPeriodField}>
            <span>Week starting</span>
            <input
              type="date"
              value={bulkWeekMonday}
              min={minBulkWeekStart}
              onChange={(event) => {
                const monday = mondayOf(event.target.value || minBulkWeekStart);
                setBulkWeekStart(monday < minBulkWeekStart ? minBulkWeekStart : monday);
              }}
              disabled={isImporting}
            />
            <small>Mon {dateLabel(bulkWeekMonday)} → Sun {dateLabel(bulkWeekSunday)} · upcoming week only</small>
          </label>
        ) : (
          <label className={styles.excelPeriodField}>
            <span>Roster month</span>
            <input
              type="month"
              value={bulkRosterMonth}
              min={minBulkMonth}
              onChange={(event) => {
                const value = event.target.value || minBulkMonth;
                setBulkRosterMonth(value < minBulkMonth ? minBulkMonth : value);
              }}
              disabled={isImporting}
            />
            <small>Expands Mon–Sun across every day in {bulkRosterMonth} from today onward · this month or any upcoming month</small>
          </label>
        )}
      </div>

      <ol className={styles.excelSteps}>
        <li>
          <em>1</em>
          <div>
            <strong>Download template</strong>
            <small>Mon–Sun columns · WO for week off</small>
          </div>
          <a className="button secondary compact" download href={templateHref}><Download size={14} /> Download</a>
        </li>
        <li>
          <em>2</em>
          <div>
            <strong>Upload completed file</strong>
            <small>
              {editingEnabled && activePlanId
                ? (bulkPeriodMode === "week"
                  ? "Imports the selected week only into this dated draft"
                  : `Expands Mon–Sun across every day in ${bulkRosterMonth}`)
                : pendingRecall ? "Recall & edit first, then upload" : "Start or edit the roster first"}
            </small>
          </div>
          {editingEnabled && activePlanId ? (
            <form action={importWorkbook} encType="multipart/form-data" className={styles.excelImportForm}>
              <label className={styles.excelFile}>
                <input
                  name="workbook"
                  type="file"
                  accept=".csv,.xlsx,.xls"
                  required
                  disabled={isImporting}
                  onChange={(event) => setExcelFileName(event.target.files?.[0]?.name ?? null)}
                />
                <span>{excelFileName ?? "Choose file"}</span>
              </label>
              <button className="button primary compact" type="submit" disabled={isImporting}>
                {isImporting ? "Importing…" : `Import ${bulkPeriodMode}`}
              </button>
            </form>
          ) : (
            <button className="button secondary compact" type="button" onClick={() => void ensureEditing()} disabled={isPreparing || !canStart}>
              <PencilLine size={14} /> {pendingRecall ? "Recall & edit" : "Edit roster"}
            </button>
          )}
        </li>
      </ol>
    </section> : null}
    <OpsRosterDecisionHistory weekStart={weekStart} decisions={decisions} people={[...people, ...historyPeople]} shifts={shifts} />
    {pointerDrag?.active ? <div ref={dragGhostRef} className={styles.dragGhost} style={{ left: pointerDrag.x, top: pointerDrag.y }} aria-hidden="true"><GripVertical size={13} /> {pointerDrag.label}</div> : null}
    {cellPicker ? <><button type="button" className={styles.pickerBackdrop} aria-label="Close shift picker" onClick={() => setCellPicker(null)} /><div className={styles.picker} role="dialog" aria-label={`Change shift for ${cellPicker.person.name} on ${dateLabel(cellPicker.date)}`} style={{ top: cellPicker.top, left: cellPicker.left }}><header className={styles.pickerHead}><strong>{cellPicker.person.name}</strong><small>{dayLabel(cellPicker.date)} · {dateLabel(cellPicker.date)}</small></header><div className={styles.pickerList}>{shifts.map((shift) => <button key={shift.id} type="button" className={styles.pickerOption} style={{ "--shift-color": shift.color || "#cb4b65" } as CSSProperties} onClick={() => applyPickerTool({ kind: "shift", shiftId: shift.id })}><span className={styles.pickerSwatch} aria-hidden="true" /><span className={styles.pickerOptionContent}><strong>{shift.code}</strong><small>{compactTime(shift.startTime)} – {compactTime(shift.endTime)}</small></span></button>)}<button type="button" className={`${styles.pickerOption} ${styles.off}`} onClick={() => applyPickerTool({ kind: "weekly_off" })}><span className={styles.pickerSwatch} aria-hidden="true" /><span className={styles.pickerOptionContent}><strong>Week Off</strong><small>Rest day</small></span></button><button type="button" className={`${styles.pickerOption} ${styles.clear}`} onClick={() => applyPickerTool({ kind: "clear" })}><Eraser size={14} aria-hidden="true" /><span className={styles.pickerOptionContent}><strong>Remove</strong><small>Clear this assignment</small></span></button></div></div></> : null}
    {(draggingLabel || pointerDrag?.active) && draggingAssignment ? <div className={styles.removeHint} role="status">Drag outside the grid to remove this assignment</div> : null}
    <span className="sr-only" aria-live="polite">{draggingLabel || pointerDrag?.active ? `${draggingAssignment ? "Moving" : "Assigning"} ${draggingLabel ?? pointerDrag?.label}.` : ""}</span>
  </section>;
}
