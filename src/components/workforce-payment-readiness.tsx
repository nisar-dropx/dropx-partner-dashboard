"use client";

import { useMemo, useState, type ComponentType } from "react";
import { facetRows } from "@/lib/dependent-filters";
import { providerMappingHref } from "@/lib/provider-mapping-navigation";
import { WORKFORCE_PAYOUT_FILTER_NONE } from "@/lib/workforce-payout-filters";
import { paymentReadiness, type ReadinessOptions, type SourceGap } from "@/lib/workforce-payment-readiness";
import type { WorkforcePayoutRow } from "./workforce-payout-table";
import styles from "./workforce-payment-readiness.module.css";

type Props = {
  rows: WorkforcePayoutRow[]; options: ReadinessOptions; month: string;
  loading: boolean; failed: boolean; onOpen: (id: string) => void;
  Filter: ComponentType<{ label: string; allLabel: string; options: string[]; selected: string[]; onChange: (selection: string[]) => void }>;
};
const currency = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 0 });
const money = (n: number) => currency.format(n);
const days = (dates: string[]) => dates.map(d => d.slice(-2)).join(", ");
const selectable = (values: string[]) => values.filter(v => v !== WORKFORCE_PAYOUT_FILTER_NONE);
const reasons = { prior: "No monthly report", detail: "Delivery detail only", excluded: "Excluded units" };
function groupGaps(gaps: SourceGap[]) {
  const groups = new Map<string, SourceGap[]>();
  for (const gap of gaps) {
    const key = JSON.stringify([gap.station, gap.provider, gap.kind, gap.member]);
    const values = groups.get(key) ?? [];
    values.push(gap);
    groups.set(key, values);
  }
  return Array.from(groups, ([key, values]) => ({
    ...values[0], key, dates: [...new Set(values.flatMap(g => g.day ? [g.day] : []))].sort(),
    units: values.reduce((n, g) => n + Number(g.units), 0)
  }));
}

