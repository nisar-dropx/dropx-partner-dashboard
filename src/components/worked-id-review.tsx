"use client";
import { WorkedIdCaseHistory } from "./worked-id-case-history";
import { useEffect, useMemo, useRef, useState } from "react";
import { facetRows } from "@/lib/dependent-filters";
import { WorkedIdStationChange } from "./worked-id-station-change";
import { DailyIdUsageTable } from "./daily-id-usage-table";
import { SearchableSelect } from "./searchable-select";
import { FleetMultiSelect } from "./fleet-multi-select";
import { PeopleOwnershipRefresh } from "./people-ownership-refresh";
import { WorkedIdBulkPeriods } from "./worked-id-bulk-periods";
import {
  workedIdCounts,
  workedIdActivityTotals,
  workedIdMetrics,
  workedIdPaymentMetrics,
  workedIdPaymentLabels,
  updateWorkedIdPaymentShare,
  workedIdShareError,
} from "@/lib/worked-id-review";
import styles from "./worked-id-review.module.css";
import { workedIdRequest } from "@/lib/worked-id-request";
import { workedIdDayCost } from "@/lib/worked-id-day-cost";
import { WorkedIdProviderActivity } from "./worked-id-provider-activity";
import { WorkedIdPerformer } from "./worked-id-performer";
import { WorkedIdImport } from "./worked-id-import";
import { WorkedIdBulkPerformer } from "./worked-id-bulk-performer";
import { workedIdLockLabel } from "@/lib/worked-id-locks";
import { workedIdOwnerRemainder, workedIdDayReports, workedIdShareSelectionError, workedIdSourceLabel, workedIdReportSources, workedIdBulkOptions, workedIdSourceBlock, workedIdSourceOption, workedIdSourceKey, workedIdEmptySources } from '@/lib/worked-id-picker';
import { keepIncludedAttendance } from '@/lib/worked-id-attendance-adjustments';
import { workedIdLatestReports, workedIdReviewable, workedIdReviewStatuses, workedIdShowEvidence, workedIdBulkDays, workedIdReviewDays, workedIdStationMatch, workedIdStationHint, workedIdStationQueue, workedIdDayCount, workedIdMatchingDates, workedIdChecks, workedIdAdhocProcessed, workedIdPending as pending, workedIdDailyNeedsReview } from '@/lib/worked-id-history';
type Location = {
  id: string;
  station_code: string;
  station_name: string;
  region?: string | null;
  cluster: string;
  clusterKeys: string[];
};
type Draft = {
  row: any;
  enabled: boolean;
  decision: string;
  reason: string;
  shares: any[];
  buddySourceId: string;
  reportStation?: string;
  addingSource?: boolean;
  confirmPair?: boolean;
  attendanceChoices?: Record<string, string>;
};
function reportTotals(rows:any[]) {
  const days=workedIdReviewDays(rows).map(group=>group[0]).filter(row=>row.workReports?.length);
  return {dates:days.length,deliveries:days.reduce((sum,r)=>sum+r.workReports.reduce((n:number,w:any)=>n+w.deliveries,0),0)};
}
function fixedLabels(row:any) {
  return [...new Set<string>((row.fixedTerms||[]).map((t:any)=>t.name+(typeof t.rate==="number"?
    " · "+money(t.rate)+(t.code.endsWith("MONTH")?"/month":"/day"):"")))].join(" + ");
}
const money = (n: number) =>
  new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
  }).format(n);
const category = (r: any) =>
  r.crossStationReview ? "cross" : !r.hasStationDeliveryData
    ? "report"
    : !r.providerIds.length
      ? "unmapped"
      : "zero";
const reasons: Record<string, string> = {
  cross: "Cross-station review",
  report: "Station delivery report missing",
  unmapped: "No own ID mapped",
  zero: "No deliveries on own ID",
};
const status = (r: any) =>
  r.lockReason ? workedIdLockLabel(r.lockReason) : r.reviewElsewhere ? "Reviewed at " + r.reviewElsewhere : r.resolvedByAllocation ? "Assigned to actual worker" : r.training && r.training.status !== "cancelled"
    ? `Training · ${r.training.status}`
    : pending(r)
      ? "Needs review"
      : r.decision === "worked"
        ? "Worked using one or more other IDs"
        : r.decision === "confirmed_work" ? (r.reason?.startsWith("Other - Mark Present: ") ? "Other - Mark Present" : "Work confirmed · attendance counted") : r.decision === "not_worked"
          ? "Marked absent"
          : "Final update saved";
const updatedLabel = (r: any) => r.updatedAt
  ? `${r.updatedBy || "Recorded user"} · ${new Date(r.updatedAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })} IST`
  : "";
const sourceKey = workedIdSourceKey;
const choices = (a: string[]) =>
  [...new Set(a)].sort().map((value) => ({ value, label: value }));
