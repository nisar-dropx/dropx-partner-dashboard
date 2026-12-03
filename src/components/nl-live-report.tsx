import { LossStationTable } from "./loss-station-table";
import { LossPeriodClose } from "./loss-period-close";
import type { LossFact } from "@/lib/ops-pulse/loss-station-summary";
import { LossWorkbook } from "./loss-workbook";
import { LossMultiFilter } from "./loss-list-controls";
import { lossFilterValues } from "@/lib/ops-pulse/loss-list-controls";
import Link from "next/link";
import type { LossTab } from "@/components/ops-loss-report";
import { LossHeader, LOSSES_PATH, NlViewSwitch } from "./nl-loss-report";
import { NlLiveCases } from "./nl-live-cases";
import { NlRecoveryDownloadButton } from "./nl-recovery-download-modal";
import { monthLabel } from "@/lib/ops-pulse/nl-loss-policy";
import {
  STAGE_COPY,
  WINDOW_STAGES,
  daysUntil,
} from "@/lib/ops-pulse/nl-dispute-policy";
import type { NlLiveView } from "@/lib/ops-pulse/nl-live";
import { formatOpsDate, formatOpsDateTime } from "@/lib/ops-pulse/date-format";
import styles from "./nl-loss.module.css";

const money = (n: number) =>
  new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(n);
const day = (date: string) => formatOpsDate(date);
const time = (s: string | null) => (s ? formatOpsDateTime(s) : "Not checked");
const left = (days: number) =>
  days < 0
    ? "Closed"
    : days === 0
      ? "Closes today"
      : days === 1
        ? "Closes tomorrow"
        : `${days} days left`;

