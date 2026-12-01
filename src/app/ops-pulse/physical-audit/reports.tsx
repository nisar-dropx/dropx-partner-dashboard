"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { Download, Search } from "lucide-react";
import {
  auditReportDay,
  auditReportDays,
  auditReportFilter,
  auditReportTotals,
  emptyAuditReportFilters,
  type AuditReportRow,
  type AuditReportDimension,
} from "@/lib/ops-pulse/physical-audit-history";
import styles from "./workspace.module.css";
const endpoint = "/api/ops-pulse/physical-audit/reports";
const labels: Record<string, string> = {
  scanning: "In progress",
  completed: "Completed",
  cancelled: "Cancelled",
  matched: "Matched",
  discrepancies: "Discrepancies",
  unverified: "Needs verification",
};
const time = (d: string) =>
  new Date(d).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
export function PhysicalAuditReports({
  active,
  onOpen,
  disabled,
  stationCodes,
}: {
  active: boolean;
  onOpen: (id: string) => void;
  disabled: boolean;
  stationCodes: string[];
}) {
  const today = auditReportDay(new Date().toISOString());
  const [from, setFrom] = useState(
      auditReportDay(new Date(Date.now() - 29 * 86400000).toISOString()),
    ),
    [to, setTo] = useState(today);
  const [loadedRange, setLoadedRange] = useState({ from: "", to: "" });
  const [data, setData] = useState<{
    rows: AuditReportRow[];
    clusters: { value: string; label: string }[];
  }>({ rows: [], clusters: [] });
  const [filters, setFilters] = useState(emptyAuditReportFilters),
    [page, setPage] = useState(1),
    [sort, setSort] = useState("newest"),
    [display, setDisplay] = useState("audits");
  const [busy, setBusy] = useState(false),
    [exporting, setExporting] = useState(false),
    [error, setError] = useState("");
  const [refreshedAt,setRefreshedAt]=useState("");
  const loading=useRef(false);
  const abort = useRef<AbortController | null>(null);
  const requested = useRef(false);
  async function load(start = from, end = to, quiet=false) {
    if(quiet && loading.current)return;
    loading.current=true;
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    if(!quiet)setBusy(true);
    setError("");
    try {
      const response = await fetch(
        `${endpoint}?from=${encodeURIComponent(start)}&to=${encodeURIComponent(end)}`,
        { cache: "no-store", signal: AbortSignal.any([controller.signal,AbortSignal.timeout(20000)]) },
      );
      const next = await response.json();
      if (!response.ok) throw Error(next.error || "Reports unavailable.");
      if (controller.signal.aborted) return;
      setData({
        ...next,
        rows: next.rows.filter((r: AuditReportRow) =>
          stationCodes.includes(r.station),
        ),
      });
      setLoadedRange({ from: start, to: end });
      setRefreshedAt(next.refreshedAt || new Date().toISOString());
      if(!quiet)setPage(1);
    } catch (e) {
      if (!controller.signal.aborted) {
        setError((e as Error).message);
        if(!quiet){setData({ rows: [], clusters: [] });setLoadedRange({ from: "", to: "" });}
      }
    } finally {
      if (abort.current===controller){loading.current=false;setBusy(false);}
    }
  }
  useEffect(() => {
    if (active && !requested.current) {
      requested.current = true;
      void load();
    }
  }, [active]);
  useEffect(() => {
    if(!active || !loadedRange.from)return;
    const refresh=()=>{if(document.visibilityState==="visible")void load(loadedRange.from,loadedRange.to,true);};
    const timer=setInterval(refresh,15000);
    document.addEventListener("visibilitychange",refresh);
    window.addEventListener("online",refresh);
    return ()=>{clearInterval(timer);document.removeEventListener("visibilitychange",refresh);window.removeEventListener("online",refresh);};
  },[active,loadedRange.from,loadedRange.to]);
  useEffect(() => () => abort.current?.abort(), []);
  const filtered = useMemo(
    () => auditReportFilter(data.rows, filters),
    [data.rows, filters],
  );
  const totals = useMemo(() => auditReportTotals(filtered), [filtered]);
  const days = useMemo(() => auditReportDays(filtered), [filtered]);
  const sorted = useMemo(
    () =>
      [...filtered].sort((a, b) =>
        sort === "station"
          ? a.station.localeCompare(b.station)
          : sort === "missing"
            ? (b.missing ?? -1) - (a.missing ?? -1)
            : (sort === "oldest" ? 1 : -1) *
              (a.completedAt || a.createdAt).localeCompare(
                b.completedAt || b.createdAt,
              ),
      ),
    [filtered, sort],
  );
  const perPage = 20,
    totalRows = display === "audits" ? sorted.length : days.length,
    current = Math.min(page, Math.max(1, Math.ceil(totalRows / perPage)));
  const dirty = from !== loadedRange.from || to !== loadedRange.to;
  const canExport = filtered.length > 0 && filtered.every((r) => r.canExport);
  const options = (dimension: AuditReportDimension) => {
    const choices = new Map<string, string>();
    for (const r of auditReportFilter(data.rows, filters, dimension)) {
      if (dimension === "clusters")
        for (const value of r.clusters)
          choices.set(
            value,
            data.clusters.find((c) => c.value === value)?.label || value,
          );
      else if (dimension === "auditors") choices.set(r.auditorId, r.auditor);
      else {
        const value =
          dimension === "stations"
            ? r.station
            : dimension === "statuses"
              ? r.status
              : r.result;
        choices.set(value, labels[value] || value);
      }
    }
    for (const value of filters[dimension])
      if (!choices.has(value))
        choices.set(
          value,
          dimension === "clusters"
            ? data.clusters.find((c) => c.value === value)?.label || value
            : dimension === "auditors"
              ? data.rows.find((r) => r.auditorId === value)?.auditor ||
                "Selected auditor"
              : labels[value] || value,
        );
    return [...choices].sort((a, b) => a[1].localeCompare(b[1]));
  };
  async function download(format: "xlsx" | "pdf") {
    setExporting(true);
    setError("");
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...loadedRange,
          format,
          filters: {
            ...filters,
            stations: filters.stations.length ? filters.stations : stationCodes,
          },
        }),
      });
      if (!response.ok)
        throw Error((await response.json()).error || "Download failed.");
      const url = URL.createObjectURL(await response.blob()),
        a = document.createElement("a");
      a.href = url;
      a.download = `shipment-audit-reports-${loadedRange.from}-${loadedRange.to}.${format}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setExporting(false);
    }
  }
  return (
    <section className={styles.panel} aria-label="Audit reports">
      <div className={styles.reportFilters}>
        <label>
          From
          <input
            type="date"
            aria-label="Audit report from date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
        </label>
        <label>
          To
          <input
            type="date"
            aria-label="Audit report to date"
            value={to}
            onChange={(e) => setTo(e.target.value)}
          />
        </label>
        <button
          className={styles.primary}
          disabled={busy || !from || !to}
          onClick={() => void load()}
        >
          {busy ? "Loading…" : "Apply dates"}
        </button>
        <button
          disabled={busy}
          onClick={() => {
            setFrom(today);
            setTo(today);
            void load(today, today);
          }}
        >
          Today
        </button>
        <button
          disabled={busy}
          onClick={() => {
            const start = auditReportDay(
              new Date(Date.now() - 6 * 86400000).toISOString(),
            );
            setFrom(start);
            setTo(today);
            void load(start, today);
          }}
        >
          Last 7 days
        </button>
      </div>
      <div className={styles.reportFilters}>
        <label className={styles.reportSearch}>
          <Search size={15} />
          <input
            aria-label="Search audit reports"
            placeholder="Station, cluster or auditor"
            maxLength={200}
            value={filters.search}
            onChange={(e) => {
              setFilters({ ...filters, search: e.target.value });
              setPage(1);
            }}
          />
        </label>
        {(
          [
            ["stations", "Stations"],
            ["clusters", "Cluster / AOM"],
            ["auditors", "Auditors"],
            ["statuses", "Status"],
            ["results", "Result"],
          ] as const
        ).map(([key, title]) => (
          <details className={styles.reportSelect} key={key}>
            <summary>
              {title}
              {filters[key].length ? " · selected" : ""}
            </summary>
            <div>
              {options(key).map(([value, label]) => (
                <label key={value}>
                  <input
                    type="checkbox"
                    checked={filters[key].includes(value)}
                    onChange={() => {
                      setFilters({
                        ...filters,
                        [key]: filters[key].includes(value)
                          ? filters[key].filter((v) => v !== value)
                          : [...filters[key], value],
                      });
                      setPage(1);
                    }}
                  />
                  {label}
                </label>
              ))}
              {!options(key).length && <small>No matching options</small>}
              <button type="button" onClick={(event) => {
                const menu = event.currentTarget.closest("details");
                if (menu) menu.open = false;
              }}>Done</button>
            </div>
          </details>
        ))}
        <button
          onClick={() => {
            setFilters(emptyAuditReportFilters());
            setPage(1);
          }}
        >
          Reset filters
        </button>
      </div>
      <div className={styles.reportChips}>
        {(
          ["stations", "clusters", "auditors", "statuses", "results"] as const
        ).flatMap((key) =>
          filters[key].map((value) => (
            <button
              key={`${key}:${value}`}
              aria-label={`Remove ${options(key).find(([id]) => id === value)?.[1] || value} filter`}
              onClick={() => {
                setFilters({
                  ...filters,
                  [key]: filters[key].filter((v) => v !== value),
                });
                setPage(1);
              }}
            >
              {options(key).find(([id]) => id === value)?.[1] || value} ×
            </button>
          )),
        )}
      </div>
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
      {totals.unverified > 0 && (
        <p className={styles.warning}>
          {totals.unverified} completed audits have unavailable counts. Shipment
          totals exclude those unavailable figures.
        </p>
      )}
      {dirty && loadedRange.from && (
        <p className={styles.warning}>
          Showing {loadedRange.from} to {loadedRange.to}. Apply dates to update
          the report.
        </p>
      )}
      {refreshedAt && <small>Live progress · updated {time(refreshedAt)} IST{error ? " · refresh failed; showing last saved view" : ""}</small>}
      <div className={styles.stats} aria-busy={busy}>
        {[
          ["Audits", totals.audits],
          ["Completed", totals.completed],
          ["In progress", totals.scanning],
          ["Cancelled", totals.cancelled],
          ["Stations", totals.stations],
          ["Discrepancy audits", totals.discrepancies],
        ].map(([title, value]) => (
          <div key={title}>
            <span>{title}</span>
            <strong>{busy ? "…" : value}</strong>
          </div>
        ))}
      </div>
      <div className={styles.reportFilters}>
        <div className={styles.segmented}>
          <button
            aria-pressed={display === "audits"}
            onClick={() => {
              setDisplay("audits");
              setPage(1);
            }}
          >
            Audits
          </button>
          <button
            aria-pressed={display === "days"}
            onClick={() => {
              setDisplay("days");
              setPage(1);
            }}
          >
            By day
          </button>
        </div>
        {display === "audits" && (
          <select
            aria-label="Sort audit reports"
            value={sort}
            onChange={(e) => {
              setSort(e.target.value);
              setPage(1);
            }}
          >
            <option value="newest">Newest first</option>
            <option value="oldest">Oldest first</option>
            <option value="station">Station A–Z</option>
            <option value="missing">Most missing</option>
          </select>
        )}
        <button
          disabled={!canExport || busy || dirty || exporting}
          onClick={() => void download("xlsx")}
        >
          <Download size={15} />
          {exporting ? "Preparing…" : "Summary Excel"}
        </button>
        <button
          disabled={!canExport || busy || dirty || exporting}
          onClick={() => void download("pdf")}
        >
          <Download size={15} />
          Summary PDF
        </button>
      </div>
      {!canExport && filtered.length > 0 && (
        <small>
          Station downloads are available for completed audits. Select Completed
          to export.
        </small>
      )}
      <div className={styles.reportRows} aria-busy={busy}>
        {display === "audits"
          ? sorted
              .slice((current - 1) * perPage, current * perPage)
              .map((r) => (
                <article className={styles.reportRow} key={r.id}>
                  <div>
                    <strong>{r.station}</strong>
                    <small>{r.cluster}</small>
                    <small>
                      {r.auditor} · {time(r.completedAt || r.createdAt)} IST
                    </small>
                  </div>
                  <div className={styles.reportCounts}>
                    <span>
                      Expected <b>{r.expected ?? "—"}</b>
                    </span>
                    <span>
                      {r.status==="scanning"?"Scanned":"Available"} <b>{r.available ?? "—"}</b>
                    </span>
                    <span>
                      {r.status==="scanning"?"Still to scan":"Missing"}{" "}
                      <b className={r.status === "completed" && r.missing ? styles.badNumber : undefined}>
                        {r.missing ?? "—"}
                      </b>
                    </span>
                    <span>
                      Extra <b>{r.extra ?? "—"}</b>
                    </span>
                  </div>
                  <div className={styles.reportActions}>
                    <span className={styles.chip}>
                      {labels[r.status] || r.status}
                    </span>
                    {r.status === "scanning" && <small>{r.lastScanAt ? `Last scan ${time(r.lastScanAt)} IST` : "No saved scans yet"}</small>}
                    {r.status === "completed" && (
                      <small>{labels[r.result] || r.result}</small>
                    )}
                    <button
                      disabled={disabled || busy}
                      onClick={() => onOpen(r.id)}
                    >
                      Open audit
                    </button>
                  </div>
                </article>
              ))
          : days.slice((current - 1) * perPage, current * perPage).map((d) => (
              <article className={styles.reportRow} key={d.day}>
                <div>
                  <strong>{d.day}</strong>
                  <small>
                    {d.stations} stations · {d.audits} audits
                  </small>
                </div>
                <div className={styles.reportCounts}>
                  <span>
                    Completed <b>{d.completed}</b>
                  </span>
                  <span>
                    In progress <b>{d.scanning}</b>
                  </span>
                  <span>
                    Missing{" "}
                    <b className={d.missing ? styles.badNumber : undefined}>
                      {d.missing}
                    </b>
                  </span>
                  <span>
                    Extra <b>{d.extra}</b>
                  </span>
                </div>
                <button
                  disabled={busy}
                  onClick={() => {
                    setFrom(d.day);
                    setTo(d.day);
                    setDisplay("audits");
                    void load(d.day, d.day);
                  }}
                >
                  View day
                </button>
              </article>
            ))}
        {!totalRows && !busy && (
          <p>No audits match this date range and filters.</p>
        )}
      </div>
      <div className={styles.pagination}>
        <button
          disabled={current <= 1 || busy}
          onClick={() => setPage(current - 1)}
        >
          Previous
        </button>
        <span>
          {totalRows} {display === "days" ? "days" : "audits"} · page {current}{" "}
          / {Math.max(1, Math.ceil(totalRows / perPage))}
        </span>
        <button
          disabled={current * perPage >= totalRows || busy}
          onClick={() => setPage(current + 1)}
        >
          Next
        </button>
      </div>
      <small>
        Dates are IST. Completed audits use their closing date. Shipment totals
        add completed audits; repeat audits can count the same parcel again.
        Open an audit for shipment details and full exports.
      </small>
    </section>
  );
}
