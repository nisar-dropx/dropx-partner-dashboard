import { explainRejections } from "@/lib/ops-pulse/lsc-clarifications";
import {selectedLossPeriods, matchesLossPeriod, lossPeriodFacets} from "./loss-period-filters";
import { assertLossPeriodOpen, loadLossPeriodClosures } from "./loss-period-close";
import {
  recoveryDetailsUpdated,
  finalRecoverySummary,
  isRedisputeSummaryCase,
} from "./loss-final-summary";
import {
  mayActivateRedispute,
  mayMarkAlreadyRecovered,
  hasFinalLossOutcome,
  mayViewRedisputeBreakdown,
} from "./loss-recovery-controls";
import "server-only";
import {
  getAuthorization,
  hasPermission,
  type AuthorizationContext,
} from "@/lib/authorization";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { readAllRows } from "@/lib/supabase-pagination";
import {
  lossClusterScope,
  lossContext,
  lossSchemaReady,
  nlStationScope,
  type NlFilters,
} from "./nl-loss";
import {
  casePhase,
  disputeGate,
  requestSent,
  windowSummary,
  WINDOW_STAGES,
  type DisputeRequest,
  type LiveWindow,
  type PhaseKey,
} from "./nl-dispute-policy";
import { type NlCase, type Recovery, isRecoverable } from "./nl-loss-policy";
import { lossFilterValues, lossFilterValue, lossFilterMatches, sortLossRows } from "./loss-list-controls";

export type LiveCase = NlCase & {
  recoverable: boolean;
  source_status: string | null;
  request: DisputeRequest | null;
};

function storedWindow(value: unknown): LiveWindow {
  const window: LiveWindow = {};
  if (value && typeof value === "object")
    for (const stage of WINDOW_STAGES) {
      const date = (value as Record<string, unknown>)[stage];
      if (typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date))
        window[stage] = date;
    }
  return window;
}

type LiveMeta = {
  month: string;
  data_source?: string;
  case_key: string;
  station_code: string;
  amount: number | null;
  source_status: string | null;
  status: string | null;
  stage: string | null;
  reason: string | null;
  last_seen_at: string;
};

/**
 * The month Cloak is still deciding. Stations see every case in their scope — not
 * only final recoverable ones — with where it stands in the dispute window.
 */
