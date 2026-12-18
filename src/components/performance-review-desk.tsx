
import { ReviewDetails, ReviewDetailsClose } from "@/components/review-details";
import { buildReviewScorecard, ReviewScorecard } from "@/components/review-scorecard";
import { PerformanceCarriedActions } from "@/components/performance-carried-actions";
import {PerformanceTrendProvider,TrendButton} from "@/components/performance-trends";
import { PerformanceVanFuel } from "@/components/performance-van-fuel";
import "@/app/ops-pulse/performance/review-trends.css";
import { PerformanceReviewExceptions } from "@/components/performance-review-exceptions";
import { PerformanceReviewFlow } from "@/components/performance-review-flow";
import type { StationReviewTargets } from "@/lib/ops-pulse/station-review-targets";
import { PerformanceNoonEmdEntry } from "@/components/performance-noon-emd";
import { PerformanceCodPending } from "@/components/performance-cod-pending";
import type { ReviewCodSnapshot } from "@/lib/ops-pulse/review-cod";
import Link from "next/link";
import { PerformanceFollowups } from "@/components/performance-followups";
import type { PerformanceReviewBacklog, PerformanceFollowup, PerformanceNoonEmd } from "@/lib/ops-pulse/performance-review";
import { reviewLink } from "@/lib/ops-pulse/review-periods";
import { PerformanceOpeningCard } from "@/components/performance-opening-card";
import { PerformanceEddClearanceCard, PerformanceUtrDisciplineCard } from "@/components/performance-review-operations";
import { ReviewAttendanceProvider, ReviewAttendanceExceptionsCard } from "@/components/review-attendance-history";
import type { loadReviewEddHistory, loadReviewUtrDiscipline } from "@/lib/ops-pulse/review-operations-data";
import { formatOpsDate } from "@/lib/ops-pulse/date-format";
import type { CodLocationRow } from "@/lib/ops-pulse/cod";
import type { PerformanceAssociateDelivery, PerformanceOperationalSnapshot, PerformanceReview, PerformanceReviewCarryover, PerformanceReviewItem, PerformanceReviewStep, PerformanceConnection, PerformanceReviewUpdate, PerformanceReviewChainStep } from "@/lib/ops-pulse/performance-review";
import { savePerformanceReviewComment, savePerformanceReviewOperations, startPerformanceReview } from "@/app/ops-pulse/performance/actions";
import { PerformanceReviewPicker } from "@/components/performance-review-picker";
import { PerformanceConnections } from "@/components/performance-connections";
import { PerformanceRcaActions } from "@/components/performance-rca-actions";
import { ReviewActionForm } from "@/components/review-action-form";
import { discussionFeedUpdates, visibleReviewStep } from "@/lib/ops-pulse/review-policy";
import type { ReactNode } from "react";
import { buildDisciplineRca, isDisciplineRcaKey, missingDisciplineReasons } from "@/lib/ops-pulse/review-discipline-rca";
import { buildCodRca, COD_REMARK_KEY, isCodRemarkKey, missingCodRemark } from "@/lib/ops-pulse/review-cod-rca";
import { STORE_HEALTH_DAILY_SOURCE } from "@/lib/ops-pulse/store-health-scorecard";
const isReasonOnlyKey = (key: string) => isDisciplineRcaKey(key) || isCodRemarkKey(key);
const MINIMUM_ALLOCATION_EXCEPTION_DELIVERIES = 5;

export type ReviewMetric = {
  actual: number | null;
  direction: "higher" | "lower";
  key: string;
  label: string;
  severity: "green" | "amber" | "red" | "neutral";
  short: string;
  target: number | null;
  reasonOnly?: boolean;
  evidence?: string;
};

type Props = {
  eddClearance: Awaited<ReturnType<typeof loadReviewEddHistory>>;
  utrDiscipline: Awaited<ReturnType<typeof loadReviewUtrDiscipline>>;
  codSnapshot: ReviewCodSnapshot;
  canBypass: boolean;
  canProxy: boolean;
  canAccessBypass: boolean;
  canAccessProxy: boolean;
  canUndoBypass: boolean;
  canManageActions: boolean;
  /** Oversight has explicitly re-opened edit access for the original (first-stage) CM/AOM reviewer. */
  reviewerEditReopened?: boolean;
  /** This viewer IS the original (first-stage) reviewer for this review. */
  isOriginalReviewer?: boolean;
  stationLeads: string;
  backlog: PerformanceReviewBacklog;
  pendingExpanded: boolean;
  previousDay: string;
  followups: {rows:PerformanceFollowup[];count:number;error:string|null};
  stationTargets: StationReviewTargets;
  stationTargetsError: string|null;
  noonEmd: {row:PerformanceNoonEmd|null;error:string|null};
  canAdd: boolean;
  canCompleteStep: boolean;
  canEdit: boolean;
  canEditConnections: boolean;
  canComment: boolean;
  programManager: boolean;
  connections: PerformanceConnection[];
  updates: PerformanceReviewUpdate[];
  reviewChain: PerformanceReviewChainStep[];
  routingIssue: string | null;
  date: string;
  error: string | null;
  items: PerformanceReviewItem[];
  locations: CodLocationRow[];
  reviewClusters?: { value: string; label: string }[];
  selectedCluster?: string;
  canFilterClusters?: boolean;
  readOnlyPreview?: boolean;
  metrics: ReviewMetric[];
  notice: string | null;
  previousReviews: PerformanceReviewCarryover[];
  review: PerformanceReview | null;
  reviews: PerformanceReview[];
  selectedLocation: CodLocationRow;
  snapshot: PerformanceOperationalSnapshot;
  sourceBatchId: string | null;
  sourceType: string;
  sourceWeek: number;
  steps: PerformanceReviewStep[];
  allocationTarget: number;
};