const attendanceChoice = (d: Draft, p: any) => {
  const saved = d.row.attendanceAdjustments?.find((a: any) => a.id === p.id);
  const value = d.attendanceChoices?.[p.id] ?? (saved ? String(saved.delta) : '');
  return (d.decision === 'not_worked' ? ['-1', '0'] : ['0', '1']).includes(value) ? value : '';
};
export function WorkedIdReview({
  locations,
  initialMonth,
  managerOptions,
  canEdit,
  dailyUsage = false,
  ownerPunchCheck = false,
}: {
  locations: Location[];
  initialMonth: string;
  managerOptions: { value: string; label: string }[];
  canEdit: boolean;
  dailyUsage?: boolean;
  ownerPunchCheck?: boolean;
}) {
  const request = useRef(0),
    listAbort = useRef<AbortController | null>(null),
    payRequest = useRef(0),
    dialog = useRef<HTMLElement>(null);
  const [month, setMonth] = useState(initialMonth),
    [data, setData] = useState<any>(null),
    [loading, setLoading] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const [regions, setRegions] = useState<string[]>([]),
    [clusters, setClusters] = useState<string[]>([]),
    [stations, setStations] = useState<string[]>([]),
    [query, setQuery] = useState(""),
    [show, setShow] = useState(dailyUsage ? ownerPunchCheck ? "owner-punch" : "all" : "pending"),
    [includeMissingReports, setIncludeMissingReports] = useState(false),
    [caseType, setCaseType] = useState("all"),
    [view, setView] = useState("associate");
  const [importEditing,setImportEditing]=useState(false);
  const [workerEditors,setWorkerEditors]=useState<Record<string,boolean>>({});
  const workerEditing=Object.values(workerEditors).some(Boolean);
  const workerEditor=(key:string,open:boolean)=>setWorkerEditors(state=>!!state[key]===open?state:{...state,[key]:open});
  const [bulkSourceId,setBulkSourceId]=useState("");
  const [bulkKeys,setBulkKeys]=useState<string[]>([]);
  const [gapView, setGapView] = useState("punch_without_delivery");
  const visibilityOnly = false;
  const crossView = !dailyUsage && gapView === "cross_station";
  const deliveryReview = !dailyUsage && !crossView && gapView !== "punch_without_delivery";
  const bulkEnabled = !dailyUsage && show !== "readonly" && view !== "bulk" && ["punch_without_delivery","delivery_without_punch"].includes(gapView);
  const reviewScope = dailyUsage ? "daily" : crossView || gapView === "punch_without_delivery" ? "exceptions" : gapView;
  const [visibilityRows, setVisibilityRows] = useState<any[]>([]);
  const [drafts, setDrafts] = useState<Draft[]>([]),
    [saving, setSaving] = useState(false),
    [pay, setPay] = useState<any>(null),
    [payError, setPayError] = useState(""),
    [bulkDecision, setBulkDecision] = useState("worked"),
    [bulkReason, setBulkReason] = useState("");
  const [evidence, setEvidence] = useState<any[]>([]),
    [evidenceReady, setEvidenceReady] = useState(false);
  const [validatedSignature, setValidatedSignature] = useState("");
  const [affectedCount, setAffectedCount] = useState(0);
  const allIds = locations.map((l) => l.id).join(",");
  async function load() {
    const id = ++request.current;
    listAbort.current?.abort();
    const controller=new AbortController();listAbort.current=controller;
    setLoading(true);
    setError("");
    try {
      if (!allIds) {
        setData({ rows: [], sources: [] });
        return;
      }
      const body = await workedIdRequest(
          `/api/provider-mapping/worked-id-review?${new URLSearchParams({ stations: allIds, month, scope: reviewScope })}`,
          { cache: "no-store", signal:controller.signal },
        );
      if (id !== request.current) return;

      setData(body);
    } catch (e) {
      if (id === request.current) {
        setError(e instanceof Error ? e.message : "Could not load cases.");
        setData(null);
      }
    } finally {
      if (id === request.current) setLoading(false);
    }
  }
  useEffect(() => {
    setData(null);
    setDrafts([]);
    setVisibilityRows([]);
    setBulkKeys([]);
    void load();
    return ()=>{request.current++;listAbort.current?.abort();};
  }, [month, allIds, gapView]);
  useEffect(()=>{
    if (dailyUsage || drafts.length || saving || importEditing || bulkKeys.length) return;
    const refresh=()=>{if(document.visibilityState==="visible")void load();};
    window.addEventListener("focus",refresh);
    return ()=>window.removeEventListener("focus",refresh);
  },[dailyUsage,gapView,month,allIds,drafts.length,saving,importEditing,bulkKeys.length]);
  const currentLocations = new Map(
    locations.map((location) => [location.id, location]),
  );
  const currentRow = (row: any) => ({
    ...row,
    cluster:
      currentLocations.get(row.stationId)?.cluster ?? "Not mapped in People",
  });
  const statusOptions = dailyUsage
    ? [
        { value: "gaps", label: "Attendance / delivery gaps" },
        { value: "owner-punch", label: "Owner absence with punch" },
        { value: "checks", label: "Attendance and payment checks" },
        { value: "locked", label: "Payment locked" },
        { value: "readonly", label: "Non-delivery roles · view only" },
        { value: "reviewed", label: "Work reviewed" },
        { value: "evidence", label: "Daily evidence available" },
        { value: "none", label: "No daily evidence" },
      ]
    : [
        {
          value: "pending",
          label:
            view === "bulk" ? "Needs period review" : "Needs review / approval",
        },
        {
          value: "reviewed",
          label: view === "bulk" ? "No day-count shortfall" : "Final updates",
        },
      ];
  const reviewFacets = useMemo(() => {
    const locationById = new Map(locations.map((l) => [l.id, l]));
    const items: any[] =
      view === "bulk" ? data?.bulkPeriods || [] : data?.rows || [];
    return facetRows<any, "region" | "cluster" | "station" | "status">(
      items,
      {
        region: {
          selected: regions,
          values: (r) => locationById.get(r.stationId)?.region || "Unassigned",
        },
        cluster: {
          selected: clusters,
          values: (r) => locationById.get(r.stationId)?.clusterKeys || [],
        },
        station: { selected: stations, values: (r) => r.stationId },
        status: {
          selected: visibilityOnly || show === "all" ? [] : [show],
          values: (r) =>
            view === "bulk"
              ? r.needsReview
                ? "pending"
                : "reviewed"
              : !dailyUsage
                ? workedIdReviewStatuses(r)
                : [
                    ...(r.excludedWithPunch ? ["owner-punch"] : []),
                    ...(workedIdChecks(r).length ? ["checks"] : []),
                    ...(r.paymentLocked ? ["locked"] : []),
                    ...(r.canAllocate === false ? ["readonly"] : []),
                    ...(((!pending(r) && (!workedIdAdhocProcessed(r) || r.version)) || r.ownerExcluded)
                      ? ["reviewed"]
                      : []),
                    ...(r.punches || r.ownDeliveries ? ["evidence"] : ["none"]),
                    ...(workedIdDailyNeedsReview(r)
                      ? ["gaps"]
                      : []),
                  ],
        },
      },
      (r) =>
        (dailyUsage || view === "bulk" || workedIdStationQueue(r,crossView)) &&
        (dailyUsage || view === "bulk" || workedIdShowEvidence(r,includeMissingReports)) &&
        `${r.name} ${r.dropxId} ${(r.providerIds || []).join(" ")} ${(r.usages || []).map((u: any) => `${u.providerId} ${u.providerName} ${u.ownerName}`).join(" ")} ${r.stationCode} ${r.date || ""}`
          .toLowerCase()
          .includes(query.trim().toLowerCase()),
    );
  }, [
    locations,
    data,
    view,
    dailyUsage,
    regions,
    clusters,
    stations,
    show,
    query,
    visibilityOnly,
    crossView,
    includeMissingReports,
  ]);
  const scope = new Set(
    locations
      .filter(
        (l) =>
          (!regions.length || regions.includes(l.region || "Unassigned")) &&
          (!clusters.length ||
            l.clusterKeys.some((k) => clusters.includes(k))) &&
          (!stations.length || stations.includes(l.id)),
      )
      .map((l) => l.id),
  );
  const latestReports = workedIdLatestReports(data?.reportDates || [], scope);
  const statusRows = useMemo(
    () => reviewFacets.rows.map(currentRow),
    [reviewFacets],
  );
  const rows = useMemo(
    () =>
      statusRows.filter(
        (r: any) =>
          visibilityOnly || caseType === "all" ||
          (caseType === "training"
            ? r.training?.status === "pending"
            : category(r) === caseType),
      ),
    [statusRows, caseType, visibilityOnly],
  );
  const groups = useMemo(() => {
    const grouped = new Map<string, any[]>();
    for (const r of rows) {
      const list = grouped.get(r.workerId) || [];
      list.push(r);
      grouped.set(r.workerId, list);
    }
    return [...grouped]
      .map(([id, rows]) => ({ id, rows }))
      .sort((a, b) => a.rows[0].name.localeCompare(b.rows[0].name));
  }, [rows]);
  const bulkScoped = (data?.bulkPeriods || [])
    .map(currentRow)
    .filter(
      (p: any) =>
        scope.has(p.stationId) &&
        `${p.name} ${p.dropxId} ${p.providerIds.join(" ")} ${p.stationCode} ${p.effective_from} ${p.effective_to}`
          .toLowerCase()
          .includes(query.toLowerCase()),
    );
  const bulkRows = reviewFacets.rows.filter(
    (p: any) =>
      show === "all" || (show === "pending" ? p.needsReview : !p.needsReview),
  );
  const current = drafts[0]?.row;
  const [chosenSite,setChosenSite]=useState<Record<string,string>>({});
  const dayGroups=useMemo(()=>workedIdReviewDays(rows),[rows]);
  const bulkRowsForEdit=useMemo(()=>bulkEnabled ? workedIdBulkDays(dayGroups, data?.rows) : [],[bulkEnabled,dayGroups,data]);
  const eligibleKeys=useMemo(()=>new Set(bulkRowsForEdit.map(r=>r.key)),[bulkRowsForEdit]);
  function bulkCheckbox(label:string, list:any[]) {
    const keys=list.map(r=>r.key).filter(key=>eligibleKeys.has(key));
    return <input aria-label={label} type="checkbox" disabled={saving || !keys.length}
      checked={!!keys.length && keys.every(key=>bulkKeys.includes(key))}
      onChange={e=>{const checked=e.target.checked;setBulkKeys(old=>checked?[...new Set([...old,...keys])]:old.filter(k=>!keys.includes(k)));}}/>;
  }
  const reviewDays=workedIdReviewDays(drafts.map(d=>d.row));
  const reviewChoice=new Map(reviewDays.map(sites=>{
    const date=sites[0].date;
    const chosen=sites.find(r=>drafts.some(d=>d.enabled&&d.row===r)) ||
      sites.find(r=>r.stationId===chosenSite[date]) ||
      sites.find(r=>r.version&&!r.reviewElsewhere) ||
      sites.find(workedIdStationMatch) || (sites.length===1?sites[0]:undefined);
    return [date,{sites,chosen,visible:chosen||sites[0]}] as const;
  }));
  const matching=crossView?workedIdMatchingDates(drafts):[];
  const additional=matching.filter((d,i)=>d.enabled&&!drafts[i].enabled&&!chosenSite[d.row.date]);
  const dayEvidence=reviewDays.map(day=>day[0]);
  const punchSummary=[...new Set<string>(dayEvidence.flatMap(r=>r.punchSites||[]))];
  const reportSummary=[...new Set<string>(dayEvidence.flatMap(r=>(r.workReports||[]).map((w:any)=>w.stationCode)))];
  const reported=reportTotals(dayEvidence);
  const paySites=[...new Set<string>(drafts.map(d=>d.row.stationCode))];
  const mappedIds=[...new Set<string>(drafts.flatMap(d=>d.row.payPlans?.map((plan:any)=>plan.providerId).filter(Boolean)||[]))];
  const overlaps=drafts.some(d=>d.row.multipleFixedStations);
  const plans=[...new Set<string>(drafts.map(d=>fixedLabels(d.row)).filter(Boolean))];
  function chooseSite(date:string,station:string){
    setChosenSite(old=>({...old,[date]:station}));
    setDrafts(ds=>ds.map(d=>d.row.date===date?{...d,enabled:false}:d));
    setError("");
  }
  function patch(index: number, value: Partial<Draft>) {
    setDrafts((a) => a.map((d, i) => i === index ? { ...d, ...value } :
      value.enabled && d.row.date === a[index].row.date ? {...d, enabled:false} : d));
  }
  const byDay = useMemo(() => {
    const days = new Map<string,any[]>();
    for (const s of evidence) {
      if (!days.has(s.work_date)) days.set(s.work_date, []);
      days.get(s.work_date)!.push(s);
    }
    return days;
  }, [evidence]);
  function daySources(r: any) {
    return (byDay.get(r.date) || []).filter(s => s.ownerId !== r.workerId);
  }
  function reportSources(d: Draft) {
    return workedIdReportSources(byDay.get(d.row.date) || [], d.row, d.reportStation);
  }
  function available(d: Draft, s: any) {
    const own = (d.row.shares || []).find(
      (a: any) => a.source_shipment_id === s.id,
    );
    return Object.fromEntries(
      workedIdMetrics.map((k) => [
        k,
        s.counts[k] - s.allocated[k] + Number(own?.quantities[k] || 0),
      ]),
    ) as ReturnType<typeof workedIdCounts>;
  }
  function makeShare(s: any) {
    return {
      source_shipment_id: s.id,
      expected_owner: s.ownerId,
      expected_report_station: s.stationId,
      expected_provider: s.provider_employee_id,
      expected_client: s.client,
      owner_worked: null,
      source_counts: s.counts,
      quantities: workedIdCounts({}),
    };
  }
  function addReport(i: number, source: any) {
    const d = drafts[i];
    if (!canEdit || saving || !evidenceReady || d.row.lockReason || d.row.reviewElsewhere ||
        d.shares.length >= 10 || workedIdSourceBlock(source, d.row) ||
        d.shares.some(s => s.source_shipment_id === source.id)) return;
    patch(i, {shares: [...d.shares, makeShare(source)], addingSource: false});
    setError("");
  }
  function updateShare(i: number, j: number, value: any) {
    patch(i, {
      shares: drafts[i].shares.map((s, k) =>
        k === j ? { ...s, ...value } : s,
      ),
    });
  }
  async function open(list: any[]) {
    setChosenSite({});setAdvanced(false);
    if (visibilityOnly) { setVisibilityRows(list); return; }
    setValidatedSignature("");
    setError("");
    setBulkReason("");
    setBulkSourceId("");
    setBulkDecision(crossView ? "" : deliveryReview ? "confirmed_work" : "worked");
    setPay(null);
    setPayError("");
    setEvidence([]);
    setEvidenceReady(false);
    setDrafts(
      list.map((r) => ({
        row: r,
        enabled:
          canEdit && !crossView &&
          !r.reviewElsewhere &&
          !r.lockReason &&
          r.hasPaySetup &&
          list.filter((x) => x.date === r.date).length === 1 &&
          (!r.training || r.training.status === "cancelled"),
        decision:
          r.training && r.training.status !== "cancelled"
            ? `training_${r.training.status}`
            : pending(r)
              ? crossView && !r.version ? "" : r.crossStationReview && r.decision==="worked" ? "worked" : (deliveryReview || (r.crossStationReview && r.ownDeliveries>0) || (dailyUsage && r.reportDeliveries>0 && r.hasFixedPay)) ? "confirmed_work" : "worked"
              : r.reason?.startsWith("Other - Mark Present: ") ? "other_present" : r.decision,
        reason: (r.reason || "").replace(/^Other - Mark Present: /, ""),
        shares: (r.shares || []).map((x: any) => ({
          ...x,
          owner_worked:
            x.owner_worked === false && !x.owner_absence_confirmed
              ? null
              : x.owner_worked,
          quantities: { ...x.quantities },
        })),
        buddySourceId: r.training?.buddy_source_id || "",
      })),
    );
    const id = ++payRequest.current,
      params = new URLSearchParams({
        stations: [...new Set(list.map((r) => r.stationId))].join(","),
        month,
        worker: list[0].workerId,
        scope: reviewScope,
      });
    await Promise.all([
      (async () => {
        try {
          const body = await workedIdRequest(
              `/api/provider-mapping/worked-id-review?${params}`,
              { cache: "no-store" },
            );
          if (id !== payRequest.current) return;

          setPay(body.pay);
        } catch (e) {
          if (id === payRequest.current)
            setPayError(e instanceof Error ? e.message : "Pay unavailable.");
        }
      })(),
      (async () => {
        try {
          const body = await workedIdRequest(
              `/api/provider-mapping/worked-id-review?${params}&mode=evidence`,
              { cache: "no-store" },
            );
          if (id !== payRequest.current) return;

          if (
            list.some(
              (r) =>
                !body.rows.some(
                  (n: any) => n.key === r.key && n.version === r.version,
                ),
            )
          )
            throw Error(
              "A day changed since the list loaded. Close and refresh before reviewing.",
            );
          setEvidence(body.sources);
          setDrafts((ds) =>
            ds.map((d) => {
              const row = body.rows.find((r: any) => r.key === d.row.key);
              return {...d, row, enabled: d.enabled && !row.lockReason && !row.reviewElsewhere};
            }),
          );
          setEvidenceReady(true);
        } catch (e) {
          if (id === payRequest.current)
            setError(
              e instanceof Error
                ? e.message
                : "Evidence unavailable. Close and refresh.",
            );
        }
      })(),
    ]);
  }
  function close() {
    payRequest.current++;
    setDrafts([]);
    setError("");
  }
  useEffect(() => {
    if (!current) return;
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.focus();
    function key(e: KeyboardEvent) {
      if (e.key === "Escape" && !saving) {
        close();
        return;
      }
      if (e.key !== "Tab") return;
      const nodes = dialog.current?.querySelectorAll<HTMLElement>(
        "button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled)",
      );
      if (!nodes?.length) return;
      const first = nodes[0],
        last = nodes[nodes.length - 1];
      if (
        e.shiftKey &&
        (document.activeElement === first ||
          document.activeElement === dialog.current)
      ) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("keydown", key);
      previous?.focus();
    };
  }, [current?.workerId, saving]);
  const selected = drafts.filter((d) => d.enabled);
  const selectionSummary=[...new Set(selected.map(d=>d.row.stationCode))].map(site=>
    site+" · "+selected.filter(d=>d.row.stationCode===site).length).join(" / ");
  const [advanced,setAdvanced]=useState(false);
  function pairedSource(d:Draft) {
    if(d.row.shares?.length!==1) return;
    return daySources(d.row).find(s=>s.id===d.row.shares[0].source_shipment_id &&
      s.pair?.some((p:any)=>p.workerId===d.row.workerId && p.version===d.row.version));
  }
  const correction=selected.find(d=>d.decision==="reopened" && pairedSource(d));
  const pairSource=correction && pairedSource(correction);
  const commonOptions = workedIdBulkOptions(selected.map(d => ({row:d.row,sources:reportSources(d)})));
  function applyId(key: string) {
    if (!key) {setBulkSourceId("");return;}
    if (!commonOptions.some(o => o.value === key && !o.disabled)) return;
    if (selected.some(d => d.shares.length >= 10 && !d.shares.some(s =>
      s.source_shipment_id === reportSources(d).find(source => sourceKey(source) === key)?.id))) {
      setError("Choose up to 10 reports for each day.");
      return;
    }
    setBulkSourceId(key);
    setDrafts(drafts.map(d => {
      if (!d.enabled) return d;
      const source = reportSources(d).find(s => sourceKey(s) === key);
      if (!source) return d;
      if (d.shares.some(s=>s.source_shipment_id===source.id)) return {...d,decision:"worked"};
      return {...d,decision:"worked",shares:[...d.shares,makeShare(source)],addingSource:false};
    }));
    setError("");
  }
  async function save() {
    setError("");
    if (!selected.length) {
      setError("Select at least one day.");
      return;
    }
    if (selected.some(d=>d.row.version>0 && d.row.decision==="worked" && d.decision!=="worked" && d.decision!=="reopened")) {
      setError("Reopen an existing allocation before changing who worked.");return;
    }
    if (crossView && selected.some(d=>!d.decision)) {
      setError("Expand the selected date and choose what happened before confirming.");return;
    }
    if (workedIdDayCount(selected.map(d=>d.row)) !== selected.length) {
      setError("Choose only one pay station per date.");return;
    }
    if(correction && (!correction.confirmPair || selected.length!==1)){
      setError("Select this date only and confirm reopening both reviews.");
      return;
    }
    for (const d of selected) {
      if (d.row.lockReason) {
        setError(workedIdLockLabel(d.row.lockReason));
        return;
      }
      if (
        ![
          "worked",
          "not_worked",
          "confirmed_work",
          "other_present",
          "training",
          "approve_training",
          "reject_training",
          "reopened",
        ].includes(d.decision)
      ) {
        setError(`${d.row.date}: choose a decision.`);
        return;
      }
      if (d.reason.trim().length < 3) {
        setError(`${d.row.date}: add a short reason.`);
        return;
      }
      if (['not_worked', 'confirmed_work', 'other_present'].includes(d.decision)) {
        for (const p of d.row.bulkPeriods || []) {
          if (p.attendance_basis !== 'days' || attendanceChoice(d, p) === '') {
            setError(`${d.row.date}: ${p.attendance_basis === 'days' ? 'choose how this day changes the uploaded attendance total.' : 'this bulk hours upload needs dated attendance before a day-level correction.'}`);
            return;
          }
        }
      }
      if (d.decision === "worked") {
        if (!d.shares.length) {
          setError(`${d.row.date}: select the ID used.`);
          return;
        }
        const selectionError = workedIdShareSelectionError(d.shares, daySources(d.row));
        if (selectionError) {
          setError(`${d.row.date}: ${selectionError}`);
          return;
        }
        for (const s of d.shares) {
          const source = daySources(d.row).find(
            (x: any) => x.id === s.source_shipment_id,
          );
          const problem = source
            ? workedIdSourceBlock(source,d.row) || workedIdShareError(
                available(d, source),
                s.quantities,
                s.owner_worked,
              )
            : "Source report changed. Reload.";
          if (problem) {
            setError(`${d.row.date}: ${problem}`);
            return;
          }
          const unchanged = d.row.shares?.some((prior: any) =>
            prior.owner_worked === s.owner_worked && (s.owner_worked || prior.owner_absence_confirmed === true) &&
            prior.source_shipment_id === source.id && prior.owner_workforce_id === source.ownerId &&
            workedIdMetrics.every(k => prior.quantities?.[k] === s.quantities?.[k]));
          if (!unchanged && (source.ownerTrainingPending || (s.owner_worked && source.ownerMarkedAbsent))) {
            setError(d.row.date + " · " + source.ownerDropxId + (source.ownerTrainingPending
              ? " has pending training. Resolve the request first."
              : " is marked absent. Verify attendance in Daily ID usage before splitting deliveries."));
            return;
          }
          if (s.owner_worked === false) {
            if (source.ownerPunchNeedsReview && !unchanged) {
              setError(`${d.row.date} · ${source.ownerDropxId} has a biometric punch. Verify the owner's attendance in Daily ID usage before marking them absent.`);
              return;
            }
            const [left] = workedIdOwnerRemainder(daySources(d.row), d.row, d.shares, source.ownerId);
            if (left) {
              const line = left.source;
              const why = workedIdSourceBlock(line, d.row) || "Verify who did this work before marking the owner absent.";
              setError(`${d.row.date} · ${line.station_code} · ID ${line.provider_employee_id} · ${left.remaining} deliveries unassigned. ${why}`);
              return;
            }
          }
        }
      }
      if (d.decision === "training" && !d.buddySourceId) {
        setError(`${d.row.date}: select the buddy’s worked ID.`);
        return;
      }
    }
    if(crossView){
      const exceptions=selected.filter(({row,decision})=>["worked","confirmed_work","other_present"].includes(decision) &&
        ((row.punchSites?.length && !row.punchSites.includes(row.stationCode)) ||
         (row.workReports?.length && !row.workReports.some((site:any)=>site.stationId===row.stationId))));
      if(exceptions.length && !window.confirm("Pay station differs from the punch or delivery report on "+exceptions.length+
        " selected date(s). Confirm only if you verified the actual work.\n"+exceptions.map(d=>d.row.date+" → "+d.row.stationCode).join("\n")))return;
    }
    setSaving(true);
    try {
      const body = await workedIdRequest("/api/provider-mapping/worked-id-review", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            scope: reviewScope,
            crossStation: crossView,
            preview:
              dailyUsage && validatedSignature !== JSON.stringify(selected),
            mode: correction ? "reopen_split" : undefined,
            confirmed: correction?.confirmPair,
            reportStationId: pairSource?.stationId,
            source: pairSource && {id:pairSource.id},
            entries: correction ? pairSource.pair.map((w:any)=>({
              stationId:w.stationId,workerId:w.workerId,version:w.version,
              date:correction.row.date,decision:"reopened",reason:correction.reason,
            })) : selected.map((d) => ({
              stationId: d.row.stationId,
              workerId: d.row.workerId,
              date: d.row.date,
              version: d.row.version,
              decision: d.decision,
              reason: d.reason,
              shares: d.decision === "worked" ? d.shares : [],
              buddySourceId: d.buddySourceId,
              attendanceAdjustments: ['not_worked', 'confirmed_work', 'other_present'].includes(d.decision) ? (d.row.bulkPeriods || []).map((p: any) => ({id:p.id,quantity:p.original_quantity ?? p.quantity,updatedAt:p.updated_at,delta:Number(attendanceChoice(d,p))})) : [],
            })),
          }),
        });

      if (body.validated) {
        setValidatedSignature(JSON.stringify(selected));
        setAffectedCount(body.affectedCount);
        return;
      }
      setNotice(body.message);
      close();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Nothing was saved.");
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className={`${styles.review} ${dailyUsage ? styles.daily : ""}`}>
      <PeopleOwnershipRefresh paused={importEditing || loading || saving || drafts.length > 0 || visibilityRows.length > 0} />
      {!dailyUsage && <section className={styles.flow}>
      <div className={styles.tabs} aria-label="Recommended clearance order">
        {[["punch_without_delivery", "1 · Punch · no deliveries"], ["delivery_without_punch", "2 · Deliveries · no punch"], ["low_delivery", "3 · Below 15 deliveries/day"], ["cross_station", "4 · Cross-station review"]].map(([key, label]) => (
          <button key={key} aria-pressed={gapView === key} disabled={saving||importEditing} onClick={() => {
            if (gapView === key) return;
            setData(null); setLoading(true); setGapView(key); setShow("pending"); setCaseType("all"); setView("associate");
          }}>{label}</button>
        ))}
        <a href={`/payments/workforce-payouts?month=${month}`}>5 · Check payouts ↗</a>
      </div>
      <details className={styles.flowHelp}>
        <summary>Suggested order · saved decisions clear related checks</summary>
        <ol><li>Match punched associates to the IDs they actually used.</li><li>Confirm the mapped worker for remaining no-punch days, or assign the actual worker.</li><li>Review dates with 1–14 deliveries per associate. Low delivery count alone does not mean absent.</li><li>Check Workforce Payouts for the same month before release.</li></ol>
        <p>Any step can be opened first. One saved decision applies across checks. Partial allocations and training approvals stay pending. Final updates keeps the shared history; amendments remain subject to month and payment locks.</p>
      </details>
      </section>}
      <section className={`panel ${styles.filters}`}>
        <FleetMultiSelect
          alwaysSearch
          label="Regions"
          allLabel="All permitted regions"
          values={regions}
          options={reviewFacets.options(
            "region",
            choices([
              ...locations.map((l) => l.region || "Unassigned"),
              ...regions,
            ]),
          )}
          onChange={setRegions}
        />
        <FleetMultiSelect
          alwaysSearch
          label="Cluster / AOM"
          allLabel="All clusters"
          values={clusters}
          options={reviewFacets.options("cluster", managerOptions)}
          onChange={setClusters}
        />
        <FleetMultiSelect
          alwaysSearch
          label="Stations"
          allLabel="All permitted stations"
          values={stations}
          options={reviewFacets.options(
            "station",
            locations.map((l) => ({
              value: l.id,
              label: `${l.station_code} · ${l.station_name}`,
              helper: [l.cluster, l.region].filter(Boolean).join(" · "),
            })),
          )}
          onChange={setStations}
        />
        <label>
          Month
          <input
            type="month" disabled={saving||importEditing}
            value={month}
            onChange={(e) => setMonth(e.target.value)}
          />
        </label>
        <label>
          Find associate, ID or date
          <input
            placeholder="Name, DropX ID, provider ID, date"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        {!dailyUsage && !crossView && view !== "bulk" && <div className={styles.dataFilter}>
          <span>Data</span>
          <label>
            <input type="checkbox" checked={includeMissingReports} disabled={saving || importEditing}
              onChange={e => {
                setIncludeMissingReports(e.target.checked);
                setBulkKeys([]);
                if (!e.target.checked && caseType === "report") setCaseType("all");
              }} />
            Include missing station reports
          </label>
        </div>}
        {(dailyUsage || view === "bulk") && <label>
          Status
          <select value={show} onChange={(e) => setShow(e.target.value)}>
            <option value="all">All statuses</option>
            {reviewFacets.options("status", statusOptions).map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>}
        <div className={styles.filterActions}>
          <button
            className="button secondary compact"
            disabled={loading||saving||importEditing}
            onClick={() => void load()}
          >
            Refresh
          </button>
          {(regions.length > 0 ||
            clusters.length > 0 ||
            stations.length > 0 ||
            includeMissingReports ||
            query ||
            show !== "all") && (
            <button
              className="button secondary compact"
              disabled={saving || importEditing}
              onClick={() => {
                setRegions([]);
                setClusters([]);
                setStations([]);
                setQuery("");
                setShow("all");
                setCaseType("all");
                setIncludeMissingReports(false);
                setBulkKeys([]);
              }}
            >
              Clear filters
            </button>
          )}
        </div>
      </section>
      {!dailyUsage && data && !loading && view !== "bulk" && <p className={styles.scope}>
        {latestReports.length ? "Latest delivery dates in the selected stations · " + latestReports.map(([client,day])=>client+" "+day).join(" · ")
          : "No delivery reports for the selected stations this month. Check the report before deciding attendance."}
      </p>}
      {!dailyUsage && !visibilityOnly && view !== "bulk" && (
        <section className={styles.finalSections} aria-label="Review progress">
          <div className={styles.tabs} aria-label="Review status">
            {[["pending", "Pending review"], ["reviewed", "Final updates"], ["readonly", "View only"], ["all", "All"]].map(([key, label]) => (
              <button key={key} aria-pressed={show === key} disabled={importEditing || saving} onClick={() => {setShow(key);setBulkKeys([]);setCaseType("all");}}>{label}</button>
            ))}
          </div>
          <small>{show === "pending" ? "Locked dates are under View only."
            : show === "readonly" ? "Check the reason before requesting a correction. A lock alone does not confirm attendance."
            : show === "reviewed" ? "Shared history across all checks · selected month. Publication status is separate."
              : "Includes processed ad hoc days and payment locks."}</small>
        </section>
      )}
      {deliveryReview && <p className={styles.scope}>{gapView === "low_delivery" ? "1–14 deliveries in a day · review actual work, not count alone." : "Mapped deliveries, no biometric punch · confirm who worked."} Confirmed work counts once for attendance, using that person’s own pay terms.</p>}
      {crossView && <p className={styles.scope}>Review the pay station here when mappings overlap or work was recorded elsewhere. Each date appears once. Only one station can count attendance.</p>}
      {!dailyUsage && !deliveryReview && !crossView && (
        <details className={styles.scope}>
          <summary>What is included?</summary>
          <p>
            Biometric-punched days with no deliveries recorded on the
            associate’s own mapped IDs, only for DA, DCD, ODCD and Wish Master
            with positive fixed salary/MG for that date. Fixed salary plus fuel,
            kilometres or variable components is included. A missing station
            report is hidden unless “Include missing station reports” is selected. This is a mismatch to investigate, not
            proof of absence.
          </p>
          <p>
            Sorters, other roles, purely variable pay, and fuel/van rent or ODCD
            incentives without fixed salary/MG are excluded. Deliveries without
            biometric attendance are not included. Reviewed days remain in
            history. Buddy training is restricted to the DropX registration
            month, at most two days in total, and needs separate CM/AOM
            approval.
          </p>
          <p>
            Bulk periods compare uploaded attendance totals against distinct
            delivery dates on mapped IDs. Bulk and biometric attendance are not
            added together. A period shortfall flags a discrepancy; it does not
            mark particular dates absent or reduce pay.
          </p>
        </details>
      )}
      {notice && !current && <p role="status">{notice}</p>}
      {error && !current && (
        <p role="alert" className={styles.error}>
          {error}
          <button className="button secondary compact" disabled={loading} onClick={() => void load()}>Retry</button>
        </p>
      )}
      {!dailyUsage && !deliveryReview && !crossView && view !== "bulk" && (
        <div className={styles.tabs} aria-label="Review reasons">
          {[
            ["all", "All cases"],
            ["zero", "No own-ID deliveries"],
            ["unmapped", "No own ID"],
            ["report", "Report missing"],
            ["training", "Training approval"],
          ].filter(([key]) => key !== "report" || includeMissingReports).map(([key, label]) => (
            <button
              key={key}
              aria-pressed={caseType === key}
              onClick={() => setCaseType(key)}
            >
              {label}{" "}
              <strong>
                {
                  workedIdDayCount(statusRows.filter(
                    (r: any) =>
                      key === "all" ||
                      (key === "training"
                        ? r.training?.status === "pending"
                        : category(r) === key),
                  ))
                }
              </strong>
            </button>
          ))}
        </div>
      )}
      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>
              {error
                ? "Cases unavailable"
                : loading
                  ? "Loading daily evidence…"
                  : dailyUsage
                    ? "Daily activity"
                    : view === "bulk"
                      ? `${new Set(bulkRows.map((p: any) => p.workerId)).size} associates · ${bulkRows.length} bulk periods`
                      : `${groups.length} associates · ${workedIdDayCount(rows)} day cases`}
            </h2>
            <p className="subtle">
              {scope.size} permitted stations ·{" "}
              {view === "bulk"
                ? "Bulk attendance days compared with mapped-ID delivery days"
                : dailyUsage
                  ? "ID ownership and actual daily usage · expand for dates"
                  : visibilityOnly ? "Fixed-pay deliveries without a biometric punch · visibility only"
                    : show === "readonly" ? "Locked dates and decisions recorded at other stations"
                    : crossView ? "Grouped by associate · each date counts once" : deliveryReview ? "Check actual worker · attendance · monthly pattern" : show === "reviewed" ? "Final decisions · used by Workforce Payouts"
                    : show === "all" ? "Pending and final decisions" : "Punch found, delivery evidence needs review"}
            </p>
          </div>
          {!dailyUsage && (
            <div className={styles.tabs}>
              <button
                aria-pressed={view === "associate"}
                onClick={() => setView("associate")}
              >
                Associate view
              </button>
              <button
                aria-pressed={view === "day"}
                onClick={() => setView("day")}
              >
                Day view
              </button>
              {!deliveryReview && !crossView && <button
                aria-pressed={view === "bulk"}
                onClick={() => {if(show==="readonly") setShow("all");setView("bulk");}}
              >
                Bulk periods ·{" "}
                {bulkScoped.filter((p: any) => p.needsReview).length} flagged
              </button>}
            </div>
          )}
        </div>
        {dailyUsage && show === "owner-punch" && !loading && !error &&
          <p className={styles.scope}>Another review marked the ID owner absent despite a punch. Verify who worked before changing either record. A punch alone does not confirm pay.</p>}
        {bulkEnabled && !loading && !error && dayGroups.length>bulkRowsForEdit.length &&
          <p className={styles.scope}>Bulk updates skip locked dates and dates with multiple station choices. Open the day to check the stations.</p>}
        {bulkEnabled && !loading && !error && <WorkedIdImport key={month+gapView} scope={reviewScope} rows={bulkRowsForEdit} selected={bulkKeys} onEditing={setImportEditing} month={month} disabled={saving} canEdit={canEdit} onBusy={setSaving} onSaved={message=>{setNotice(message);setBulkKeys([]);void load();}}/>}
        {loading ? (
          <p className="panel-body">Loading all permitted stations…</p>
        ) : error ? (
          <p className="panel-body">
            Refresh to load the cases before reviewing.
          </p>
        ) : dailyUsage ? (
          <DailyIdUsageTable rows={rows} onReview={(list) => void open(list)} />
        ) : view === "bulk" ? (
          <WorkedIdBulkPeriods periods={bulkRows} month={month} />
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  {bulkEnabled && <th>{bulkCheckbox("Select all available dates", rows)}</th>}
                  <th>
                    {view === "associate"
                      ? "Associate / days"
                      : "Date / associate"}
                  </th>
                  <th>{crossView?"Pay station options":"Station"}</th>
                  <th>Biometric attendance</th>
                  <th>Own-ID activity</th>
                  <th>Reason / status</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {view === "associate"
                  ? groups.map((g) => (
                      <tr key={String(g.id)}>
                        {bulkEnabled && <td>{bulkCheckbox(`Select ${g.rows[0].name} dates`, g.rows)}</td>}
                        <td>
                          <strong>{g.rows[0].name}</strong>
                          <small className={styles.sub}>
                            {g.rows[0].dropxId} · {workedIdDayCount(g.rows)} days
                          </small>
                        </td>
                        <td>
                          {[
                            ...new Set(g.rows.map((r: any) => r.stationCode)),
                          ].join(", ")}
                          {crossView && <small className={styles.sub}>{[...new Set(g.rows.map(fixedLabels).filter(Boolean))].join(" · ")}</small>}
                        </td>
                        <td>
                          <span className={visibilityOnly ? styles.warning : styles.punch}>{crossView ? [...new Set(g.rows.flatMap((r:any)=>r.punchSites || []))].join(", ") || "No punch" : g.rows.every((r:any)=>r.punches===0) ? "No punch recorded" : g.rows.every((r:any)=>r.punches>0) ? "Punch recorded" : "Mixed attendance"}</span>
                          <small className={styles.sub}>
                            {workedIdDayCount(g.rows)} {!visibilityOnly && show === "reviewed" ? "updated" : "flagged"} days
                          </small>
                        </td>
                        <td>
                          <strong>
                            {crossView ? (reportTotals(g.rows).dates ? reportTotals(g.rows).deliveries+" deliveries" : "No deliveries shown") : g.rows.every((r: any) => r.hasStationDeliveryData)
                              ? `${workedIdActivityTotals(g.rows).deliveries} deliveries`
                              : "Report gaps"}
                          </strong>
                          <small className={styles.sub}>
                            {crossView ? "Reports on "+reportTotals(g.rows).dates+" of "+workedIdDayCount(g.rows)+" dates" : g.rows.every((r:any)=>r.hasStationDeliveryData)?`C-return ${workedIdActivityTotals(g.rows).cReturn} · MFN ${workedIdActivityTotals(g.rows).mfn}`:'Pickup report incomplete'}
                          </small>
                        </td>
                        <td>
                          {[
                            ...new Set(
                              g.rows.map((r: any) => workedIdReviewable(r) ? crossView ? workedIdChecks(r).join(" · ") : deliveryReview ? r.punches === 0 ? "Deliveries · no punch" : "Below 15 deliveries" : reasons[category(r)] : status(r)),
                            ),
                          ].join(" · ")}
                          <small className={styles.sub}>
                            {visibilityOnly ? "Visibility only · no automatic pay change" : g.rows.filter(workedIdReviewable).length > 0
                              ? `${workedIdDayCount(g.rows.filter(workedIdReviewable))} to review / approve`
                              : g.rows.every((r:any)=>r.lockReason || r.reviewElsewhere) ? "View only" : "Final updates"}
                          </small>
                          {!visibilityOnly && g.rows.some((r: any) => r.updatedAt) && <small className={styles.sub}>
                            {updatedLabel([...g.rows].sort((a: any, b: any) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")))[0])}
                          </small>}
                          <WorkedIdCaseHistory rows={g.rows} />
                          {!visibilityOnly && g.rows.some((r: any) => !pending(r) && r.payoutStatus) && <small className={styles.sub}>
                            {[...new Set(g.rows.filter((r: any) => !pending(r)).map((r: any) => r.payoutStatus?.label).filter(Boolean))].join(" · ")}
                          </small>}
                        </td>
                        <td>
                          <button
                            className="button secondary compact"
                            onClick={() => void open(g.rows)}
                          >
                            {visibilityOnly || g.rows.every((r:any)=>r.lockReason || r.reviewElsewhere) ? "View dates" : g.rows.some(workedIdReviewable) ? "Review" : "View update"} · {workedIdDayCount(g.rows)} days
                          </button>
                        </td>
                      </tr>
                    ))
                  : dayGroups.map((day:any[]) => {
                    const r=day.find(x=>x.version&&!x.reviewElsewhere)||day.find(workedIdStationMatch)||day.find(workedIdReviewable)||day[0];
                    return <tr key={r.key}>
                        {bulkEnabled && <td>{bulkCheckbox(`Select ${r.name} ${r.date}`, day)}</td>}
                        <td>
                          {r.date}
                          <strong className={styles.sub}>{r.name}</strong>
                          <small>{r.dropxId}</small>
                        </td>
                        <td>{day.map(x=>x.stationCode).join(" / ")}{crossView && <small className={styles.sub}>{[...new Set(day.map(fixedLabels))].join(" · ")}</small>}</td>
                        <td>
                          <span className={styles.punch}>
                            {crossView ? r.punchBreakdown?.join(" / ") || r.punchSites?.join(", ") || "No recorded punch" : day.length>1 ? day.map(x=>x.stationCode+" · "+x.punches).join(" / ") : r.punches+" biometric punches"}
                          </span>
                        </td>
                        <td>
                          <strong>
                            {crossView ? r.reportSites?.join(" / ") || "No deliveries shown" : r.hasStationDeliveryData
                              ? `${r.ownDeliveries} recorded`
                              : "Report unavailable"}
                          </strong>
                          <small className={styles.sub}>
                            {r.providerIds.join(", ") || "No own ID mapped"}
                            <span className={styles.pickupEvidence}>{r.hasStationDeliveryData?`C-return ${r.sourceCounts?.c_return??"—"} · MFN ${r.sourceCounts?.mfn??"—"}`:'Pickup report unavailable'}</span>
                          </small>
                        </td>
                        <td>
                          {!workedIdReviewable(r) ? status(r) : crossView ? workedIdChecks(r).join(" · ") : deliveryReview ? r.punches === 0 ? "Deliveries · no punch" : "Below 15 deliveries" : reasons[category(r)]}
                          {workedIdReviewable(r) && <small className={styles.sub}>{visibilityOnly ? "Visibility only" : status(r)}</small>}
                          {!visibilityOnly && r.updatedAt && <small className={styles.sub}>{updatedLabel(r)}</small>}
                          <WorkedIdCaseHistory rows={day} />
                          {!visibilityOnly && !pending(r) && r.payoutStatus && <small className={styles.sub}>{r.payoutStatus.label}</small>}
                        </td>
                        <td>
                          <button
                            className="button secondary compact"
                            onClick={() => void open(day)}
                          >
                            {visibilityOnly || r.lockReason || r.reviewElsewhere ? "View day" : workedIdReviewable(r) ? "Review day" : "View update"}
                          </button>
                        </td>
                      </tr>;
                    })}
                {!rows.length && (
                  <tr>
                    <td colSpan={bulkEnabled ? 7 : 6}>No cases match these filters.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {visibilityRows.length > 0 && <div className={styles.overlay}>
        <section className={`panel ${styles.dialog}`} role="dialog" aria-modal="true" aria-labelledby="delivery-gap-title" onKeyDown={e => { if (e.key === "Escape") setVisibilityRows([]); }}>
          <header className="panel-head"><div><h2 id="delivery-gap-title">{visibilityRows[0].name}</h2><p>{visibilityRows[0].dropxId} · Deliveries without a punch</p></div>
            <button autoFocus className="button secondary" onClick={() => setVisibilityRows([])}>Close</button></header>
          <div className={styles.dialogBody}>
            <p className="subtle">Visibility only. No attendance or payout change is made here.</p>
            {visibilityRows.map(r => <article key={r.key} className={styles.payoutState}>
              <span><strong>{r.date} · {r.stationCode}</strong><br />{r.providerIds.join(", ") || "Mapped ID"}</span>
              <span><strong>{r.ownDeliveries} deliveries</strong><br />No biometric punch recorded</span>
            </article>)}
          </div>
        </section>
      </div>}
      {current && (
        <div className={styles.overlay}>
          <section
            ref={dialog}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-labelledby="worked-review-title"
            className={`panel ${styles.dialog}`}
          >
            <header className="panel-head">
              <div>
                <h2 id="worked-review-title">{current.name}</h2>
                <p>
                  {current.dropxId} · {current.role} · {workedIdDayCount(drafts.map(d=>d.row))} days
                </p>
              </div>
              <button
                aria-label="Close review"
                className="button secondary"
                disabled={saving}
                onClick={close}
              >
                Close
              </button>
            </header>
            <div className={styles.dialogBody}>
              {reviewDays.length > 1 && <WorkedIdCaseHistory rows={drafts.map(d=>d.row)} />}
              {!evidenceReady && (
                <p role="status">
                  {error
                    ? "Close and refresh to reload day evidence before saving."
                    : "Loading current day evidence and payment terms…"}
                </p>
              )}
              {crossView && evidenceReady && <section className={styles.stationGuide}>
                <strong>{overlaps?"Two or more pay mappings cover the same dates":"Work recorded outside the pay station"}</strong>
                <p>{overlaps ? "Pay stations are choices. They do not prove the ID was used at both sites. Confirm one station for each date." :
                  "Check the punch and delivery locations before confirming attendance. Expand a date for a different worker or a split."}</p>
                <div className={styles.stationFacts}>
                  <div><small>Profile</small><b>{current.profileStation || "Verify profile"}</b></div>
                  <div><small>Pay station options</small><b>{paySites.join(" / ")}</b></div>
                  <div><small>Biometric punches</small><b>{punchSummary.join(" / ") || "None"} · {dayEvidence.filter(r=>r.punchSites?.length).length} dates</b></div>
                  <div><small>Delivery reports</small><b>{reportSummary.join(" / ") || "None"} · {reported.deliveries} on {reported.dates} dates</b></div>
                </div>
                <p>{plans.length===1?plans[0]:[...new Set(drafts.map(d=>d.row.stationCode+" · "+fixedLabels(d.row)))].join(" / ")}
                  {mappedIds.length>0 && " · Provider ID "+mappedIds.join(", ")}</p>
                {overlaps && <p>For a permanent mapping error, verify the effective date and close the incorrect mapping in ID Mapping. A day decision only applies to that date.</p>}
                {!overlaps && canEdit && drafts.some(d=>d.row.crossStationPending) &&
                  <WorkedIdStationChange key={current.workerId+current.stationId} row={current} disabled={saving||!!selected.length||workerEditing}
                    onBusy={setSaving} onSaved={message=>{setNotice(message);close();void load();}}/>}
                {canEdit && <div className={styles.stationActions}>
                  {additional.length>0 && <button type="button" className="button secondary compact" disabled={saving||workerEditing}
                    onClick={()=>{setDrafts(drafts.map((d,i)=>additional.includes(matching[i])?matching[i]:d));setError("");}}>
                    Select {additional.length} matching dates · {[...new Set(additional.map(d=>d.row.stationCode))].join(" / ")}
                  </button>}
                  {selected.length>0 && <button type="button" className="button secondary compact" disabled={saving||workerEditing}
                    onClick={()=>{setDrafts(drafts.map(d=>({...d,enabled:false,decision:d.enabled&&d.decision==="confirmed_work"&&!d.reason&&!d.row.version?"":d.decision})));setError("");}}>Clear selection</button>}
                  <small>Select dates only after verifying the worker. Open unmatched dates to check the evidence and choose a decision.</small>
                </div>}
                {canEdit && selected.length>0 && <div className={styles.stationActions}>
                  <input aria-label="Reason for selected dates" placeholder="How did you verify these dates?" value={bulkReason} disabled={saving}
                    onChange={e=>setBulkReason(e.target.value)}/>
                  <button type="button" className="button secondary compact" disabled={saving||bulkReason.trim().length<3}
                    onClick={()=>setDrafts(ds=>ds.map(d=>d.enabled?{...d,reason:bulkReason}:d))}>Apply note to {selected.length} dates</button>
                  <button type="button" className="button secondary compact" disabled={saving} aria-expanded={advanced} onClick={()=>setAdvanced(!advanced)}>
                    {advanced?"Hide bulk decisions":"Other bulk decisions"}</button>
                </div>}
              </section>}
              {drafts.some((d) => d.row.ownerAbsenceNeedsReview) && (
                <p className={styles.warning}>
                  Confirm whether the ID owner also worked. Earlier reviews did
                  not exclude the owner’s fixed attendance pay.
                </p>
              )}
              {drafts.some(d=>d.row.lockReason) && <p className={styles.warning}>{workedIdDayCount(drafts.filter(d=>d.row.lockReason).map(d=>d.row))} locked dates excluded. Expand a date for the reason.</p>}
              {(crossView ? advanced && selected.length>0 : reviewDays.length > 1 && selected.length>0) && (
                <section className={styles.bulk}>
                  <strong>Apply to selected days</strong>
                  <p className="subtle">
                    Choose dates below. Each day stays editable; all selected
                    days save together.
                  </p>
                  <div className={styles.bulkFields}>
                    <label>
                      Decision
                      <select
                        value={bulkDecision}
                        onChange={(e) => {setBulkDecision(e.target.value);setError("");}}
                      >
                        {crossView && <option value="" disabled>Choose a decision</option>}
                        {!dailyUsage && !deliveryReview && <option value="other_present">Other - Mark Present</option>}
                        {(deliveryReview || crossView) && <option value="confirmed_work">Mapped associate worked — count attendance</option>}
                        <option value="worked">Worked using one or more other IDs</option>
                        <option value="not_worked">
                          Not worked — mark absent
                        </option>
                      </select>
                    </label>
                    <button
                      className="button secondary"
                      disabled={!canEdit || saving || !evidenceReady || !bulkDecision || !selected.length}
                      onClick={() => {
                        if (crossView && bulkDecision==="confirmed_work" && selected.some(d=>!d.row.ownDeliveries)) {
                          setError("Mapped work needs delivery evidence for every selected day. Verify other duties separately.");return;
                        }
                        setError("");
                        setDrafts((ds) =>
                          ds.map((d) =>
                            d.enabled ? { ...d, decision: bulkDecision } : d,
                          ),
                        );
                      }}
                    >
                      Apply decision
                    </button>

                    {bulkDecision === "worked" && <><label>
                      Add ID to selected days
                      <SearchableSelect
                        name="bulk-worked-id"
                        value={bulkSourceId}
                        placeholder="Find ID or mapped name"
                        options={commonOptions}
                        maxOptions={commonOptions.length}
                        emptyMessage="No available IDs across the selected reports. Check individual dates below."
                        onValueChange={applyId}
                        disabled={!canEdit || saving || !evidenceReady}
                      />
                    </label>
                    <label>
                      Did the ID owner also work?
                      <select
                        key={bulkSourceId}
                        defaultValue=""
                        disabled={!bulkSourceId || !canEdit || saving || !evidenceReady}
                        onChange={(e) => {
                          const yes = e.target.value === "yes";
                          setDrafts((ds) =>
                            ds.map((d) =>
                              !d.enabled
                                ? d
                                : {
                                    ...d,
                                    shares: d.shares.map((s) => {
                                      const source = daySources(d.row).find(
                                        (x: any) =>
                                          x.id === s.source_shipment_id,
                                      );
                                      if (!source || sourceKey(source) !== bulkSourceId) return s;
                                      return {
                                        ...s,
                                        owner_worked: yes,
                                        quantities: yes
                                          ? workedIdCounts({})
                                          : source
                                            ? available(d, source)
                                            : s.quantities,
                                      };
                                    }),
                                  },
                            ),
                          );
                        }}
                      >
                        <option value="" disabled>
                          Choose for selected days
                        </option>
                        <option value="yes">
                          Both worked — split counts
                        </option>
                        <option value="no">
                          Only the ID was used — owner absent on selected dates
                        </option>
                      </select>
                    </label>
                    </>}
                    {!crossView && <><label>
                      Common review note
                      <input
                        value={bulkReason}
                        onChange={(e) => setBulkReason(e.target.value)}
                      />
                    </label>
                    <button
                      className="button secondary"
                      disabled={!canEdit || saving || !evidenceReady}
                      onClick={() =>
                        setDrafts((ds) =>
                          ds.map((d) =>
                            d.enabled ? { ...d, reason: bulkReason } : d,
                          ),
                        )
                      }
                    >
                      Apply note
                    </button></>}
                  </div>
                </section>
              )}
              {deliveryReview && bulkDecision==='confirmed_work' && drafts.filter(d=>d.enabled&&d.row.ownDeliveries>0).length>1 && <WorkedIdBulkPerformer key={drafts.filter(d=>d.enabled).map(d=>d.row.key).join(',')} rows={drafts.filter(d=>d.enabled&&d.row.ownDeliveries>0).map(d=>d.row)} month={month} onBusy={setSaving} onEditing={open=>workerEditor("bulk",open)} disabled={!canEdit||saving||!evidenceReady} onSaved={message=>{setNotice(message);close();void load();}}/>}
              {drafts.length > 1 && drafts.some(d => d.enabled && ['confirmed_work','other_present','not_worked'].includes(d.decision) && d.row.bulkPeriods?.length) && <section className={styles.warning}>
                <strong>Uploaded attendance</strong>
                <p>{Array.from(new Map(drafts.filter(d=>d.enabled).flatMap(d=>(d.row.bulkPeriods||[]).map((p:any)=>[p.id,p] as const))).values()).map((p:any)=>`${p.quantity} ${p.attendance_basis} · ${p.effective_from} – ${p.effective_to}`).join(' / ')}</p>
                <p>Already counted in this upload? Apply once, then adjust only the missing or excluded dates below.</p>
                {(['confirmed_work','other_present','not_worked'] as const).filter(decision=>drafts.some(d=>d.enabled&&d.decision===decision&&d.row.bulkPeriods?.some((p:any)=>p.attendance_basis==='days'))).map(decision=><button key={decision} className="button secondary compact" disabled={!canEdit||saving||!evidenceReady} onClick={()=>{setError('');setDrafts(ds=>keepIncludedAttendance(ds,decision));}}>{decision!=='not_worked'?'Selected worked days already included':'Selected absent days already excluded'}</button>)}
              </section>}
              {drafts.map((d, i) => {
                const choice=reviewChoice.get(d.row.date)!;
                const chooseStation = crossView || choice.sites.length > 1;
                if (chooseStation && choice.visible !== d.row) return null;
                const blocked = !evidenceReady || saving || !!d.row.lockReason || !!d.row.reviewElsewhere ||
                  (chooseStation && !choice.chosen) || (crossView && (!d.row.hasPaySetup || (!d.row.crossStationPending && !d.row.version)));
                const r = d.row, pair=pairedSource(d)?.pair,
                  selectedReports = new Set(d.shares.map(s => s.source_shipment_id)),
                  readOnly = !canEdit || blocked,
                  reportOptions = d.decision === "worked" && (!d.shares.length || d.addingSource)
                    ? reportSources(d).filter(s => !selectedReports.has(s.id)) : [],
                  reportStations = new Map<string,string>([[r.stationId, r.stationCode]]);
                if (d.decision === "worked") for (const s of daySources(r)) reportStations.set(s.stationId, s.station_code);
                const dayPay = (pay || []).filter(
                    (p: any) => p.stationId === r.stationId,
                  ),
                  calculated = dayPay.flatMap((p: any) =>
                    p.days.filter((x: any) => x.date === r.date),
                  ),
                  bulk = r.bulkPeriods?.some((p: any) => p.effective_from !== p.effective_to),
                  { earning, cps, shipments } = workedIdDayCost(
                    calculated,
                    dayPay.every((p: any) => p.available),
                    !!bulk,
                  );
                return (
                  <details
                    key={r.key}
                    className={styles.dayCard}
                    open={reviewDays.length === 1 ? true : undefined}
                  >
                    <summary className={chooseStation?styles.stationDay:undefined}>
                      <label
                        className={styles.check}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <input
                          type="checkbox"
                          checked={d.enabled}
                          disabled={
                            blocked || (!canEdit && !r.training?.canApprove)
                          }
                          onChange={(e) =>
                            patch(i, { enabled: e.target.checked })
                          }
                        />
                        <strong>
                          {r.date}{!chooseStation && " · "+r.stationCode}
                        </strong>
                      </label>
                      {chooseStation ? <>
                        {crossView ? <span>Punch · {r.punchSites?.join(", ") || "None"}<br/>Deliveries · {r.reportSites?.join(", ") || "None shown"}</span> :
                          <span>{choice.sites.map(site=>site.stationCode+" · "+(deliveryReview ? site.reportDeliveries+" deliveries" : site.punches+" punches")).join(" / ")}</span>}
                        <select aria-label={"Pay station for "+r.date} disabled={!canEdit||!evidenceReady||saving||workerEditing||choice.sites.length===1||!!r.version}
                          onClick={e=>e.stopPropagation()} value={choice.chosen?.stationId||""}
                          onChange={e=>chooseSite(r.date,e.target.value)}>
                          <option value="" disabled>Choose pay station</option>
                          {choice.sites.map(site=><option key={site.stationId} value={site.stationId} disabled={!!site.lockReason || !!site.reviewElsewhere}>Review at {site.stationCode}</option>)}
                        </select>
                        <span>{d.enabled ? (d.reason.trim().length>=3&&d.decision?"Selected · "+d.decision.replaceAll("_"," "):d.decision?"Add review note":"Choose decision") : crossView ? workedIdStationHint(r) : choice.chosen ? status(r) : "Select one station"} ▾</span>
                      </> : <span>{r.punches} punches ·{" "}
                        {r.hasStationDeliveryData ? r.ownDeliveries+" own-ID deliveries" : "report missing"} · {status(r)}</span>}
                    </summary>
                    <div className={styles.dayBody}>
                      <WorkedIdCaseHistory rows={[r]} />
                      {r.lockReason && (
                        <p role="alert">
                          {workedIdLockLabel(r.lockReason)}{workedIdAdhocProcessed(r) &&
                            " · Locked to prevent duplicate pay. Contact Finance if the payment covers different work."}
                        </p>
                      )}
                      {crossView && choice.chosen && <p className={styles.scope}>Pay station · {r.stationCode} · {fixedLabels(r)}. {workedIdStationHint(r)}.</p>}
                      {chooseStation && !choice.chosen && <p className={styles.warning}>Check both locations and choose one station for this date. Only one attendance decision can be saved.</p>}
                      {!!workedIdChecks(r).length && <p className={styles.warning}>
                        {workedIdChecks(r).join(" · ")}. Verify the date and evidence before changing pay.
                      </p>}
                      {!!r.linkedPunchStations?.length && <p className={styles.scope}>
                        Biometric punch at {r.linkedPunchStations.join(", ")} · Verify who worked. Only one attendance day can be counted.
                      </p>}
                      {!!r.nilReports?.length && <p className={styles.warning}>Nill Map · {r.nilReports.join(", ")}. Verify the dated mapping before assigning these deliveries.</p>}
                      <div className={styles.evidence}>
                        <div>
                          <small>{crossView?"Biometric punches by station":"Biometric attendance"}</small>
                          <strong>{crossView ? r.punchBreakdown?.join(" / ") || r.punchSites?.join(", ") || "No recorded punch" : r.punches+" punches recorded"}</strong>
                          <span>
                            {crossView && !!r.punchTimes?.length && r.stationCode+" · "}
                            {(r.punchTimes || [])
                              .map((t: string) =>
                                t
                                  ? new Date(t).toLocaleTimeString("en-IN", {
                                      timeZone: "Asia/Kolkata",
                                      hour: "2-digit",
                                      minute: "2-digit",
                                    })
                                  : "",
                              )
                              .filter(Boolean)
                              .join(", ")}
                          </span>
                        </div>
                        <div>
                          <small>Own mapped ID / deliveries</small>
                          <strong>
                            {crossView ? r.reportSites?.join(" / ") || "No deliveries shown" : r.hasStationDeliveryData
                              ? `${r.ownDeliveries} recorded`
                              : "Report unavailable"}
                          </strong>
                          <span>
                            {r.providerIds.length ? r.providerIds.map((id: string) => <WorkedIdProviderActivity key={id} providerId={id} name={r.providerNames?.[id] || r.name} stationId={r.stationId} month={month} />) : "No own provider ID mapped"}
                            {r.reportDeliveries>0 && r.reportDeliveries!==r.dayDeliveries && <small className={styles.sub}>{r.reportDeliveries} at {r.stationCode} · {r.dayDeliveries} across the day</small>}
                            {r.payrollStationCode&&<small className={styles.sub}>Reported at {r.stationCode} · own pay mapped at {r.payrollStationCode}</small>}
                          </span>
                        </div>
                        <div>
                          {crossView && <><small>Fixed pay at {r.stationCode}</small><strong>{fixedLabels(r)||"Check payment terms"}</strong></>}
                          <small>Current calculated earning</small>
                          <strong>
                            {r.bulkPeriods?.some(
                              (p: any) =>
                                p.effective_from !== p.effective_to &&
                                r.date !== p.effective_to,
                            ) &&
                            earning !== null &&
                            calculated.every((x: any) => x.baseAmount === 0)
                              ? "Included in bulk period"
                              : earning !== null
                                ? money(earning)
                                : payError
                                  ? "Unavailable"
                                  : pay === null
                                    ? "Loading…"
                                    : r.crossStationPending ? "Pending review" : "Unavailable"}
                          </strong>
                          <span>
                            {r.crossStationPending && earning===null ? "Confirm one pay station before checking earnings." : r.bulkPeriods?.length
                              ? "Bulk attendance applies. See period details below"
                              : "For this date, before deductions"}
                          </span>
                        </div>
                        <div>
                          <small>CPS · Cost per shipment</small>
                          <strong>{cps !== null ? money(cps) : pay === null && !payError ? "Loading…" : "—"}</strong>
                          <span>
                            {shipments !== null
                              ? `${shipments} ${shipments === 1 ? "shipment" : "shipments"} · Deliveries + C-returns`
                              : bulk ? "Pay covers multiple dates" : "Requires daily pay and shipment data"}
                          </span>
                        </div>
                      </div>
                      {!!r.bulkPeriods?.length && (
                        <div className={styles.warning}>
                          {r.bulkPeriods.map((p: any) => (
                            <p key={p.id}>
                              <strong>
                                Bulk upload · {p.quantity} {p.attendance_basis}
                              </strong>{" "}
                              · {p.effective_from} – {p.effective_to}. Period
                              salary is posted on {p.effective_to}; ₹0 on
                              another date does not mean this punch was missed.
                            </p>
                          ))}
                          <button
                            className="button secondary compact"
                            onClick={() => {
                              setQuery(r.dropxId);
                              setShow("all");
                              setView("bulk");
                              close();
                            }}
                          >
                            View bulk period comparison
                          </button>
                        </div>
                      )}
                      {r.reviewElsewhere && (
                        <p className={styles.error}>
                          This day was already reviewed at {r.reviewElsewhere}.
                          Open that station to amend it.
                        </p>
                      )}
                      {!r.hasStationDeliveryData && (
                        <p className={styles.warning}>
                          No station delivery report is loaded for this date.
                          Verify the import before deciding absence.
                        </p>
                      )}
                      {(r.sourceCounts?.c_return>0||r.sourceCounts?.mfn>0)&&<p className={styles.pickupEvidence}><strong>Pickup work recorded</strong> · {r.sourceCounts.c_return} C-return · {r.sourceCounts.mfn} MFN. Verify this work before deciding absence.</p>}
                      {d.decision === "not_worked" && <p className={styles.warning}>{r.decision==='not_worked'?'Saved absence':'After saving'} · {r.date}: this day’s earnings are excluded.{!!r.bulkPeriods?.length && ' Uploaded attendance uses the total adjustment selected below.'} Deliveries remain available for the actual worker.</p>}
                      <details className={styles.payDetails}>
                        <summary>
                          Payment structure effective on {r.date}
                        </summary>
                        {(r.payPlans || []).map((p: any, j: number) => (
                          <div key={j}>
                            <strong>
                              {p.name}
                              {p.providerId ? ` · ${p.providerId}` : ""}
                            </strong>
                            <small className={styles.sub}>
                              Effective {p.from} – {p.to || "ongoing"}
                            </small>
                            <ul>
                              {p.components.map((c: any) => (
                                <li key={c.code}>
                                  {c.label || c.code}:{" "}
                                  <strong>
                                    {p.values[c.code] === undefined
                                      ? "Not configured"
                                      : money(Number(p.values[c.code]))}
                                  </strong>{" "}
                                  /{" "}
                                  {(c.schedule || "unit")
                                    .replace("per_", "")
                                    .replaceAll("_", " ")}
                                </li>
                              ))}
                            </ul>
                            {p.threshold?.enabled && (
                              <p>
                                Production thresholds apply; see calculated
                                lines below.
                              </p>
                            )}
                          </div>
                        ))}
                        {calculated
                          .flatMap((x: any) => x.lines || [])
                          .map((line: any, j: number) => (
                            <p key={j}>
                              {line.label}: {line.count} × {money(line.rate)} ={" "}
                              <strong>{money(line.amount)}</strong>
                            </p>
                          ))}
                        {payError && (
                          <p className={styles.error}>
                            Calculated pay could not load: {payError}
                          </p>
                        )}
                        <a
                          href={`/payments/workforce-payouts?month=${month}`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Open workforce payouts
                        </a>
                      </details>
                      {r.training && r.training.status !== "cancelled" && (
                        <div className={styles.warning}>
                          <strong>Buddy training · {r.training.status}</strong>
                          <p>
                            {r.trainingUsed}/2 days used or pending · DropX
                            registered {r.registeredDate}
                          </p>
                          <p>
                            Buddy: {r.training.buddyName || "Loading evidence…"}{" "}
                            · {r.training.buddyDropxId} ·{" "}
                            {r.training.buddyProviderId}
                          </p>
                          <p>
                            {r.training.buddyPunches ?? "—"} biometric punches ·{" "}
                            {r.training.buddyDeliveries ?? "—"} recorded
                            deliveries
                          </p>
                          <p>
                            Approver:{" "}
                            {r.training.approver_names.join(", ") ||
                              "Not configured"}
                          </p>
                          {r.training.status === "pending" && (
                            <p>Not payable until CM/AOM approval.</p>
                          )}
                          {r.training.canApprove && (
                            <div className={styles.tabs}>
                              <button
                                disabled={blocked}
                                onClick={() =>
                                  patch(i, {
                                    enabled: true,
                                    decision: "approve_training",
                                    reason: "",
                                  })
                                }
                              >
                                Approve training
                              </button>
                              <button
                                disabled={blocked}
                                onClick={() =>
                                  patch(i, {
                                    enabled: true,
                                    decision: "reject_training",
                                    reason: "",
                                  })
                                }
                              >
                                Reject training
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                      <label>
                        Decision
                        <select
                          value={d.decision}
                          disabled={readOnly}
                          onChange={(e) =>
                            patch(i, { decision: e.target.value })
                          }
                        >
                          {!dailyUsage && !deliveryReview && <option value="other_present">Other - Mark Present</option>}
                          {r.hasFixedPay && r.ownDeliveries > 0 && <option value="confirmed_work">Worked by · mapped associate, another DA or two DAs</option>}
                          <option value="worked">
                            Worked using one or more other IDs
                          </option>
                          <option value="not_worked">
                            Not worked — mark absent
                          </option>
                          {!crossView && r.trainingEligible && (
                            <option value="training">
                              Buddy training — request CM/AOM approval
                            </option>
                          )}
                          {!["worked", "not_worked", "confirmed_work", "other_present", "training"].includes(
                            d.decision,
                          ) && (
                            <option value={d.decision} disabled>
                              {d.decision ? d.decision.replaceAll("_", " ") : "Choose a decision"}
                            </option>
                          )}
                        </select>
                      </label>
                      {crossView && d.decision==="worked" && <p className={styles.scope}>Only the entered work moves to {r.name} at their rates. Count one day at {r.stationCode}. If the owner also worked, they keep the balance. Marking the owner absent removes their attendance pay for the entire date.</p>}
                      {crossView && d.decision==="not_worked" && <p className={styles.warning}>Exclude {r.name} from attendance pay and own-ID earnings at every station on {r.date}. Verify any deliveries separately.</p>}
                      {crossView && d.decision==="reopened" && <p className={styles.warning}>Undo the saved decision and its allocations. The original evidence will be checked again.</p>}
                      {d.decision==="not_worked" && r.reportDeliveries>0 && r.reportDeliveries!==r.dayDeliveries && (
                        <p className={styles.warning} role="alert">This marks the entire day absent. Only {r.reportDeliveries} of {r.dayDeliveries} deliveries were reported at {r.stationCode}. Verify work at the other locations first.</p>
                      )}
                      {crossView && r.hasFixedPay && d.decision==='confirmed_work' && r.workReports?.map((report:any)=>
                        <div key={report.stationId}>
                          <strong>{report.stationCode} · {report.deliveries} deliveries · {r.date}</strong>
                          {!report.nil.length && <WorkedIdPerformer row={{...r,stationId:report.stationId,stationCode:report.stationCode}} month={month}
                            onBusy={setSaving} onEditing={open=>workerEditor(r.key+"|"+report.stationId,open)}
                            disabled={readOnly || (workerEditing&&!workerEditors[r.key+"|"+report.stationId])}
                            onSaved={message=>{setNotice(message);close();void load();}}/>}
                        </div>)}
                      {!crossView && r.hasFixedPay && r.reportDeliveries>0 && d.decision==='confirmed_work' && <WorkedIdPerformer row={r} month={month} onBusy={setSaving} onEditing={open=>workerEditor(r.key,open)} disabled={readOnly} onSaved={message=>{setNotice(message);close();void load();}}/>}
                      {d.decision === "other_present" && <p className={styles.scope}>Marks this date Present using this associate’s own payment terms. Remarks are required. Existing attendance is counted once.</p>}
                      {d.decision === "confirmed_work" && !workerEditing && <p className={styles.scope}>Confirm {r.name} performed delivery work on {r.date}. Counts one attendance day; existing attendance is not added again. Own payment rules still apply.</p>}
                      {['not_worked','confirmed_work','other_present'].includes(d.decision) && (r.bulkPeriods || []).map((p:any) => <label key={p.id} className={styles.warning}>
                        Attendance total · {p.quantity} {p.attendance_basis} · uploaded {p.original_quantity ?? p.quantity} · {p.effective_from} – {p.effective_to}
                        {p.attendance_basis === 'days' ? <select aria-label={`${r.date} uploaded attendance adjustment`} value={attendanceChoice(d,p)} disabled={readOnly} onChange={e=>patch(i,{attendanceChoices:{...d.attendanceChoices,[p.id]:e.target.value}})}>
                          <option value="">Was this date included in the uploaded total?</option>
                          {d.decision==='not_worked' ? <><option value="-1">Yes — reduce total by 1 day</option><option value="0">Already excluded — keep total</option></> : <><option value="0">Already included — keep total</option><option value="1">Missing from total — add 1 day</option></>}
                        </select> : <small>Use dated attendance to correct a bulk hours upload.</small>}
                      </label>)}
                      {d.decision === "worked" && (
                        <>
                          {d.shares.length > 0 && (
                            <div className={styles.sourceBar}>
                              <strong>{r.name} · {d.shares.length} {d.shares.length === 1 ? "report" : "reports"} · {d.shares.reduce((n,s) => n + Number(s.quantities.total_delivery || 0), 0)} deliveries allocated · 1 workday</strong>
                              <button type="button" className="button secondary compact"
                                disabled={readOnly || d.shares.length >= 10} aria-expanded={!!d.addingSource}
                                onClick={() => patch(i, {addingSource: !d.addingSource})}>
                                {d.addingSource ? "Cancel" : "+ Add another ID"}
                              </button>
                            </div>
                          )}
                          {(!d.shares.length || d.addingSource) && <>
                          {reportStations.size>1 && <label>Shipment report station
                            <select value={d.reportStation || r.stationId} disabled={readOnly}
                              onChange={e=>{patch(i,{reportStation:e.target.value});setBulkSourceId("");}}>
                              {[...reportStations].sort(([a,x],[b,y])=>Number(b===r.stationId)-Number(a===r.stationId)||x.localeCompare(y))
                                .map(([id,code])=><option key={id} value={id}>{code}{id===r.stationId?" · This station":""}</option>)}
                            </select>
                          </label>}
                          <label>
                            Actual provider ID used · {reportStations.get(d.reportStation || r.stationId)} · {r.date}
                            <SearchableSelect
                              name={`worked-id-${i}`}
                              key={d.reportStation || r.stationId}
                              value=""
                              allowClear={false}
                              placeholder="Search DropX ID, name or provider ID"
                              emptyMessage={workedIdEmptySources(d.reportStation && d.reportStation!==r.stationId ? {...r,hasStationDeliveryData:true} : r, reportOptions)}
                              disabled={readOnly}
                              options={reportOptions.map(s=>workedIdSourceOption(s,r))}
                              maxOptions={reportOptions.length}
                              onValueChange={(id) => {
                                const s = reportOptions.find(x => x.id === id);
                                if (s) addReport(i, s);
                              }}
                            />
                          </label>
                          </>}
                          {d.shares.map((s, j) => {
                            const source = daySources(r).find(
                              (x: any) => x.id === s.source_shipment_id,
                            );
                            if (!source)
                              return <p key={j}>Source changed. Reload.</p>;
                            const remaining = available(d, source);
                            const firstAbsence = s.owner_worked === false && !d.shares.slice(0,j).some(prev =>
                              prev.owner_worked === false && daySources(r).some(line=>line.id===prev.source_shipment_id && line.ownerId===source.ownerId));
                            const outstanding = firstAbsence ? workedIdOwnerRemainder(daySources(r), r, d.shares, source.ownerId) : [];
                            const group = workedIdDayReports(daySources(r), source);
                            const showGroup = group.rows.length > 1 && !d.shares.slice(0,j).some(prev =>
                              group.rows.some(line => line.id === prev.source_shipment_id));
                            return (
                              <section
                                key={s.source_shipment_id}
                                className={styles.share}
                              >
                                {showGroup && <div className={styles.reportGroup}>
                                  <strong>{source.provider_employee_id} · {group.total} deliveries across {group.rows.length} reports</strong>
                                  {group.rows.map(line => {
                                    const block = workedIdSourceBlock(line, r);
                                    return <div key={line.id} className={styles.sourceBar}>
                                      <span><b>{line.station_code}</b> · {line.counts.total_delivery} deliveries
                                        {line.counts.amazon_delivery + line.counts.swa_delivery === line.counts.total_delivery &&
                                          ` (${line.counts.amazon_delivery} Amazon + ${line.counts.swa_delivery} SWA)`}
                                        {line.counts.c_return > 0 && ` · ${line.counts.c_return} C-return`}</span>
                                      {selectedReports.has(line.id) ? <strong>Selected</strong> : block ? <small>{block}</small> :
                                        <button type="button" className="button secondary compact"
                                          disabled={readOnly || d.shares.length >= 10}
                                          onClick={() => addReport(i, line)}>+ Add {line.station_code} report</button>}
                                    </div>;
                                  })}
                                  <small>Only selected reports are allocated. Each station keeps its own counts.</small>
                                </div>}
                                <WorkedIdProviderActivity providerId={source.provider_employee_id} name={source.provider_employee_name || source.ownerName} stationId={source.stationId || r.stationId} month={month} />
                                <p className="subtle">
                                  <strong>{source.station_code} · {source.counts.total_delivery} reported</strong> · {source.ownerDropxId} · {source.payMethod}
                                </p>
                                <label>
                                  Did {source.ownerName} also work that day?
                                  <select
                                    value={
                                      s.owner_worked === null
                                        ? ""
                                        : s.owner_worked
                                          ? "yes"
                                          : "no"
                                    }
                                    disabled={readOnly}
                                    onChange={(e) =>
                                      updateShare(i, j, {
                                        owner_worked: e.target.value === "yes",
                                        quantities:
                                          e.target.value === "no"
                                            ? remaining
                                            : workedIdCounts({}),
                                      })
                                    }
                                  >
                                    <option value="" disabled>
                                      Choose yes or no
                                    </option>
                                    <option value="yes" disabled={source.ownerMarkedAbsent || source.ownerTrainingPending}>
                                      Both worked — split this date’s deliveries
                                    </option>
                                    <option value="no" disabled={source.ownerPunchNeedsReview || source.ownerTrainingPending}>
                                      Only the ID was used — owner absent on this date
                                    </option>
                                  </select>
                                </label>
                                {source.ownerTrainingPending ? <p className={styles.warning}>
                                  Resolve {source.ownerDropxId}’s pending training request before transferring work.
                                </p> : source.ownerMarkedAbsent ? <p className={styles.warning}>
                                  {source.ownerDropxId} is marked absent. If both worked, correct the owner’s attendance in Daily ID usage before splitting deliveries.
                                </p> : source.ownerPunchNeedsReview && <p className={styles.warning}>
                                  {source.ownerDropxId} has a punch on {r.date}. Verify the owner's attendance in Daily ID usage before marking them absent. If both worked, enter only {r.name}’s share.
                                </p>}
                                {s.owner_worked === false && (
                                  <p className={styles.warning}>
                                    {source.ownerName} will be marked absent for
                                    payout on {r.date}. Their attendance pay is
                                    excluded, including fixed MG/salary. The
                                    remaining work on this report goes to {r.name}. Check all reports for this owner before marking them absent.
                                  </p>
                                )}
                                {outstanding.length > 0 && <div className={styles.reportGroup} role="alert">
                                  <strong>Unassigned work for {source.ownerDropxId} on {r.date}</strong>
                                  {outstanding.map(({source:line,remaining:count})=>{
                                    const block = workedIdSourceBlock(line,r);
                                    return <div key={line.id} className={styles.sourceBar}>
                                      <span>{line.station_code} · {line.client} · {line.provider_employee_id} · {count} deliveries left</span>
                                      {block ? <small>{block}</small> : selectedReports.has(line.id) ? <small>Review selected share</small> :
                                        !group.rows.some(item=>item.id===line.id) && <button type="button" className="button secondary compact"
                                          disabled={readOnly || d.shares.length>=10} onClick={()=>addReport(i,line)}>+ Add report</button>}
                                    </div>;
                                  })}
                                  <small>Add a report only if {r.name} did that work. Otherwise verify the actual worker before recording an absence.</small>
                                </div>}
                                <div className={`table-wrap ${styles.split}`}>
                                  <table>
                                    <thead>
                                      <tr>
                                        <th>Work</th>
                                        <th>Available</th>
                                        <th>{r.name}</th>
                                        <th>ID owner keeps</th>
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {workedIdPaymentMetrics.map((k) => (
                                        <tr key={k}>
                                          <td>{workedIdPaymentLabels[k]}</td>
                                          <td>{remaining[k]}</td>
                                          <td>
                                            <input
                                              type="number"
                                              min={0}
                                              max={remaining[k]}
                                              step={1}
                                              aria-label={`${r.date} ${workedIdPaymentLabels[k]} performed`}
                                              value={s.quantities[k]}
                                              disabled={
                                                readOnly ||
                                                s.owner_worked !== true
                                              }
                                              onChange={(e) => {
                                                updateShare(i, j, {
                                                  quantities:
                                                    updateWorkedIdPaymentShare(
                                                      remaining,
                                                      s.quantities,
                                                      k,
                                                      Number(e.target.value),
                                                    ),
                                                });
                                              }}
                                            />
                                          </td>
                                          <td>
                                            {remaining[k] - s.quantities[k]}
                                          </td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </div>
                                <button
                                  className="button secondary compact"
                                  disabled={readOnly}
                                  onClick={() =>
                                    patch(i, {
                                      addingSource: false,
                                      shares: d.shares.filter(
                                        (_, k) => k !== j,
                                      ),
                                    })
                                  }
                                >
                                  Remove report
                                </button>
                              </section>
                            );
                          })}
                        </>
                      )}
                      {d.decision === "not_worked" && (
                        <p className={styles.warning}>
                          Exclude this day’s attendance pay for {r.name}.
                          Original biometric punches remain unchanged.
                        </p>
                      )}
                      {d.decision === "training" && (
                        <div className={styles.share}>
                          <p>
                            <strong>
                              {r.trainingUsed}/2 training days used or pending
                            </strong>{" "}
                            · DropX registered {r.registeredDate}
                          </p>
                          <p>
                            Approval:{" "}
                            {r.trainingRoute.join(", ") ||
                              "No CM/AOM configured"}
                            . This day is not payable while approval is pending.
                          </p>
                          <label>
                            Buddy’s worked ID
                            <SearchableSelect
                              name={`buddy-${i}`}
                              value={d.buddySourceId}
                              placeholder="Select buddy with delivery evidence"
                              options={daySources(r)
                                .filter((s: any) => !s.mappingIssue && s.ownerPunches > 0)
                                .map((s: any) => ({
                                  value: s.id,
                                  label: workedIdSourceLabel(s),
                                  helper: `${s.ownerDropxId} · ${s.counts.total_delivery} deliveries`,
                                }))}
                              onValueChange={(v) =>
                                patch(i, { buddySourceId: v })
                              }
                              disabled={!canEdit || saving || !evidenceReady}
                            />
                          </label>
                          <small>
                            The backend also verifies the buddy’s biometric
                            punch, the registration month, and the two-day
                            limit.
                          </small>
                        </div>
                      )}
                      <label>
                        {["approve_training", "reject_training"].includes(
                          d.decision,
                        )
                          ? "Manager decision note"
                          : "Review reason / evidence"}
                        <textarea
                          rows={2}
                          maxLength={1800}
                          value={d.reason}
                          disabled={
                            blocked || (!canEdit && !r.training?.canApprove)
                          }
                          onChange={(e) => patch(i, { reason: e.target.value })}
                          placeholder="Record what was confirmed with the station team."
                        />
                      </label>
                      {r.updatedAt && (
                        <small>
                          Last update by {r.updatedBy} ·{" "}
                          {new Date(r.updatedAt).toLocaleString("en-IN", {
                            timeZone: "Asia/Kolkata",
                          })}
                        </small>
                      )}
                      {!dailyUsage && !pending(r) && r.payoutStatus && <p className={styles.payoutState}>
                        <span><strong>Used in live payout</strong><br />{r.payoutStatus.label}</span>
                        <a className="button secondary compact" href={`/payments/workforce-payouts?month=${month}`}>Workforce Payouts</a>
                      </p>}
                      {r.version > 0 && !r.training && (
                        <button
                          className="button secondary compact"
                          disabled={!canEdit || saving || !evidenceReady || Boolean(r.lockReason) || Boolean(r.reviewElsewhere)}
                          onClick={() =>
                            patch(i, {
                              enabled: true,
                              decision: "reopened",
                              confirmPair: false,
                              reason: "",
                            })
                          }
                        >
                          {pair ? "Reopen both DA reviews" : "Reopen review"}
                        </button>
                      )}
                      {d.decision === "reopened" && pair && (
                        <label className={styles.check}>
                          <input type="checkbox" checked={!!d.confirmPair} disabled={saving || !canEdit}
                            onChange={e=>patch(i,{confirmPair:e.target.checked})}/>
                          Release both shares for {pair.map((w:any)=>w.name).join(" and ")} on {r.date}. Review the full day again.
                        </label>
                      )}
                      {d.decision === "reopened" && (
                        <p className={styles.warning}>
                          This restores the calculation before this review,
                          including the ID owner’s attendance.
                        </p>
                      )}
                    </div>
                  </details>
                );
              })}
            </div>
            <footer className={styles.footer}>
              {error && (
                <p role="alert" className={styles.error}>
                  {error}
                </p>
              )}
              <span>
                {dailyUsage && validatedSignature === JSON.stringify(selected)
                  ? `Validated · ${selected.length} days · ${affectedCount} associates affected. Both payouts recalculate using their own terms.`
                  : crossView ? (selected.length?selectionSummary+" · "+selected.length+" dates selected":"Select verified dates to continue")
                  : `${selected.length} days selected · Each day is checked before saving`}
              </span>
              <button
                className="button"
                disabled={saving || workerEditing || !selected.length || !evidenceReady}
                onClick={() => void save()}
              >
                {saving
                  ? "Checking and updating…"
                  : dailyUsage &&
                      validatedSignature !== JSON.stringify(selected)
                    ? "Validate selected changes"
                    : correction ? "Reopen both reviews & update payouts" : `Confirm ${selected.length} day${selected.length === 1 ? "" : "s"} & update payouts`}
              </button>
            </footer>
          </section>
        </div>
      )}
    </div>
  );
}