export function PaymentReadiness({ rows, options, month, loading, failed, onOpen, Filter }: Props) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"Attention" | "All payouts" | "Source checks">("Attention");
  const [stations, setStations] = useState<string[]>([]);
  const [payoutReasons, setPayoutReasons] = useState<string[]>([]);
  const [sourceReasons, setSourceReasons] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState("Amount");
  const audit = useMemo(() => paymentReadiness(rows, options), [rows, options]);
  const groups = useMemo(() => groupGaps(options.sources?.gaps ?? []), [options.sources]);
  const source = tab === "Source checks";
  const reasonsSelected = source ? sourceReasons : payoutReasons;
  const setReasons = source ? setSourceReasons : setPayoutReasons;
  const term = search.trim().toLowerCase();
  const payouts = useMemo(() => facetRows(audit.results, {
    station: { selected: stations, values: e => e.row.location },
    reason: { selected: reasonsSelected, values: e => e.issues.length ? e.issues.map(i => i.reason) : [e.state] }
  }, e => (tab === "All payouts" || e.issues.length > 0) &&
    [e.row.name, e.row.dropxId, e.row.providerMemberId, e.row.location].join(" ").toLowerCase().includes(term)),
  [audit, tab, stations, reasonsSelected, term]);
  const feeds = useMemo(() => facetRows(groups, {
    station: { selected: stations, values: g => g.station },
    reason: { selected: reasonsSelected, values: g => reasons[g.kind] }
  }, g => [g.station, g.provider, g.member].join(" ").toLowerCase().includes(term)),
  [groups, stations, reasonsSelected, term]);
  const facet = source ? feeds : payouts;
  const affectedStations = useMemo(() => new Set(groups.map(g => g.station)).size, [groups]);
  const entries = useMemo(() => [...payouts.rows].sort((a,b) => sort === "Station"
    ? a.row.location.localeCompare(b.row.location) : sort === "Name"
      ? a.row.name.localeCompare(b.row.name) : b.row.netAmount - a.row.netAmount), [sort, payouts]);
  const reviewUrl = "/provider-id-mapping?view=review&month=" + month;
  return <section className={styles.panel} aria-label="Payment readiness">
    <button type="button" className={styles.toggle} aria-expanded={open} onClick={() => setOpen(!open)}>
      <strong>Payment readiness</strong>
      <b>{audit.attention} of {rows.length} need attention</b>
      <span>{money(audit.flaggedNet)} net on flagged rows</span>
      <span>{options.sources ? affectedStations + " stations with source checks" : "Source checks unavailable"}</span>
      <span role="status">{loading ? "Checking bank status…" : failed || options.limited || !options.sources || audit.incomplete
        ? "Checks incomplete" : "Advisory only"}</span>
      <strong>{open ? "Hide ▴" : "Review ▾"}</strong>
    </button>
    {open && <div className={styles.body}>
      <div className={styles.note}>
        {source ? "All permitted stations through yesterday. Check transfers, separate payments and documented exclusions before correcting a report."
          : "Uses filtered worksheet rows. Each payout counts once. A flag does not change pay or authorise release."}
        {options.sources?.clearanceOff && " Loss clearance is optional under the current policy."}
        {!options.sources && " Source checks failed. Refresh the worksheet to retry."}
        {failed && " Retry missing payment statuses below."}
      </div>
      <div className={styles.tools}>
        {(["Attention", "All payouts", "Source checks"] as const).map(t => <button type="button" key={t}
          aria-pressed={t === tab} onClick={() => setTab(t)}>
          {t} · {t === "Attention" ? audit.attention : t === "All payouts" ? rows.length : options.sources ? groups.length : "—"}
        </button>)}
        <input type="search" aria-label="Search payment checks" placeholder={source ? "Station, provider or ID" : "Name, station or ID"}
          value={search} onChange={e => setSearch(e.target.value)} />
        <Filter label="Station" allLabel="All stations" options={selectable(facet.values("station"))} selected={stations} onChange={setStations} />
        <Filter label="Reason" allLabel="All reasons" options={selectable(facet.values("reason"))} selected={reasonsSelected} onChange={setReasons} />
        {!source && <select aria-label="Sort payouts" value={sort} onChange={e => setSort(e.target.value)}>
          <option value="Amount">Highest net</option><option>Station</option><option>Name</option>
        </select>}
        <button type="button" onClick={() => { setReasons([]); setStations([]); setSearch(""); }}>Reset</button>
        <small>{facet.rows.length} shown</small>
      </div>
      <div className={styles.scroll}>
        {!facet.rows.length ? <p>{source && !options.sources ? "Source checks unavailable." : "No matching rows in this view."}</p>
          : source ? <table><thead><tr><th>Station / provider</th><th>Check</th><th>Days in {month}</th><th>Evidence</th><th>Next step</th></tr></thead>
            <tbody>{feeds.rows.map(g => <tr key={g.key}>
              <td><strong>{g.station}</strong> · {g.provider}<small>{g.member}</small></td>
              <td>{reasons[g.kind]}</td><td>{days(g.dates) || "Whole period"}</td>
              <td>{g.kind === "prior" ? "Reported last month" : g.units.toLocaleString("en-IN") + (g.kind === "detail" ? " delivered TIDs counted by day" : " units outside payout facts")}</td>
              <td>{g.kind === "excluded" ? <>Verify worker and split.
                {options.canMap && <a href={reviewUrl}>Worked ID Review</a>}</> : "Confirm station code and import coverage."}</td>
            </tr>)}</tbody></table>
          : <table><thead><tr><th>Station / associate</th><th>Evidence · {month}</th><th>Net / bank</th><th>Checks and next step</th><th>Details</th></tr></thead>
            <tbody>{entries.map(({ row, proof, issues, state, paid, processing, incomplete, gaps }) => <tr key={row.id}>
              <td><strong>{row.location} · {row.name}</strong><small>{row.dropxId} {row.providerMemberId}</small></td>
              <td>{row.workDays} attendance units · {proof.dates.length} production days
                {proof.dates.length > 0 && <small>{money(proof.amount)} {proof.backed ? "matches gross" : "in production"} · {days(proof.dates)}</small>}
                {row.crossStationPay?.dates.length ? <small>Fixed and per-packet pay · {days(row.crossStationPay.dates)}</small> : null}
                {row.crossStationPay?.pendingDates.length ? <small>Attendance pending · {days(row.crossStationPay.pendingDates)}</small> : null}
                {row.readinessDates?.length ? <small>{row.reportUnits == null ? "Review" : row.reportUnits + " report units"} · {days(row.readinessDates)}</small> : null}
                {!!proof.excluded.length && <small>Exclusions · {days(proof.excluded)}</small>}
                {!!proof.mismatched.length && <small>Rate check · {days(proof.mismatched)}</small>}
                {!!gaps.length && <small>Feed · {gaps.some(g => !g.day) ? "Whole period" : days(gaps.map(g => g.day!))}</small>}
              </td>
              <td><strong>{money(row.netAmount)}</strong>
                <small>Gross {money(row.grossPayment)} · Deductions {money(row.deductions)}</small>
                {row.publicationTargetAmount != null && <small>Published {money(row.publicationTargetAmount)}</small>}
                {row.paymentSummary && <small>Paid {money(paid)} · Processing {money(processing)}</small>}
                {row.paymentSummary?.eligible && <small>Available {money(row.paymentSummary.availableToPay)}</small>}
                {row.paymentSummary && <small>{row.paymentSummary.status || (row.paymentSummary.eligibilityCode === "publication_missing" ? "Awaiting publish" : "")}</small>}
                {incomplete && <small>Checks incomplete</small>}</td>
              <td>{issues.length ? issues.map(i => <div key={i.reason}><b>{i.reason}</b> · {i.action}
                {i.link && options.canMap && (i.link === "review" ? <a href={reviewUrl}>Worked ID Review</a>
                  : <a href={providerMappingHref({ providerId: ["-", "No provider ID"].includes(row.providerMemberId) ? "" : row.providerMemberId,
                    dropxId: row.dropxId, station: row.location, firstDate: month, lastDate: month })}>ID mapping</a>)}</div>) : state}</td>
              <td><button type="button" onClick={() => onOpen(row.id)}>Breakdown</button></td>
            </tr>)}</tbody></table>}
      </div>
    </div>}
  </section>;
}