/** The month Cloak is still deciding: where the window stands, and what each station still owes. */
export function NlLiveReport({
  view: v,
  tabs, facts, ledgerReady,
}: {
  view: NlLiveView;
  tabs: LossTab[]; facts: LossFact[]; ledgerReady: boolean;
}) {
  const isFinal = v.stageView === "final";
  const viewKey = isFinal ? "historic" : "live";
  const base = `${LOSSES_PATH}/nl`;
  const href = (next: { station?: string; phase?: string }) => {
    const q = new URLSearchParams({ view: viewKey });
    if (v.month) q.set("month", v.month);
    if (v.cluster) q.set("cluster", v.cluster);
    if (v.reason) q.set("reason", v.reason);
    if (v.sort) q.set("sort", v.sort);
    const station = next.station ?? v.station;
    if (station) q.set("station", station);
    const phase = next.phase ?? v.phase;
    if (phase) q.set("phase", phase);
    return `${base}?${q}`;
  };
  const current = v.stage.stage;
  const stationOwes = current === "eDSP1" || current === "eDSP2";
  return (
    <main className={styles.workspace}>
      <LossHeader
        eyebrow="Team Ops · Losses"
        title="NL loss"
        intro={isFinal ? "Confirmed outcomes. Assign recovery for recoverable cases." : "Pending decisions. Dispute or respond within the source window."}
        tabs={tabs}
        active="nl"
      />
      <NlViewSwitch active={viewKey} />
      {isFinal?<p className={styles.hint}><Link href="/team-ops/losses/recovery-updates">Pending recovery updates → all loss months</Link></p>:null}
      {!v.ready ? (
        <div className={styles.notice} role="status">
          The live dispute view is being enabled. Recovery for closed months
          is available under Historic.
        </div>
      ) : !v.month ? (
        <section className={styles.panel}>
          <p className={styles.empty}>
            No cases in this section for your stations. Check the other section for pending or final cases.
          </p>
        </section>
      ) : (
        <>
          {!isFinal ? <details className={styles.compactDetails}><summary>Dispute dates · {monthLabel(v.month)}</summary><section className={styles.window} aria-label="Dispute window">
            <div className={styles.windowHead}>
              <div>
                <h2>{monthLabel(v.month)} losses</h2>
                <span>
                  Cloak checked {time(v.checked)}
                  {v.months.length > 1
                    ? ` · ${v.months.length} open months`
                    : ""}
                </span>
              </div>
              {current && current !== "Completed" && v.stage.deadline ? (
                <div
                  className={`${styles.countdown} ${stationOwes ? ((v.stage.daysLeft ?? 9) <= 2 ? styles.bad : styles.warn) : styles.info}`}
                >
                  <strong>{left(v.stage.daysLeft ?? 0)}</strong>
                  <span>
                    {STAGE_COPY[current].title} · until {day(v.stage.deadline)}
                  </span>
                </div>
              ) : current === "Completed" ? (
                <div className={`${styles.countdown} ${styles.muted}`}>
                  <strong>Reviews complete</strong>
                  <span>Confirmed cases appear in Final</span>
                </div>
              ) : (
                <div className={`${styles.countdown} ${styles.muted}`}>
                  <strong>Deadlines pending</strong>
                  <span>Cloak has not published this month’s dates yet</span>
                </div>
              )}
            </div>
            <ol className={styles.timeline}>
              {WINDOW_STAGES.map((stage) => {
                const date = v.window[stage];
                const state =
                  current === stage
                    ? "now"
                    : date && daysUntil(date) < 0
                      ? "past"
                      : "next";
                return (
                  <li key={stage} data-state={state}>
                    <i aria-hidden />
                    <div>
                      <strong>{STAGE_COPY[stage].title}</strong>
                      <span>
                        {STAGE_COPY[stage].owner === "station"
                          ? "Stations"
                          : "Amazon"}{" "}
                        · {date ? `until ${day(date)}` : "date pending"}
                      </span>
                      <small>{STAGE_COPY[stage].detail}</small>
                    </div>
                  </li>
                );
              })}
            </ol>
          </section>
          </details> : null}
          {!isFinal && v.canDesk && v.deskQueue ? (
            <div className={styles.workbook}>
              <div>
                <strong>
                  Cloak desk · {v.deskQueue} request
                  {v.deskQueue === 1 ? "" : "s"} to file
                </strong>
                <span>
                  Disputes normally file in Cloak on submit. These are still
                  waiting — open a case to retry filing, or mark accepted losses
                  filed by hand. They also clear on the next hourly Cloak check.
                </span>
              </div>
              <a
                className={styles.button}
                href={`/api/ops-pulse/losses/disputes/queue?month=${v.month}`}
              >
                Download filing queue
              </a>
            </div>
          ) : null}
          <form className={styles.filters} action={base}>
            <input type="hidden" name="view" value={viewKey} />
            {isFinal ? <LossMultiFilter key={`month:${v.month}`} name="month" label="Loss month" value={v.month === "all" ? "" : v.month} options={v.months.map(value=>({value,label:monthLabel(value)}))} allLabel="All months" emptyValue="all" alwaysSearch /> : v.months.length > 1 ? (
              <label>
                Loss month
                <select name="month" defaultValue={v.month} key={v.month}>
                  {v.months.map((m) => (
                    <option key={m} value={m}>
                      {monthLabel(m)}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            <LossMultiFilter key={`cluster:${v.cluster}`} name="cluster" label="Cluster / AOM" value={v.cluster} options={v.clusterOptions} allLabel="All my clusters" />
            <LossMultiFilter key={`station:${v.station}`} name="station" label="Station" value={v.station} options={v.stations.map(s => ({ value: s.source_code, label: `${s.station_code} · ${s.station_name}` }))} allLabel="All my stations" />
            <LossMultiFilter key={`reason:${v.reason}`} name="reason" label="Loss reason" value={v.reason} options={v.reasons.map(r => ({ value: r, label: r }))} allLabel="All reasons" />
            <button className={styles.primary}>Apply filters</button>
            <Link href={`${base}?view=${viewKey}`} className={styles.button}>
              Reset
            </Link>
          </form>
          {isFinal ? <LossPeriodClose key={`${v.month}:${v.station}:${v.cluster}`} report="nl"
            period={v.month !== "all" && lossFilterValues(v.month).length === 1 ? v.month : null} label={v.month !== "all" && lossFilterValues(v.month).length === 1 ? monthLabel(v.month) : "Selected months"} stations={v.closureStations}
            closures={v.closures} canClose={v.canApprove}/> : null}
          {isFinal && v.totals.length ? <details className={styles.compactDetails}><summary>Bulk recovery update</summary><LossWorkbook kind="nl" query={new URLSearchParams({ kind: "nl", month: v.month, station: v.station || "", cluster: v.cluster || "", reason: v.reason || "" }).toString()} canUpload={v.canDispute} scope={v.station ? `stations ${v.station}` : "your stations"} /></details> : null}
          {!ledgerReady && isFinal ? <p className={styles.notice}>Payroll collections are unavailable; recovery amounts are incomplete.</p> : null}
          {isFinal && !v.station && v.cases.length ? (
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
                    month={v.month}
                    outcomes={v.outcomes}
                    filePrefix="nl-recovery"
                    label="Download CSV"
                  />
                </div>
              </div>
            </section>
          ) : null}
          <LossStationTable facts={facts} title={isFinal ? "Station recovery updates" : "Station dispute overview"} initial={!isFinal} href={href({})} showRedisputeBreakdown={isFinal && v.showRedisputeBreakdown}/>
          {v.station ? (
            <>
              <div className={styles.context}>
                <Link href={href({ station: "", phase: "" })}>
                  ← All station totals
                </Link>
                <span>Stations {lossFilterValues(v.station).join(", ")}</span>
              </div>
              <NlLiveCases
                key={[viewKey, v.month, v.station, v.reason].join(":")}
                stageView={isFinal ? "final" : "initial"}
                month={v.month}
                latestMonth={v.latestMonth}
                cases={v.cases}
                window={v.window}
                initialPhase={v.phase}
                canDispute={v.canDispute}
                canDesk={v.canDesk}
                canApprove={v.canApprove}
                outcomes={v.outcomes}
                settings={v.settings}
                canRecovered={v.canRecovered}
                showRedisputeBreakdown={v.showRedisputeBreakdown}
              />
            </>
          ) : null}
          <p className={styles.footer}>
            Cases refresh from Cloak every hour. Confirmed outcomes appear in Final; pending decisions stay in Initial.
          </p>
        </>
      )}
    </main>
  );
}
