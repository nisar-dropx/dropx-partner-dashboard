"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { dimensions, initialFilters, statusResults, statusSummary, type Dimension, type StatusRow, type StatusAmount } from "@/lib/ops-pulse/loss-redispute-status";
import { monthLabel } from "@/lib/ops-pulse/nl-loss-policy";
import { compareReportValues } from "@/lib/report-table-values";
import { FleetMultiSelect } from "./fleet-multi-select";
import { ListPager, usePaged } from "./list-pager";
import styles from "./nl-loss.module.css";
import ui from "./loss-redispute-status.module.css";

const labels: Record<Dimension, string> = {
  month: "Loss month", roles: "Recovery role", station: "Station", status: "Redispute status", recovery: "Recovery status",
};
const columns = [
  ["tid", "Shipment ID"], ["month", "Loss month"], ["station", "Station"], ["status", "Redispute status"],
  ["recovery", "Recovery status"], ["amount", "Loss"], ["recovered", "Recovered"], ["outstanding", "Balance"],
  ["roles", "Recovery role"], ["ticket", "Ticket"], ["waived", "Waived"], ["updated", "Redispute update (IST)"],
] as const;
type Column = typeof columns[number][0];
const money = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" });
const compactMoney = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 0, maximumFractionDigits: 2 });
const pair = (item?: StatusAmount) =>
  (item?.count ?? 0).toLocaleString("en-IN") + " · " + compactMoney.format((item?.paise ?? 0) / 100);
const outcomeLabel = (status: string) => status === "Awaiting Amazon response" ? "Awaiting Amazon"
  : status === "Approved · non-recoverable" ? "Approved" : status;
const date = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
function display(r: StatusRow, k: Column) {
  if (k === "month") return monthLabel(r.month);
  if (k === "updated") return r.updated ? date.format(new Date(r.updated)) : "—";
  if (k === "roles") return r.roles.join(", ");
  if (k === "amount" || k === "recovered" || k === "outstanding" || k === "waived") return money.format(r[k]);
  if (k === "status" || k === "recovery") return <span className={ui.badge} data-status={r[k]}>{r[k]}</span>;
  return r[k] || "—";
}

export function RedisputeTableButton({ months }: { months: string[] }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className={styles.button} aria-haspopup="dialog" onClick={() => setOpen(true)}>Status table</button>
    {open && <StatusTable months={months} dismiss={() => setOpen(false)} />}
  </>;
}