function money(value: number | null | undefined, digits = 0) {
  return value == null ? "—" : `₹${value.toLocaleString("en-IN", { maximumFractionDigits: digits })}`;
}

function stationKey(value: string | null | undefined) {
  return String(value ?? "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function CostTrendCard({ metric, label, value, summary, children }: { metric: string; label: string; value: string; summary: string; children: ReactNode }) {
  return <article className="performance-cps-card">
    <div className="performance-cps-card-body">
      <span>{label}</span><strong>{value}</strong><small>{summary}</small>
      <TrendButton group="cost" metric={metric} label={label} variant="card"/>
    </div>
    <ReviewDetails name="review-cost-detail">
      <summary aria-label={`View ${label} details`} title={`View ${label} details`}>i</summary>
      <div><ReviewDetailsClose label={`Close ${label} details`}/>{children}</div>
    </ReviewDetails>
  </article>;
}

function AssociateDeliveryBreakdown({ rows, total }: { rows: PerformanceAssociateDelivery[]; total: number }) {
  const splitTotal = rows.reduce((sum, person) => sum + person.delivered, 0);
  return <div className="performance-associate-popover performance-associate-pay">
    <ReviewDetailsClose label="Close associate delivery details"/>
    <div className="performance-associate-popover-scroll">
      <div className="performance-associate-popover-head"><span>Associate</span><span>Delivered</span><span>Payment / rate</span><span>Day cost</span><span>CPS</span></div>
      <div className="performance-associate-popover-body">{rows.length ? rows.map((person) => <div className="performance-associate-row" key={`${person.associateId}-${person.name}`}>
        <span><strong>{person.name}</strong><small>{person.associateId}</small>{person.providerIds.some(id => id !== person.associateId) && <details className="performance-associate-ids"><summary>Linked IDs</summary><small>{person.providerIds.filter(id => id !== person.associateId).join(" · ")}</small></details>}{person.paymentSetupStatus !== "Mapped" && <small className="performance-associate-pay-warning">{person.paymentSetupStatus}</small>}</span>
        <span><b>{person.delivered.toLocaleString("en-IN")}</b>{person.assigned != null && <small>{person.assigned.toLocaleString("en-IN")} assigned</small>}</span>
        <span><strong>{person.paymentScheme || "Mapping needs review"}</strong>{person.rates.length ? person.rates.map((rate, index) => <small key={index}>{rate.label}: {money(rate.rate, 2)} · {rate.basis}</small>) : <small>Rate amount unavailable</small>}</span>
        <span><b>{person.costStatus && !person.totalPay ? "Pending" : money(person.totalPay, 2)}</b>{person.costStatus && <small className="performance-associate-pay-warning">{person.costStatus}{person.totalPay != null && person.totalPay > 0 ? " · known cost only" : ""}</small>}</span>
        <span className="performance-associate-cps"><b>{money(person.associateCps, 2)}</b><small>{person.costStatus ? "Pending" : person.cpsShipments === 0 ? "No shipments" : `${person.cpsShipments?.toLocaleString("en-IN") ?? "—"} CPS shipments`}</small><small title="This associate’s day cost divided by all station CPS shipments">Station impact: {money(person.stationCpsImpact, 2)}</small></span>
      </div>) : <p>No associate-level delivery rows are available for this date.</p>}</div>
    </div>
    <div className="performance-associate-popover-foot"><span>{rows.filter(row => row.delivered > 0).length} delivering associates · {rows.filter(row => row.delivered === 0).length} cost-only rows</span><b>{splitTotal.toLocaleString("en-IN")} split delivered</b></div>
    {splitTotal !== total && <p className="performance-associate-pay-warning">Station headline: {total.toLocaleString("en-IN")}. The source counts differ from this split; unresolved identity links or different shipment feeds need reconciliation.</p>}
    <details className="performance-associate-pay-basis"><summary>Rate source &amp; CPS calculation</summary><p className="performance-associate-pay-note">Rates and amounts come from effective-dated ID &amp; pay mapping. Day cost uses the live CPS calculation, including applicable attendance, monthly proration and production minimums—not the full monthly amount or a bank payment.</p><p className="performance-associate-pay-note">CPS shipments = deliveries (including SWA) + customer returns from the CPS feed. Associate CPS = day cost ÷ their CPS shipments. Station CPS impact = day cost ÷ all station CPS shipments. Cost includes associate fixed/MG, variable pay and fuel; excludes vehicle costs, station overhead and seller/MFN activity. Missing or partial cost stays pending, not ₹0.</p></details>
  </div>;
}

function BelowMinimumAllocationBreakdown({ rows, target, date }: { rows: PerformanceAssociateDelivery[]; target: number; date: string }) {
  const belowTarget = rows.filter((person) => person.delivered > MINIMUM_ALLOCATION_EXCEPTION_DELIVERIES && person.delivered < target).sort((left, right) => left.delivered - right.delivered || left.name.localeCompare(right.name));
  return <div className="performance-associate-popover performance-allocation-popover">
    <ReviewDetailsClose label="Close below-minimum allocation details"/>
    <div className="performance-allocation-heading"><div><strong>Below minimum allocation</strong><small>{belowTarget.length} associate{belowTarget.length === 1 ? "" : "s"} below {target.toLocaleString("en-IN")} deliveries on {formatOpsDate(date)} · ≤{MINIMUM_ALLOCATION_EXCEPTION_DELIVERIES} deliveries excluded</small></div><b>Target {target.toLocaleString("en-IN")}</b></div>
    {belowTarget.length ? <div className="performance-allocation-list"><div className="performance-allocation-table-head"><span>Associate</span><span>{formatOpsDate(date)}</span><span>Status</span></div>{belowTarget.map((person) => {
      const mtdAverage = person.mtdActiveDays ? person.mtdDelivered / person.mtdActiveDays : null;
      return <ReviewDetails className="performance-allocation-associate" key={`${person.associateId}-${person.name}`}>
        <summary><span><strong>{person.name}</strong><small>{person.associateId}</small></span><b>{person.delivered.toLocaleString("en-IN")}</b><em>Below {target.toLocaleString("en-IN")}</em></summary>
        <div className="performance-allocation-associate-detail">
          <div className="performance-allocation-mtd-summary"><span>MTD average allocation</span><strong>{mtdAverage == null ? "—" : mtdAverage.toFixed(1)}</strong><small>{person.mtdDelivered.toLocaleString("en-IN")} deliveries / {person.mtdActiveDays} active days · Target {target.toLocaleString("en-IN")}</small></div>
          <div className="performance-allocation-daily-table"><div><span>Date</span><span>Deliveries</span></div>{person.mtdDailyAllocations.length ? person.mtdDailyAllocations.map((day) => <div key={day.date}><span>{formatOpsDate(day.date)}</span><b>{day.delivered.toLocaleString("en-IN")}</b></div>) : <p>No MTD delivery ledger is available for this associate.</p>}</div>
        </div>
      </ReviewDetails>;
    })}</div> : <p className="review-empty">No associates are below the configured minimum allocation.</p>}
  </div>;
}

export function PerformanceReviewDesk(props: Props) {
  const { canAdd, canCompleteStep, canEdit, canEditConnections, canComment, programManager, reviewerEditReopened, isOriginalReviewer, connections, updates, reviewChain, date, error, items, locations, notice, previousReviews, review, reviews, selectedLocation, snapshot, sourceBatchId, sourceType, sourceWeek, steps } = props;
  const selectedCode = selectedLocation.station_code;
  const deliveryAvailable = snapshot.deliveryDataAvailable !== false;
  const belowMinimumAllocation = snapshot.associateDeliveries.filter((person) => person.delivered > MINIMUM_ALLOCATION_EXCEPTION_DELIVERIES && person.delivered < props.allocationTarget);
  const deliveryLabel = deliveryAvailable ? snapshot.deliveredCount.toLocaleString("en-IN") : "Data not loaded";
  const selectedStationKey = stationKey(selectedCode);
  const previousStationReviews = previousReviews.filter((entry) => stationKey(entry.station_code) === selectedStationKey);
  const previousReview = previousStationReviews[0] ?? null;
  const selectedReviewIds = new Set([review?.id, ...previousStationReviews.map((entry) => entry.id)].filter(Boolean));
  const selectedItems = items.filter((item) => selectedReviewIds.has(item.review_id));
  const currentItems = selectedItems.filter((item) => item.review_id === review?.id);
  const itemByMetric = new Map<string, PerformanceReviewItem>();
  for (const item of currentItems) {
    itemByMetric.set(item.metric_key, item);
    const labelKey = stationKey(item.metric_label);
    if (labelKey && !itemByMetric.has(labelKey)) itemByMetric.set(labelKey, item);
  }
  const resolveItem = (metric: ReviewMetric) => isReasonOnlyKey(metric.key) ? itemByMetric.get(metric.key) : itemByMetric.get(metric.key) ?? itemByMetric.get(stationKey(metric.label)) ?? itemByMetric.get(metric.label);
  const carriedActions = selectedItems.filter((item) => item.review_id !== review?.id);
  const disciplineRows = buildDisciplineRca(snapshot, props.utrDiscipline.discipline);
  const codRows = buildCodRca(props.codSnapshot);
  const codRemarkMissing = missingCodRemark(codRows, currentItems);
  const vehicleDetailsRecorded = connections.some((connection) => Boolean(connection.arrival_at && connection.unloading_at));
  const emdRecorded = props.noonEmd.row?.emd_noon_pct != null;
  // Store Health (Dark Store) reviews do not gate completion on Vehicle 1 / noon EMD.
  const requiresVehicleAndEmd = sourceType !== STORE_HEALTH_DAILY_SOURCE;
  const missingReasons = missingDisciplineReasons(disciplineRows, currentItems);
  const { metrics, misses: metricMisses } = buildReviewScorecard(props.metrics);
  const misses = [...metricMisses, ...disciplineRows, ...codRows];
  // Saved RCA must remain visible even when a later source refresh makes its metric green or unavailable.
  const savedOnlyRows: ReviewMetric[] = currentItems
    .filter((item) => {
      const linkedToMiss = misses.some((metric) => metric.key === item.metric_key || (!isReasonOnlyKey(item.metric_key) && stationKey(metric.label) === stationKey(item.metric_label)));
      return !linkedToMiss && Boolean(item.root_cause || item.corrective_action);
    })
    .map((item) => {
      const fromScorecard = metrics.find((metric) => metric.key === item.metric_key || stationKey(metric.label) === stationKey(item.metric_label));
      return fromScorecard ?? {
        actual: item.actual_value == null ? null : Number(item.actual_value),
        direction: item.target_direction === "lower" ? "lower" : "higher",
        key: item.metric_key,
        label: item.metric_label,
        severity: (item.severity === "amber" ? "amber" : "red") as ReviewMetric["severity"],
        short: item.metric_label,
        target: item.target_value == null ? null : Number(item.target_value),
        reasonOnly: isReasonOnlyKey(item.metric_key),
        evidence: isCodRemarkKey(item.metric_key) ? "Saved COD remark and amount · no longer flagged in the current imported position" : isDisciplineRcaKey(item.metric_key) ? "Saved delay reason · no longer flagged in current source data" : undefined
      };
    });
  const rcaRows = [...misses, ...savedOnlyRows];
  const itemsByMetricForRca = new Map<string, PerformanceReviewItem>();
  for (const metric of rcaRows) {
    const item = resolveItem(metric);
    if (item) itemsByMetricForRca.set(metric.key, item);
  }
  const activeStep = review && !review.routing_error ? steps.find((step) => step.review_id === review.id && step.step_order === review.current_step_order) ?? null : null;
  const reviewByStation = new Map(reviews.map((entry) => [stationKey(entry.station_code), entry]));
  const completedCount = locations.filter((location) => reviewByStation.get(stationKey(location.station_code))?.status === "closed").length;
  const inReviewCount = locations.filter((location) => ["open", "in_review"].includes(reviewByStation.get(stationKey(location.station_code))?.status ?? "")).length;
  const notStartedCount = locations.length - completedCount - inReviewCount;
  const selectedSteps = (review
    ? steps.filter((step) => step.review_id === review.id && visibleReviewStep(step))
    : reviewChain.map((step, index) => ({
      id: `route-${index + 1}`,
      review_id: "",
      step_order: index + 1,
      reviewer_user_id: step.reviewerUserId,
      reviewer_name: step.reviewerName,
      reviewer_role: step.reviewerRole,
      routing_source: step.routingSource,
      status: "pending" as const,
      feedback: null,
      completed_at: null,
      bypass_reason: null,
      bypassed_at: null,
      bypassed_by_name: null,
      proxy_reviewer_user_id: null,
      proxy_reviewer_name: null,
      proxy_reason: null,
      proxy_started_at: null
    }))
  ).sort((a,b)=>a.step_order-b.step_order);
  const reviewUpdates = discussionFeedUpdates(updates.filter((update) => update.review_id === review?.id));
  return <PerformanceTrendProvider key={`${selectedCode}-${date}`} station={selectedCode} date={date}><ReviewAttendanceProvider station={selectedCode} date={date}><div className="performance-review-desk">
    {notice ? <div className="performance-review-message success">{notice}</div> : null}
    {error ? <div className="performance-review-message error">{error}</div> : null}
    <section className="ops-control-strip performance-review-control">
      <div className="ops-context-summary"><span>Loaded performance date</span><strong>{formatOpsDate(date)}</strong><small>{selectedCode} · {selectedLocation.station_name || selectedLocation.city || "Station"}</small></div>
      <PerformanceReviewPicker
        date={date}
        locations={locations.map((location) => ({
          code: location.station_code,
          name: location.station_name || location.city || location.station_code,
        }))}
        stationCode={selectedCode}
        clusters={props.reviewClusters ?? []}
        selectedCluster={props.selectedCluster ?? ""}
        canFilterClusters={Boolean(props.canFilterClusters)}
      />
    </section>

    <ReviewDetails className="performance-review-overview"><summary><span><strong>Station reviews · {formatOpsDate(date)}</strong><small>Selected performance day only · {locations.length} permitted stations</small></span><span className="performance-review-overview-counts"><b>{completedCount} done</b><b>{inReviewCount} active</b><b>{notStartedCount} not started</b></span></summary><div>{locations.map(location=>{
      const entry=reviewByStation.get(stationKey(location.station_code));
      const current=entry?steps.find(step=>step.review_id===entry.id&&step.step_order===entry.current_step_order&&step.status==="pending"):null;
      return <article key={location.id}><span><strong>{location.station_code}</strong><small>{formatOpsDate(date)} · {location.station_name||location.city}</small></span><em className={entry?.status||"not-started"}>{entry?.status.replace("_"," ")||"Not started"}</em><p>{entry?.review_summary||"Takeaway pending"}{entry?<small>Started {new Date(entry.started_at).toLocaleString("en-IN",{timeZone:"Asia/Kolkata"})}</small>:null}</p><span><b>{current?.proxy_reviewer_name||current?.reviewer_name||"—"}</b><Link href={reviewLink(date,location.station_code)}>View review →</Link></span></article>;
    })}</div><ReviewDetailsClose label="Close station reviews"/></ReviewDetails>
    <ReviewDetails className="performance-review-overview review-earlier-pending" open={props.pendingExpanded}><summary><span><strong>Earlier pending reviews</strong><small>Before {formatOpsDate(date)} · separate from the selected day</small></span><b>{props.backlog.count} pending</b></summary>
      {props.backlog.error?<p role="alert">{props.backlog.error}</p>:<div>{props.backlog.rows.map(entry=><article key={entry.id}><span><strong>{entry.station_code}</strong><small>Performance {formatOpsDate(entry.source_date)}</small></span><em className="in_review">Pending</em><p>{entry.pending_role}<small>{entry.pending_name||"Manager not linked"}</small></p><span><small>Started {new Date(entry.started_at).toLocaleString("en-IN",{timeZone:"Asia/Kolkata"})}</small><Link href={reviewLink(entry.source_date,entry.station_code)}>Review {formatOpsDate(entry.source_date)} →</Link></span></article>)}{!props.backlog.count?<p className="review-empty">No earlier pending reviews.</p>:null}</div>}
      {props.backlog.count>props.backlog.pageSize?<nav className="review-backlog-pages">{props.backlog.page>1?<Link href={reviewLink(date,selectedCode,props.backlog.page-1)}>← Previous</Link>:null}<span>Page {props.backlog.page} of {Math.ceil(props.backlog.count/props.backlog.pageSize)}</span>{props.backlog.page*props.backlog.pageSize<props.backlog.count?<Link href={reviewLink(date,selectedCode,props.backlog.page+1)}>Next →</Link>:null}</nav>:null}
      <ReviewDetailsClose label="Close earlier pending reviews"/>
    </ReviewDetails>

    <section className="performance-review-statusbar">
      <div><span>Source</span><strong>{sourceType === "amazon_hawkeye_daily" ? "Hawkeye D-1" : sourceType === "daily_edsp_metrics" ? "Daily EDSP" : "Operational data"}</strong></div>
      <div><span>Review</span><strong>{review ? review.status.replace("_", " ") : "Not started"}</strong></div>
      <div><span>Current dependency</span><strong>{activeStep ? `${activeStep.reviewer_role} · ${activeStep.proxy_reviewer_name||activeStep.reviewer_name}${activeStep.proxy_reviewer_name?" (proxy)":""}` : review?.status === "closed" ? "Completed" : "Start review"}</strong></div>
      <div><span>Vehicle 1</span><strong>{vehicleDetailsRecorded ? "Timings recorded" : requiresVehicleAndEmd ? "Details required" : "Optional"}</strong></div>
      <div><span>EMD at 12 p.m.</span><strong>{emdRecorded ? "Recorded" : requiresVehicleAndEmd ? "Details required" : "Optional"}</strong></div>
      {!review && canAdd ? <ReviewActionForm action={startPerformanceReview}><input type="hidden" name="source_date" value={date}/><input type="hidden" name="station_code" value={selectedCode}/><input type="hidden" name="source_type" value={sourceType}/><input type="hidden" name="source_batch_id" value={sourceBatchId ?? ""}/><input type="hidden" name="report_week" value={sourceWeek}/><button id="start-station-review" className="button">Start review</button></ReviewActionForm> : null}
    </section>

    {props.readOnlyPreview && !review ? <div className="alert warning" role="status">Read-only user preview hides Start review. Exit preview and open Review Desk as this user, or have them sign in, to start the review.</div> : null}
    {!review && !canAdd && !props.readOnlyPreview && reviewChain.length ? <div className="alert warning" role="status">Only the first review manager on this route ({reviewChain[0]?.reviewerRole} · {reviewChain[0]?.reviewerName}) or Program Manager can start this review.</div> : null}
    {!review && misses.length ? <div className="performance-review-start-guide"><strong>{misses.length} exceptions need RCA</strong><span>{canAdd ? "Use Start review above, then record RCA and short delay reasons below." : "Start review becomes available once the assigned manager opens this station."}</span></div> : null}
    {review && !reviewUpdates.length && !currentItems.length ? <div className="performance-review-start-guide"><strong>Review started · no inputs saved yet</strong><span>This station is in review, but no RCA, takeaway or discussion has been saved. Add them below, or use Proxy / Skip if you are covering the assigned manager.</span></div> : null}
    {props.routingIssue ? <div className="alert warning" role="status">{props.routingIssue}</div> : null}

    {review ? <PerformanceReviewFlow key={`${review.id}-${review.current_step_order}-${review.updated_at}`} steps={selectedSteps} currentOrder={review.current_step_order} stationLeads={props.stationLeads}/> : <section className="performance-review-flow" aria-label="Review workflow">
      {reviewChain.map((step,index)=><div key={`${step.reviewerUserId}-${index}`}><i>{index+1}</i><span>{step.reviewerRole}<small>{step.reviewerName}</small><small>Reviews with {index>0?reviewChain[index-1].reviewerName:props.stationLeads}</small></span></div>)}
    </section>}
    <p className="review-access-hint">{programManager?"Program Manager · edit and comment at any stage":isOriginalReviewer&&reviewerEditReopened?"Edit access reopened by oversight · you can update RCA, actions and takeaway again":canEditConnections&&!canComment&&!canEdit?"Station access · update vehicle timings and noon EMD; view the full review":canEdit?"Your review · update RCA, actions, takeaway and station timings":canComment?"Your review · add comments and complete your stage":"View the full review · comments open at your review stage"}</p>
    <PerformanceReviewExceptions key={`${selectedCode}-${date}-${review?.updated_at??"not-started"}`} review={review} steps={selectedSteps} canBypass={props.canBypass} canProxy={props.canProxy} canAccessBypass={props.canAccessBypass} canAccessProxy={props.canAccessProxy} canUndoBypass={props.canUndoBypass} canStart={canAdd} hasRoute={Boolean(review||reviewChain.length)} routeLabel={reviewChain.map((step)=>`${step.reviewerRole} · ${step.reviewerName}`).join(" → ") || selectedSteps.map((step)=>`${step.reviewer_role} · ${step.reviewer_name}`).join(" → ")} reviewerEditReopened={Boolean(reviewerEditReopened)} firstReviewerName={reviewChain[0]?.reviewerName ?? selectedSteps.find((step)=>visibleReviewStep(step))?.reviewer_name ?? null}/>

    <nav className="review-section-nav" aria-label="Jump to review section"><a href="#review-performance">Overview</a><a href="#review-station-updates">Vehicle & EMD</a>{rcaRows.length?<a href="#review-rca">RCA & reasons <b>{rcaRows.length}</b></a>:null}<a href="#review-cost">Cost & COD</a><a href="#review-followups">Actions</a>{review?<a href="#review-discussion">Discussion</a>:null}</nav>

    <div className="performance-review-columns">
      <section className="panel performance-review-section" id="review-performance">
        <div className="panel-head"><div><span className="performance-review-kicker">01 · PERFORMANCE</span><h2>Station performance</h2><p className="subtle">Uploaded Amazon metrics, opening discipline and action ownership in one review.</p></div><div className="review-history-actions"><TrendButton group="performance" metric="metric_health" label="Performance"/><strong className={misses.length ? "review-risk" : "review-good"}>{misses.length} exception{misses.length === 1 ? "" : "s"}</strong></div></div>
        <div className="performance-review-facts">
          <ReviewDetails className="performance-fact-card" name="performance-review-fact"><summary><span>Delivered · view split</span><strong>{deliveryLabel}</strong><small>{deliveryAvailable ? `${snapshot.associateDeliveries.filter(person => person.delivered > 0).length} delivering associates / IDs · selected day` : "Selected-day delivery import unavailable"}</small></summary><AssociateDeliveryBreakdown rows={snapshot.associateDeliveries} total={snapshot.deliveredCount}/></ReviewDetails>
          <ReviewDetails className="performance-fact-card" name="performance-review-fact"><summary><span>Average allocation · view split</span><strong>{snapshot.averageAllocation == null ? "—" : snapshot.averageAllocation.toFixed(1)}</strong><small>{deliveryAvailable ? <>{snapshot.deliveredCount.toLocaleString("en-IN")} deliveries / {snapshot.activeFeCount} active FEs <b className={belowMinimumAllocation.length ? "allocation-risk-badge" : "allocation-good-badge"}>{belowMinimumAllocation.length} below {props.allocationTarget.toLocaleString("en-IN")} minimum</b></> : "Selected-day delivery import unavailable"}</small></summary><BelowMinimumAllocationBreakdown rows={snapshot.associateDeliveries} target={props.allocationTarget} date={date}/></ReviewDetails>
          <PerformanceOpeningCard snapshot={snapshot}/>
          <PerformanceEddClearanceCard key={`${selectedCode}-${date}`} data={props.eddClearance} stationCode={selectedCode}/>
          <PerformanceUtrDisciplineCard data={props.utrDiscipline} date={date}/>
          {metrics.length > 0 && <article><span>Metric health</span><strong>{metrics.length - metricMisses.length}/{metrics.length}</strong><small>On target or reference only</small></article>}
          <ReviewAttendanceExceptionsCard/>
        </div>
        {previousReview?.review_summary ? (
          <div className="performance-previous-takeaway">
            <span>
              <strong>Previous review · {formatOpsDate(previousReview.source_date)}</strong>
              <small>{previousReview.status === "closed" ? "Completed" : "Carried forward"}</small>
            </span>
            <p>{previousReview.review_summary}</p>
          </div>
        ) : null}
        <ReviewScorecard key={`${selectedCode}-${date}`} metrics={metrics} missCount={metricMisses.length}/>
        {props.stationTargetsError ? <p role="alert">{props.stationTargetsError}</p> : null}
        <div className="review-station-updates" id="review-station-updates">
          <PerformanceConnections key={`${selectedCode}-${date}`} connections={connections} date={date} stationCode={selectedCode} canEdit={canEditConnections} shipmentCount={snapshot.deliveryDataAvailable ? snapshot.deliveredCount : null}/>
          <PerformanceNoonEmdEntry target={props.stationTargets.emdNoonTarget} entry={props.noonEmd.row} error={props.noonEmd.error} date={date} stationCode={selectedCode} canEdit={canEditConnections}/>
        </div>
        {rcaRows.length ? (
          <PerformanceRcaActions
            key={review?.id ?? `${selectedCode}-${date}-not-started`}
            canEdit={canEdit}
            canEditDiscipline={canEdit || canCompleteStep}
            activeDisciplineKeys={[...disciplineRows, ...codRows].map(row => row.key)}
            date={date}
            itemsByMetric={itemsByMetricForRca}
            rows={rcaRows}
            reviewId={review?.id ?? ""}
            reviewVersion={review?.updated_at ?? ""}
            stationCode={selectedCode}
            reviewStarted={Boolean(review)}
            startControl={!review && canAdd && !props.readOnlyPreview ? <ReviewActionForm action={startPerformanceReview}><input type="hidden" name="source_date" value={date}/><input type="hidden" name="station_code" value={selectedCode}/><input type="hidden" name="source_type" value={sourceType}/><input type="hidden" name="source_batch_id" value={sourceBatchId ?? ""}/><input type="hidden" name="report_week" value={sourceWeek}/><button className="button">Start review & add RCA</button></ReviewActionForm> : undefined}
            editHint={!canEdit ? canCompleteStep ? "You can add short delay reasons and COD remarks. Performance RCA is editable by the first-stage reviewer or authorised oversight." : "View only at this stage. The assigned reviewer or authorised oversight can update these entries." : undefined}
          />
        ) : null}
        <PerformanceCarriedActions items={carriedActions} previous={previousStationReviews} review={review} canUpdate={props.canManageActions} selectedDate={date}/>
        {review && canEdit ? (
          <ReviewActionForm key={`takeaway-${review.id}`} action={savePerformanceReviewOperations} className="performance-operations-form">
            <input type="hidden" name="review_id" value={review.id}/>
            <input type="hidden" name="source_date" value={date}/>
            <input type="hidden" name="station_code" value={selectedCode}/>
            <input type="hidden" name="review_version" value={review.updated_at}/>
            <label className="wide">Review takeaway<textarea name="review_summary" defaultValue={review.review_summary ?? ""} placeholder="Only the key conclusion or escalation"/></label>
            <button className="button secondary">Save takeaway</button>
          </ReviewActionForm>
        ) : review ? (
          <div className="review-takeaway-readonly">
            <strong>Review takeaway</strong>
            <p>{review.review_summary || "Awaiting the first manager’s review."}</p>
          </div>
        ) : null}
      </section>

      <section className="panel performance-review-section performance-cps-review" id="review-cost">
        <PerformanceCodPending key={`${selectedCode}-${props.codSnapshot.batchId}`} snapshot={props.codSnapshot} remarkSaved={Boolean(itemByMetric.get(COD_REMARK_KEY)?.root_cause?.trim())}/>
        <div className="panel-head"><div><span className="performance-review-kicker">02 · CPS</span><h2>Cost and allocation</h2><p className="subtle">Click a card for its 7-day, 14-day or MTD history. Use i for the selected-day details.</p></div></div>
        <div className="performance-cps-cards">
          <CostTrendCard metric="salary_da_cps" label="Salary DA CPS" value={money(snapshot.salaryDaCps, 2)} summary={`${money(snapshot.salaryDaCost)} total`}><p><span>Per-shipment / variable</span><b>{money(snapshot.variableDaPay)}</b></p><p><span>MG / salary</span><b>{money(snapshot.mgSalaryPay)}</b></p><p><span>Kilometre / fuel</span><b>{money(snapshot.fuelPay)}</b></p><p><span>FE payment setup gaps</span><b>{snapshot.unmappedFeCount}</b></p></CostTrendCard>
          <CostTrendCard metric="ad_hoc_van" label="Ad-hoc van" value={money(snapshot.adHocVanCost)} summary={`${snapshot.adHocVanRequests.length} van${snapshot.adHocVanRequests.length === 1 ? "" : "s"} · ${snapshot.deliveredCount.toLocaleString("en-IN")} total delivered`}>
            {snapshot.adHocVanRequests.length ? snapshot.adHocVanRequests.map((request) => <p key={request.requestNo}><span>{request.requestNo} · {request.head}<small>{request.reason}</small></span><b>{money(request.amount)}</b></p>) : <p><span>No ad-hoc van recorded</span><b>₹0</b></p>}
          </CostTrendCard>
          <CostTrendCard metric="ad_hoc_da" label="Ad-hoc DA" value={money(snapshot.adHocDaCost)} summary={`${snapshot.adHocDaRequests.length} approved request${snapshot.adHocDaRequests.length === 1 ? "" : "s"}`}>
            {snapshot.adHocDaRequests.length ? snapshot.adHocDaRequests.map((request) => <p key={request.requestNo}><span>{request.requestNo} · {request.head}<small>{request.reason}</small></span><b>{money(request.amount)}</b></p>) : <p><span>No approved ad-hoc DA request</span><b>₹0</b></p>}
          </CostTrendCard>
          <CostTrendCard metric="daily_cps" label="Daily CPS" value={money(snapshot.dailyCps, 2)} summary={`${money(snapshot.dayCost)} total cost`}>
            {snapshot.costBreakdown.length ? snapshot.costBreakdown.map((line, index) => <p key={`${line.head}-${line.subHead}-${index}`}><span>{line.head} · {line.subHead}<small>{line.source}</small></span><b>{money(line.amount)}<small>{money(line.cps, 2)} CPS</small></b></p>) : <p><span>No cost breakup loaded</span><b>—</b></p>}
          </CostTrendCard>
          <CostTrendCard metric="mtd_cps" label="MTD CPS" value={money(snapshot.mtdCps, 2)} summary={`${money(snapshot.mtdCost)} / ${snapshot.mtdDelivery.toLocaleString("en-IN")} delivered`}><p><span>Month-to-date cost</span><b>{money(snapshot.mtdCost)}</b></p><p><span>Month-to-date delivery</span><b>{snapshot.mtdDelivery.toLocaleString("en-IN")}</b></p><p><span>Includes configured DA, UTR, van, fuel, rent and other heads</span><b>All heads</b></p></CostTrendCard>
          <CostTrendCard metric="allocation" label="Allocation" value={snapshot.averageAllocation == null ? "—" : snapshot.averageAllocation.toFixed(1)} summary={`${snapshot.deliveredCount.toLocaleString("en-IN")} deliveries / ${snapshot.activeFeCount} FEs`}><p><span>Delivered shipments</span><b>{snapshot.deliveredCount.toLocaleString("en-IN")}</b></p><p><span>Active FE IDs</span><b>{snapshot.activeFeCount}</b></p></CostTrendCard>
        </div>
        <PerformanceVanFuel key={`fuel-${selectedCode}-${date}`} station={selectedCode} date={date}/>
        <div className="performance-cps-note"><strong>Cost completeness</strong><span>Values appear only when their source is loaded or configured. Missing rent, UTR or payment mappings remain visible as a data gap; OpsPulse does not estimate them.</span><Link href="/cps/inputs">Open CPS inputs →</Link></div>
      </section>
    </div>

    <PerformanceFollowups key={`${selectedCode}-${date}`} review={review} date={date} rows={props.followups.rows} count={props.followups.count} error={props.followups.error} canAdd={canEdit} canUpdate={props.canManageActions}/>
    {review ? <section className="review-discussion" id="review-discussion">
      <header><div><h3>Review discussion</h3><p>{review.status === "closed" ? "Review completed · all inputs remain visible" : activeStep ? `${activeStep.proxy_reviewer_name||activeStep.reviewer_name} reviews with ${selectedSteps.findIndex(step=>step.id===activeStep.id)>0?selectedSteps[selectedSteps.findIndex(step=>step.id===activeStep.id)-1].reviewer_name:props.stationLeads}` : "Review manager not assigned"}</p></div><span>{reviewUpdates.length} updates</span></header>
      {review.status !== "closed" && requiresVehicleAndEmd && (!vehicleDetailsRecorded || !emdRecorded) ? <p className="review-delay-required review-vehicle-required-note"><a href="#review-station-updates">Vehicle 1 arrival, unloading, and EMD at 12 p.m. are required</a> before completing this review.</p> : null}
      {review.status !== "closed" && missingReasons.length ? <p className="review-delay-required"><a href="#review-rca">{missingReasons.length} delay reason{missingReasons.length === 1 ? "" : "s"} required in RCA</a> before completing this review.</p> : null}
      {review.status !== "closed" && codRemarkMissing ? <p className="review-delay-required"><a href="#review-cod-remark">COD pending 2+ days · reason / remark required</a> before completing this review.</p> : null}
      {review.status !== "closed" && props.codSnapshot.error ? <p className="review-delay-required">COD ageing could not be verified. Refresh the COD report before completing this review.</p> : null}
      {canComment || canCompleteStep ? <ReviewActionForm key={review.id} action={savePerformanceReviewComment} className="review-comment-form" resetOnSuccess>
        <input type="hidden" name="review_id" value={review.id}/><input type="hidden" name="source_date" value={date}/><input type="hidden" name="station_code" value={selectedCode}/><input type="hidden" name="step_id" value={activeStep?.id ?? ""}/>
        <label>Your review input<textarea name="feedback" maxLength={4000} placeholder="Add context, feedback or the next follow-up…" rows={2}/></label>
        <div className="review-comment-buttons">{canComment ? <button className="button secondary" name="intent" value="comment">Save comment</button> : null}{canCompleteStep ? <button className="button" name="intent" value="complete">Complete my review →</button> : null}</div>
      </ReviewActionForm> : <p className="review-empty">All comments are visible here. Only the assigned manager can complete the current stage.</p>}
      <div className="review-comment-feed">{reviewUpdates.length ? reviewUpdates.map(update=><article key={update.id}>
        <header><strong>{update.author_name || "Recorded update"}</strong><span>{update.author_role || update.stage_label || "Review"}</span><time dateTime={update.created_at}>{new Intl.DateTimeFormat("en-IN",{timeZone:"Asia/Kolkata",day:"2-digit",month:"short",hour:"2-digit",minute:"2-digit"}).format(new Date(update.created_at))}</time></header>
        <>{update.stage_label === "People routing" ? <details><summary>People mapping update · view details</summary><p>{update.note}</p></details> : <p>{update.note}</p>}</>
      </article>) : <p className="review-empty">No comments yet.</p>}</div>
    </section> : null}
  </div></ReviewAttendanceProvider></PerformanceTrendProvider>;
}
