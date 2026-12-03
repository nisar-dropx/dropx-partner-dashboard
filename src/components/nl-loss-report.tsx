import { LossPeriodClose } from "./loss-period-close";
import { LossStationTable } from "./loss-station-table";
import { OpsLossCases } from "./ops-loss-cases";
import type { LossFact } from "@/lib/ops-pulse/loss-station-summary";
import { LossMultiFilter } from "./loss-list-controls";
import { lossFilterValues } from "@/lib/ops-pulse/loss-list-controls";
import Link from "next/link";
import { NlLossRefresh } from "./nl-loss-refresh";
import { LossHeader, type LossTab } from "@/components/loss-header";
export { LossHeader };
import { NlLossCases } from "./nl-loss-cases";
import { NlRecoveryDownloadButton } from "./nl-recovery-download-modal";
import { LossWorkbook } from "./loss-workbook";
import { ALL_PERIODS, type NlView } from "@/lib/ops-pulse/nl-loss";
import styles from "./nl-loss.module.css";

export const LOSSES_PATH = "/team-ops/losses";
const money = (n: number) =>
  new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
  }).format(n);
const time = (s: string | null | undefined) =>
  s
    ? new Date(s).toLocaleString("en-IN", {
        timeZone: "Asia/Kolkata",
        day: "numeric",
        month: "short",
        hour: "numeric",
        minute: "2-digit",
      })
    : "Not checked";

/** NL has two data sets in Cloak: the month still in dispute, and the months Amazon has closed. */
export function NlViewSwitch({ active, source = "nl" }: { active: "live" | "historic"; source?: "nl" | "slp" }) {
  const views = [
    { key: "live", label: "Initial · pending", hint: "Awaiting a final decision" },
    { key: "historic", label: "Final · recovery", hint: "Confirmed outcomes and recovery" },
  ] as const;
  return (
    <nav className={styles.viewSwitch} aria-label={`${source.toUpperCase()} stage`}>
      {views.map((v) => (
        <Link
          key={v.key}
          href={`${LOSSES_PATH}/${source}?view=${v.key === "live" ? "initial" : "final"}`}
          className={active === v.key ? styles.activeView : undefined}
          aria-current={active === v.key ? "page" : undefined}
        >
          <strong>{v.label}</strong>

        </Link>
      ))}
    </nav>
  );
}

const COPY = {
  nl: {
    key: "nl",
    eyebrow: "Team Ops · Monthly recovery",
    title: "NL loss",
    intro:
      "Final recoverable cases from Cloak. Review the loss, then record the station recovery plan.",
    period: "Recovery month",
    value: "Recoverable loss",
    valueHint: "Amazon’s final recoverable value",
    decision: "Recoverable only",
    footer:
      "Months are retained separately as Cloak publishes them. A recovery plan records responsibility and the payroll month it is deducted in.",
  },
  slp_initial: {
    key: "slp-initial",
    eyebrow: "Team Ops · SLP recovery",
    title: "SLP · Initial recovery",
    intro:
      "Amazon’s first recovery list for the period. Assign each amount to the responsible employees.",
    period: "Loss month / period",
    value: "Initial recovery",
    valueHint: "From the EDSP SLP Initial Recovery File",
    decision: "SLP Initial file",
    footer:
      "Initial and Final list the same case, so a plan saved here is the plan shown on SLP Final. If the Final amount differs, the case is flagged for review.",
  },
  slp_final: {
    key: "slp-final",
    eyebrow: "Team Ops · SLP recovery",
    title: "SLP · Final recovery",
    intro:
      "The settled recovery for the period. Assign each amount to the responsible employees.",
    period: "Loss month / period",
    value: "Final recovery",
    valueHint: "From the EDSP SLP Final Recovery File",
    decision: "SLP Final file",
    footer:
      "SLP Initial is a report only, so employees are assigned here. A plan saved on Initial before that change is kept; a changed Final amount is flagged for review.",
  },
} as const;