export async function loadNlLive(auth: AuthorizationContext, filters: NlFilters, stageView: "initial" | "final" | "all" = "all") {
  if (!supabaseAdmin) throw Error("Database unavailable.");
  const ready = await lossSchemaReady();
  const { company, stations, clusterOptions } = await lossClusterScope(auth);
  const codes = stations.map((s) => s.source_code);
  const db = supabaseAdmin;
  const [meta, source, runResult, recoveryContext, closures] = await Promise.all([
    ready
      ? readAllRows(
          db
            .from("nl_loss_month_cases")
            .select(
              "month,case_key,station_code,amount,source_status,data_source,status:details->>case_status,stage:details->extra->>current_sla_stage,reason:details->>category,last_seen_at",
            )
            .eq("company_id", company)
            .eq("report", "nl")
            .eq("source_present", true)
            .in("station_code", codes.length ? codes : ["__NONE__"])
            .order("month")
            .order("case_key"),
        )
      : { data: [], error: null },
    ready
      ? db
          .from("nl_loss_sources")
          .select("live_window,live_window_checked_at")
          .eq("company_id", company)
          .maybeSingle()
      : { data: null, error: null },
    db
      .from("loss_report_runs")
      .select("checked_at,finished_at")
      .eq("report", "nl")
      .eq("status", "completed")
      .order("started_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    lossContext(company, "nl"),
    loadLossPeriodClosures(company, "nl", codes),
  ]);
  if (meta.error || source.error)
    throw Error("Live Cloak cases could not be loaded. Please retry.");
  const inStage = (status: string | null, caseStatus?: string | null, stage?: string | null) => {
    const final = hasFinalLossOutcome(isRecoverable(status, recoveryContext.settings?.recoverable_statuses ?? []), status, caseStatus, stage);
    return stageView === "all" || (stageView === "final" ? final : !final);
  };
  const all = ((meta.data ?? []) as LiveMeta[]).filter(r => inStage(r.source_status, r.status, r.stage));
  const caseId=(r:{month:string;case_key:string})=>`${r.month}|${r.case_key}`;
  const responseWindows=stageView==='final'?await readAllRows(db.from('nl_case_response_windows')
    .select('month,case_key,enabled,workflow_status,recovery_month,recovery_cycle_month,version,final_note,outcome_on,followup_status,updated_at,updated_by_name,tt_reference,response_details')
    .eq('company_id',company).order('month').order('case_key')):{data:[],error:null};
  if(responseWindows.error)throw Error('Redispute outcomes could not be loaded. Retry.');
  await explainRejections(company, responseWindows.data || []);
  if((responseWindows.data||[]).some(w=>w.workflow_status==='lost'&&!w.recovery_cycle_month)){
    const targets=await db.rpc('nl_redispute_cycle_targets',{p_company:company});
    if(targets.error)throw Error('Open NL recovery periods could not be loaded. Retry.');
    const byCase=new Map<string,string>((targets.data||[]).map((w:{month:string;case_key:string;recovery_cycle_month:string})=>[caseId(w),w.recovery_cycle_month]));
    for(const w of responseWindows.data||[])if(w.workflow_status==='lost'&&!w.recovery_cycle_month)w.recovery_cycle_month=byCase.get(caseId(w))||null;
  }
  const redisputeByCase=new Map((responseWindows.data||[]).map(r=>[caseId(r),r]));
  const periodOf=(r:{month:string;case_key:string})=>redisputeByCase.get(caseId(r))?.recovery_cycle_month||r.month;
  const months = [...new Set(all.map(periodOf))].sort().reverse();
  const month=stageView === "final" ? selectedLossPeriods(filters.month, months) : filters.month&&months.includes(filters.month)?filters.month:(months[0]??null);
  const inPeriod=(r:{month:string;case_key:string})=>matchesLossPeriod(month,periodOf(r));
  const sourceMonths=[...new Set(all.filter(inPeriod).map(r=>r.month))];
  // Original source month remains the identifier for evidence and recovery plans.
  const latestLiveMonth=((meta.data??[]) as LiveMeta[]).filter(r=>r.data_source==='live').map(r=>r.month).sort().at(-1);
  const window=month===latestLiveMonth?storedWindow(source.data?.live_window):{};
  const requests=month?await readAllRows(db.from('nl_dispute_requests').select('*').eq('company_id',company)
    .in('month',sourceMonths.length?sourceMonths:['__NONE__']).order('month').order('case_key')):{data:[],error:null};
  if(requests.error)throw Error('Dispute requests could not be loaded.');
  const requestByCase=new Map((requests.data??[]).map(r=>[caseId(r),r as DisputeRequest]));
  const cluster = lossFilterValue(lossFilterValues(filters.cluster));
  const matchingStations = stations.filter(
    (s) => !cluster || s.clusterKeys.some((k: string) => lossFilterValues(cluster).includes(k)),
  );
  const allowed = new Set(matchingStations.map((s) => s.source_code));
  const station = lossFilterValue(lossFilterValues(filters.station));
  // Opens the case list on a status group: todo (waiting on station), amazon or decided.
  const phase = ["todo", "amazon", "decided", "recoverable", "nonrecoverable", "pending_updates", "updated", "redispute", "all"].includes(filters.phase ?? "")
    ? filters.phase!
    : "";
  const monthRows = all
    .filter(inPeriod)
    .map((r) => {
      const phase = redisputeByCase.get(caseId(r))?.workflow_status==='won'?'won':casePhase({
        case_status: r.status,
        nl_status: r.source_status,
        extra: { current_sla_stage: r.stage },
      }).key;
      // Station already sent this stage: treat as with Amazon until Cloak's hourly pull catches up.
      const sent =
        (phase === "action" || phase === "respond") &&
        requestSent(requestByCase.get(caseId(r)), r.stage);
      return { ...r, phase: sent ? ("amazon" as PhaseKey) : phase };
    });
  const reason = lossFilterValue(lossFilterValues(filters.reason));
  const stationClusters=new Map(stations.map(s=>[s.source_code,s.clusterKeys]));
  const facets=lossPeriodFacets(all.map(r=>({period:periodOf(r),station:r.station_code,reason:r.reason||"Unspecified",clusters:stationClusters.get(r.station_code)||[]})),{period:month,cluster,station,reason});
  const reasons=facets.reason;
  // Station totals ignore the phase filter so the overview always adds up; the case list applies it.
  const filtered = monthRows.filter(
    (r) =>
      allowed.has(r.station_code) &&
      lossFilterMatches(station, r.station_code) &&
      lossFilterMatches(reason, r.reason || "Unspecified"),
  );
  const finalPlans=stageView==='final' && month ? await readAllRows(db.from("nl_loss_recoveries").select("month,case_key,is_deleted,approval_status,outcome_code,recovery_details,source_amount,source_status,allocations,updated_at").eq("company_id",company).in("month",sourceMonths.length?sourceMonths:["__NONE__"]).order("month").order("case_key")) : {data:[],error:null};
  if(finalPlans.error) throw Error("Recovery update totals could not be loaded.");
  const finalPlanByKey=new Map((finalPlans.data||[]).map(p=>[caseId(p),p]));
  const tally = (rows: typeof filtered) => {
    const by = (keys: PhaseKey[]) => rows.filter((r) => keys.includes(r.phase));
    const sum = (list: typeof rows) =>
      list.reduce((v, r) => v + Number(r.amount || 0), 0);
    const mine = by(["action", "respond"]);
    return {
      ...finalRecoverySummary(rows.map(r=>({...r,recoverable:redisputeByCase.get(caseId(r))?.workflow_status!=='won'&&isRecoverable(r.source_status,recoveryContext.settings?.recoverable_statuses??[]),updated:recoveryDetailsUpdated(r,finalPlanByKey.get(caseId(r))),redispute:isRedisputeSummaryCase(redisputeByCase.get(caseId(r)))}))),
      count: rows.length,
      amount: sum(rows),
      pending: mine.length,
      pendingAmount: sum(mine),
      // A request the station already sent to the desk is no longer waiting on the station.
      unsent: mine.filter(
        (r) => !requestSent(requestByCase.get(caseId(r)), r.stage),
      ).length,
      withAmazon: by(["amazon"]).length,
      withAmazonAmount: sum(by(["amazon"])),
      saved: by(["won"]).length,
      savedAmount: sum(by(["won"])),
      recoverable: rows.filter(r => redisputeByCase.get(caseId(r))?.workflow_status!=='won' && isRecoverable(r.source_status, recoveryContext.settings?.recoverable_statuses ?? []) && hasFinalLossOutcome(true, r.source_status, r.status, r.stage)).length,
      recoverableAmount: sum(rows.filter(r => redisputeByCase.get(caseId(r))?.workflow_status!=='won' && isRecoverable(r.source_status, recoveryContext.settings?.recoverable_statuses ?? []) && hasFinalLossOutcome(true, r.source_status, r.status, r.stage))),
    };
  };
  const totals = matchingStations
    .map((s) => ({
      ...s,
      ...tally(filtered.filter((r) => r.station_code === s.source_code)),
    }))
    .filter((s) => s.count > 0)
    .sort((a, b) => b.pending - a.pending || b.amount - a.amount);
  let cases: LiveCase[] = [];
  // Final recovery needs case rows for all-station CSV download; Initial still loads per station.
  const wantedStations =
    station
      ? lossFilterValues(station).filter(code=>allowed.has(code))
      : stageView === "final"
        ? [...new Set(filtered.map((r) => r.station_code))]
        : [];
  if (wantedStations.length && month) {
    const rows = await readAllRows(
      db
        .from("nl_loss_month_cases")
        .select("*")
        .eq("company_id", company)
        .eq("report", "nl")
        .in("month", sourceMonths.length?sourceMonths:["__NONE__"])
        .in("station_code", wantedStations)
        .eq("source_present", true)
        .order("amount", { ascending: false })
        .order("month")
        .order("case_key"),
    );
    if (rows.error) throw Error("Live cases could not be loaded.");
    const plans = await readAllRows(db.from("nl_loss_recoveries").select("*").eq("company_id", company).in("month", sourceMonths.length?sourceMonths:["__NONE__"]).order("month").order("case_key"));
    if (plans.error) throw Error("Recovery plans could not be loaded.");
    const planByKey = new Map((plans.data ?? []).map(r => [caseId(r), r as Recovery]));
    cases = (rows.data ?? [])
      .filter(
        (r) => inPeriod(r) && allowed.has(r.station_code) && inStage(r.source_status, r.details?.case_status, r.details?.extra?.current_sla_stage) && lossFilterMatches(reason, r.details?.category || "Unspecified"),
      )
      .map((r) => ({
        ...r,
        period_closed: closures.some(c => c.station_code === r.station_code && (c.period === r.month || c.period === periodOf(r))),
        request: requestByCase.get(caseId(r)) ?? null,
        recovery: planByKey.get(caseId(r)) ?? null,
        redispute: redisputeByCase.get(caseId(r)) ?? null,
        recoverable: redisputeByCase.get(caseId(r))?.workflow_status!=='won' && isRecoverable(r.source_status, recoveryContext.settings?.recoverable_statuses ?? []) && hasFinalLossOutcome(true, r.source_status, r.details?.case_status, r.details?.extra?.current_sla_stage),
      })) as LiveCase[];
  }
  const inScope = new Set(filtered.map(caseId));
  return {
    closures,
    // Closing covers the selected period/stations, including cases hidden by reason/status.
    closureStations: matchingStations.filter(s => lossFilterMatches(station, s.source_code) && monthRows.some(r => r.station_code === s.source_code)).map(s => s.source_code),
    stageView,
    ready,
    month,
    latestMonth: months[0],
    months: months.filter(m=>facets.period.includes(m)).concat(facets.period.filter(m=>!months.includes(m))),
    window,
    windowCheckedAt: (source.data?.live_window_checked_at as string) ?? null,
    stage: windowSummary(window),
    cluster,
    clusterOptions: clusterOptions.filter(o=>facets.cluster.includes(o.value)),
    reason,
    reasons,
    phase,
    station,
    stations: stations.filter(s=>facets.station.includes(s.source_code)),
    overviewRows: filtered.map(r => ({ ...r, report: "nl", source_present: true,
      source_updated_at: r.last_seen_at, source_file: "", amount: Number(r.amount || 0),
      details: { case_status: r.status, category: r.reason, extra: { current_sla_stage: r.stage } },
      recovery: finalPlanByKey.get(caseId(r)) || null,
      redispute: redisputeByCase.get(caseId(r)) || null })) as NlCase[],
    totals: sortLossRows(totals, filters.sort),
    sort: filters.sort || "value_desc",
    outcomes: recoveryContext.outcomes,
    settings: recoveryContext.settings,
    canRecovered: !auth.readOnly && hasPermission(auth, "ops_losses", "edit") && mayMarkAlreadyRecovered(auth),
    origin: stageView==="final"&&mayViewRedisputeBreakdown(auth)?filters.origin:undefined,
    showRedisputeBreakdown: mayViewRedisputeBreakdown(auth),
    summary: tally(filtered),
    cases,
    deskQueue: (requests.data ?? []).filter(
      (r) => r.status === "submitted" && inScope.has(caseId(r)),
    ).length,
    checked: runResult.data?.checked_at || runResult.data?.finished_at || null,
    canDispute: !auth.readOnly && hasPermission(auth, "ops_losses", "edit"),
    // The Cloak desk files what stations send and can return a request for correction.
    canApprove: mayActivateRedispute(auth) && hasPermission(auth, "ops_losses", "edit"),
    canDesk: !auth.readOnly && hasPermission(auth, "ops_loss_master", "edit"),
  };
}
export type NlLiveView = Awaited<ReturnType<typeof loadNlLive>>;

/**
 * Scope + state checks shared by every dispute read and write.
 * station = raise/edit a request, desk = return it or mark it filed.
 */
export async function disputeContext(
  month: string,
  key: string,
  mode: "view" | "station" | "desk",
) {
  const auth = await getAuthorization();
  const page = mode === "desk" ? "ops_loss_master" : "ops_losses";
  if (
    !auth ||
    !hasPermission(auth, page, mode === "view" ? "access" : "edit") ||
    (mode !== "view" && auth.readOnly)
  )
    throw Error("Access denied.");
  if (
    !/^\d{4}-(0[1-9]|1[0-2])$/.test(month) ||
    !key ||
    key.length > 300 ||
    !supabaseAdmin ||
    !(await lossSchemaReady())
  )
    throw Error("Invalid dispute case.");
  const scope = await nlStationScope(auth);
  const [row, source] = await Promise.all([
    supabaseAdmin
      .from("nl_loss_month_cases")
      .select("case_key,station_code,amount,source_status,source_present,data_source,details")
      .eq("company_id", scope.company)
      .eq("report", "nl")
      .eq("month", month)
      .eq("case_key", key)
      .maybeSingle(),
    supabaseAdmin
      .from("nl_loss_sources")
      .select("live_window,recovery_policy")
      .eq("company_id", scope.company)
      .maybeSingle(),
  ]);
  const station = scope.stations.find(
    (s) => s.source_code === row.data?.station_code,
  );
  if (row.error || !row.data || !station)
    throw Error("Case is unavailable or outside your station access.");
  if (mode !== "view") await assertLossPeriodOpen(scope.company, month, row.data.case_key);
  const details = (row.data.details ?? {}) as NlCase["details"];
  const gate =
    row.data.source_present && row.data.data_source === "live"
      ? disputeGate(
          {
            case_status: details.case_status,
            nl_status: row.data.source_status,
            extra: details.extra,
          },
          storedWindow(source.data?.live_window),
        )
      : ({
          open: false,
          kind: null,
          deadline: null,
          reason: "This month is final in Cloak. Case response requires leadership activation.",
        } as const);
  return {
    auth,
    company: scope.company,
    station,
    caseKey: row.data.case_key as string,
    details,
    gate,
    policy: source.data?.recovery_policy as
      | { attachment_types: string[]; attachment_max_mb: number; attachment_max_count: number }
      | undefined,
  };
}