function StatusTable({ months, dismiss }: { months: string[]; dismiss: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [rows, setRows] = useState<StatusRow[] | null>(null);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState(() => initialFilters(months));
  const [sort, setSort] = useState<{ key: Column; direction: "asc" | "desc" }>({ key: "updated", direction: "desc" });
  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const res = await fetch("/api/ops-pulse/losses/redispute-status", { cache: "no-store", signal: controller.signal });
        const data = await res.json();
        if (controller.signal.aborted) return;
        if (!res.ok || !Array.isArray(data.rows)) setError(data.error || "Status unavailable. Please retry.");
        else setRows(data.rows);
      } catch {
        if (!controller.signal.aborted) setError("Unable to load redisputes. Please retry.");
      }
    }
    void load();
    return () => controller.abort();
  }, [version]);

  const { matches, facets } = useMemo(() => statusResults(rows || [], query, filters), [rows, query, filters]);
  const { total, outcomes, monthly } = useMemo(() => statusSummary(matches), [matches]);
  const ordered = useMemo(() => [...matches].sort((a,b) =>
    compareReportValues(String(a[sort.key]), String(b[sort.key]), sort.direction) || a.key.localeCompare(b.key)
  ), [matches, sort]);
  const pager = usePaged(ordered, 25, JSON.stringify([filters, query, sort, version]));

  return <dialog className={ui.modal} ref={dialog} aria-labelledby="redispute-table-title" onClose={dismiss}>
    <div className={ui.head}>
      <h2 id="redispute-table-title">Redispute status</h2>
      <span>Read only · Table filters are separate from cards</span>
      <button type="button" className={styles.button} disabled={!rows && !error}
        onClick={() => { setError(""); setRows(null); setVersion(v => v + 1); }}>{error ? "Retry" : "Refresh"}</button>
      <button type="button" className={styles.button} onClick={() => dialog.current?.close()}>Close</button>
    </div>
    {error ? <p role="alert">{error}</p> : !rows ? <p role="status">Checking redisputes and recoveries…</p> : <>
      <div className={ui.tools}>
        {dimensions.map(d => {
          const values = [...facets[d]].sort();
          if (d === "month") values.reverse();
          return <div className="loss-multi-filter" key={d}>
            <FleetMultiSelect label={labels[d]} allLabel="All" values={filters[d]}
              options={values.map(value => ({ value, label: d === "month" ? monthLabel(value) : value }))}
              onChange={next => setFilters(prev => ({ ...prev, [d]: next }))} />
          </div>;
        })}
        <input type="search" value={query} placeholder="Shipment ID, ticket or station" aria-label="Search status table"
          onChange={e => setQuery(e.target.value)} />
        <button type="button" className={styles.button} onClick={() => { setQuery(""); setFilters(initialFilters()); }}>Clear filters</button>
      </div>
      <div className={ui.metrics} aria-label="Case counts and values">
        <span>Cases <b>{pair(total.cases)}</b></span>
        {outcomes.map(status => <span key={status}>{outcomeLabel(status)} <b>{pair(total.outcomes.get(status))}</b></span>)}
        <span>Fully recovered <b>{pair(total.full)}</b></span>
        <span>Collected incl. partial <b>{pair(total.collected)}</b></span>
        <span>Balance <b>{pair(total.balance)}</b></span>
      </div>
      {matches.length ? <>
        <details className={ui.summary}>
          <summary>Monthly breakdown · count and value</summary>
          <div className={ui.scroll}>
            <table aria-label="Monthly redispute totals">
              <thead><tr>{["Loss month", "Cases", ...outcomes.map(outcomeLabel), "Fully recovered", "Collected incl. partial", "Balance"].map(h => <th key={h}>{h}</th>)}</tr></thead>
              <tbody>{monthly.map(([month, m]) => <tr key={month}>
                <td>{monthLabel(month)}</td><td>{pair(m.cases)}</td>
                {outcomes.map(status => <td key={status}>{pair(m.outcomes.get(status))}</td>)}
                <td>{pair(m.full)}</td><td>{pair(m.collected)}</td><td>{pair(m.balance)}</td>
              </tr>)}</tbody>
            </table>
          </div>
        </details>
        <div className={ui.scroll} tabIndex={0} role="region" aria-label="Redispute cases">
          <table aria-label="Redisputes by shipment">
            <thead><tr>{columns.map(([key,label]) => <th key={key} aria-sort={sort.key !== key ? "none" : sort.direction === "asc" ? "ascending" : "descending"}>
              <button type="button" onClick={() => setSort({ key, direction: sort.key === key && sort.direction === "asc" ? "desc" : "asc" })}>
                {label} {sort.key !== key ? "↕" : sort.direction === "asc" ? "↑" : "↓"}
              </button>
            </th>)}</tr></thead>
            <tbody>{pager.rows.map(r => <tr key={r.key}>{columns.map(([k]) =>
              <td key={k} data-money={typeof r[k] === "number"}>{display(r,k)}</td>)}</tr>)}</tbody>
          </table>
        </div>
        <ListPager page={pager.page} pages={pager.pages} size={pager.size} total={pager.total} onPage={pager.setPage} onSize={pager.setSize} label="cases" />
        <small>One row per shipment case and loss month. Role filters show the whole case. Recovery includes posted deductions and verified receipts. Balances can include paused amounts.</small>
      </> : <p role="status">No redisputes match these filters.</p>}
    </>}
  </dialog>;
}