export function NlLossReport({
  view: v,
  tabs, facts, ledgerReady,
}: {
  view: NlView;
  tabs: LossTab[]; facts: LossFact[]; ledgerReady: boolean;
}) {
  const copy = COPY[v.kind];
  const initial = v.kind === "slp_initial";
  const base = `${LOSSES_PATH}/${copy.key}`;
  const params = (station: string) => {
    const q = new URLSearchParams();
    if (v.kind === "nl") q.set("view", "historic");
    if (v.month) q.set(v.periodParam, v.month);
    if (v.cluster) q.set("cluster", v.cluster);
    if (v.reason) q.set("reason", v.reason);
    if (v.sort) q.set("sort", v.sort);
    if (station) q.set("station", station);
    return q;
  };
  const href = (station: string) => `${base}?${params(station)}`;
  const periodLabel = v.month === ALL_PERIODS ? "All periods" : lossFilterValues(v.month).map(value => v.periodOptions.find(p => p.value === value)?.label || value).join(" · ") || `No ${copy.period.toLowerCase()} available`;
  const workbookQuery = params(v.station);
  workbookQuery.set("kind", v.kind);
  return (
    <main className={styles.workspace}>
      <LossHeader
        eyebrow={copy.eyebrow}
        title={v.kind === "nl" ? copy.title : "SLP loss"}
        intro={initial ? "Awaiting a final SLP outcome. Recovery is assigned after Final." : copy.intro}
        tabs={tabs}
        active={copy.key}
      />
      <NlViewSwitch active={initial ? "live" : "historic"} source={v.kind === "nl" ? "nl" : "slp"} />
      <div className={styles.context}>
        <span>Latest check: {time(v.checked)}</span>
        {v.canRefresh ? <NlLossRefresh /> : null}
        {v.canMaster ? (
          <Link href="/master/loss-recovery">Loss Recovery Master ↗</Link>
        ) : null}
      </div>
      {v.failure ? (
        <div className={styles.notice} role="status">
          The latest refresh did not complete ({time(v.failure.finished_at)}).
          Showing the last successful data.
          <details>
            <summary>Refresh details</summary>
            {v.failure.error}
          </details>
        </div>
      ) : null}
      <form className={styles.filters} action={base}>
        {v.kind === "nl" ? (
          <input type="hidden" name="view" value="historic" />
        ) : null}
        <LossMultiFilter key={`period:${v.month}`} name={v.periodParam} label={copy.period} value={v.month === ALL_PERIODS ? "" : v.month || ""} options={v.periodOptions.filter(p => p.value !== ALL_PERIODS)} allLabel="All periods" emptyValue="all" alwaysSearch />
        <input type="hidden" name="periodFallback" value="all" />
        <LossMultiFilter key={`cluster:${v.cluster}`} name="cluster" label="Cluster / AOM" value={v.cluster} options={v.clusterOptions} allLabel="All my clusters" />
        <LossMultiFilter key={`station:${v.station}`} name="station" label="Station" value={v.station} options={v.stations.map(s => ({ value: s.source_code, label: `${s.station_code} · ${s.station_name}` }))} allLabel="All my stations" />
        <LossMultiFilter key={`reason:${v.reason}`} name="reason" label="Loss reason" value={v.reason} options={v.reasons.map(r => ({ value: r, label: r }))} allLabel="All reasons" />
        <button className={styles.primary}>Apply filters</button>
        <Link
          href={v.kind === "nl" ? `${base}?view=historic` : base}
          className={styles.button}
        >
          Reset
        </Link>
      </form>

      <div className={styles.monthLine}>
        <h2>{periodLabel}</h2>
        <span>
          {copy.decision} · Source refreshed {time(v.monthLastSeen)}
        </span>
      </div>
      {!initial ? <LossPeriodClose key={`${v.kind}:${v.month}:${v.station}:${v.cluster}`} report={v.kind==="nl"?"nl":"slp"}
        period={v.month!==ALL_PERIODS&&lossFilterValues(v.month).length===1?lossFilterValues(v.month)[0]!:null}
        label={periodLabel} stations={v.closureStations} closures={v.closures} canClose={v.canApprove}/> : null}
      {!ledgerReady && !initial ? <p className={styles.notice}>Payroll collections are unavailable; recovery amounts are incomplete.</p> : null}
      {!initial && !v.station && v.cases.length ? (
        <section className={styles.panel}>
          <div className={styles.panelHead}>
            <div>
              <h2>Download recovery cases</h2>
              <p>
                {v.cases.length} cases across your filtered stations ·{" "}
                {money(v.cases.reduce((sum, c) => sum + Number(c.amount || 0), 0))}
              </p>
            </div>
            <div className={styles.toolbar}>
              <NlRecoveryDownloadButton
                cases={v.cases}
                month={v.month || ""}
                outcomes={v.outcomes}
                filePrefix={v.kind === "slp_final" ? "slp-recovery" : "nl-recovery"}
              />
            </div>
          </div>
        </section>
      ) : null}
      <LossStationTable facts={facts} title={initial ? "Station initial overview" : "Station recovery overview"} initial={initial} href={href(v.station)} showRedisputeBreakdown={!initial && v.showRedisputeBreakdown}/>
      {!initial && v.totals.length ? <details className={styles.compactDetails}><summary>Bulk recovery update</summary><LossWorkbook kind={v.kind} query={workbookQuery.toString()} canUpload={v.canEdit} scope={v.station || "your stations"}/></details> : null}
      {v.station ? (
        <div className={styles.context}>
          <Link href={href("")}>← All station totals</Link>
          <span>Stations {lossFilterValues(v.station).join(", ")}</span>
        </div>
      ) : null}
      {v.station && initial ? <OpsLossCases report="slp" station={v.station} stationName={null} closeHref={href("")} fileLabel="slp-initial" showPeriod rows={v.cases.map(c=>({case_key:c.case_key,tid:c.details.tid || null,tid_approximate:!!c.details.tid_approximate,station_code:c.station_code,amount:c.amount,case_status:c.source_status,category:c.details.category||null,sub_category:c.details.sub_category||null,impact_date:c.details.impact_date||null,closed_date:c.details.closed_date||null,da_name:c.details.da_name||null,remarks:c.details.remarks||null,period:c.details.period||c.month,extra:c.details.extra||{}}))}/> : null}
      {v.station && !initial ? (
        <NlLossCases
          key={[v.kind, v.month, v.station, v.reason, v.phase].join(":")}
          initialStatus={v.phase}
          cases={v.cases}
          latestMonth={v.latestMonth}
          outcomes={v.outcomes}
          settings={v.settings}
          canEdit={v.canEdit}
          canRecovered={v.canRecovered}
          canApprove={v.canApprove}
          showPeriod={v.month === ALL_PERIODS || lossFilterValues(v.month).length > 1}
          showRedisputeBreakdown={v.showRedisputeBreakdown}
        />
      ) : null}
      <p className={styles.footer}>{initial ? "Initial is a report only. Confirmed SLP cases move to Final for recovery." : copy.footer}</p>
    </main>
  );
}
