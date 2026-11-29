"use client";
import { useEffect, useState } from "react";
import type { StationBoardStation } from "@/lib/ops-pulse/station-board";
import { hfrTable, hfrTotals, type HfrLevel, type HfrRow } from "@/lib/ops-pulse/hfr-report";
import { prepareBoardReport, type BoardReportSort } from "@/lib/ops-pulse/compact-board-report";
import { downloadReportExcel, type ExcelReport } from "@/lib/download-report-excel";
import { downloadBoardShare, renderBoardShareImages, shareBoardImages } from "@/lib/ops-pulse/station-board-share";
import { CopyReportImage } from "@/components/copy-report-image";
import { TrackingDetailModal } from "@/components/tracking-detail-modal";
import { ReportTable } from "@/components/report-table";
import s from "./board.module.css";

export function HfrReport({
  stations,
  date,
  stationNames = {},
}: {
  stations: StationBoardStation[];
  date: string;
  stationNames?: Record<string, string>;
}) {
  const key = JSON.stringify([date, stations.map((r) => [r.stationCode, r.fetchedAt, r.board.hfrVersion])]);
  const [data, setData] = useState<{ key: string; rows: HfrRow[]; error?: string } | null>(null);
  const [level, setLevel] = useState<HfrLevel>("station");
  const [sort, setSort] = useState<BoardReportSort>({ header: "HFR packages", direction: "desc" });
  const [query, setQuery] = useState("");
  const [retry, setRetry] = useState(0);
  const [detail, setDetail] = useState<HfrRow[] | null>(null);
  const [tracking, setTracking] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const [day, snapshots] = JSON.parse(key) as [string, [string, string | null, number | undefined][]];
    const codes = snapshots.filter(([, , version]) => version === 1).map(([code]) => code);
    if (!codes.length) {
      setData({ key, rows: [] });
      return;
    }
    void fetch(`/api/ops-pulse/edd/board/tids?${new URLSearchParams({ date: day, kind: "hfr", stations: codes.join(",") })}`, {
      cache: "no-store",
      signal: controller.signal,
    }).then(async (response) => {
      const body = await response.json();
      if (!response.ok || !Array.isArray(body.rows)) throw Error(body.error || "Unable to load Hold for Redelivery");
      if (!controller.signal.aborted) {
        setData({
          key,
          rows: body.rows.map((row: Record<string, unknown>) => ({
            stationCode: String(row.stationCode || ""),
            trackingId: String(row.trackingId || ""),
            driverId: String(row.driverId || ""),
            driverName: String(row.driverName || ""),
            status: String(row.status || row.currentState || "Received (DS -> Customer)"),
            edd: String(row.edd || ""),
          })),
        });
      }
    }).catch((e) => {
      if (!controller.signal.aborted) setData({ key, rows: [], error: e instanceof Error ? e.message : "Unable to load Hold for Redelivery" });
    });
    return () => controller.abort();
  }, [key, retry]);

  useEffect(() => { setDetail(null); }, [key]);

  const pending = data?.key !== key;
  const missing = stations.filter((r) => r.board.hfrVersion !== 1);
  const rows = pending
    ? []
    : (data?.rows || []).filter((r) =>
      [r.stationCode, stationNames[r.stationCode] || "", r.driverId, r.driverName, r.trackingId, r.status, r.edd]
        .join(" ")
        .toLowerCase()
        .includes(query.toLowerCase()));
  const totals = hfrTotals(rows);
  const ready = !pending && !data?.error && !missing.length;
  const updated = stations.map((s) => s.fetchedAt || "").sort().at(-1) || "";
  const subtitle = `${date} · Updated ${updated ? new Date(updated).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) : "—"} IST`;
  const report = prepareBoardReport({ ...hfrTable(rows, level), subtitle }, sort, { dsr: false, singleStation: false, groupByStation: false });
  const shipment = hfrTable(rows, "shipment");
  const excel = (table = report): ExcelReport => ({
    title: table.title,
    scope: subtitle,
    headers: table.headers,
    rows: table.rows.map((r) => r.map((c) => c.text)),
    cellStyles: table.rows,
    extraSheets: level === "shipment" ? [] : [{ name: "Shipment details", headers: shipment.headers, rows: shipment.rows.map((r) => r.map((c) => c.text)) }],
  });

  async function output(action: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try { await action(); }
    catch (e) { setError(e instanceof Error ? e.message : "Export failed"); }
    finally { setBusy(false); }
  }

  function drill(index: number) {
    if (level === "shipment") {
      setTracking(report.rows[index]?.[2]?.text || null);
      return;
    }
    const row = report.rows[index];
    if (!row) return;
    const code = row[0]?.text || "";
    const id = level === "associate" ? row[2]?.text || "" : "";
    setDetail(rows.filter((r) => r.stationCode === code && (!id || (id === "—" ? !r.driverId : r.driverId === id))));
  }

  const detailTable = detail ? hfrTable(detail, "shipment") : null;

  return (
    <section className={s.panel}>
      <div className={s.toolbar} style={{ padding: 10 }}>
        <div className={s.segment} aria-label="HFR detail">
          {(["station", "associate", "shipment"] as const).map((v) => (
            <button
              type="button"
              key={v}
              aria-pressed={level === v}
              onClick={() => {
                setLevel(v);
                setSort({ header: v === "shipment" ? "Shipment ID" : "HFR packages", direction: "desc" });
              }}
            >
              {v === "station" ? "By station" : v === "associate" ? "By associate" : "Shipment IDs"}
            </button>
          ))}
        </div>
        <input aria-label="Search Hold for Redelivery" placeholder="Station, associate or Shipment ID" value={query} onChange={(e) => setQuery(e.target.value)} />
        <div className={s.actions}>
          <button type="button" disabled={!ready || busy} onClick={() => void output(() => downloadReportExcel(excel()))}>Excel</button>
          <button type="button" disabled={!ready || busy} onClick={() => void output(() => downloadBoardShare(report, `HFR-${date}`))}>Image</button>
          <CopyReportImage resetKey={key + level + query + JSON.stringify(sort)} disabled={!ready || busy} getImages={() => renderBoardShareImages(report, true)} />
          <button
            type="button"
            disabled={!ready || busy}
            onClick={() => void output(async () => {
              const files = await renderBoardShareImages(report, true);
              if (await shareBoardImages(files, report.title, subtitle) === "downloaded") {
                await downloadBoardShare(report, `HFR-${date}`);
                setError("Image downloaded. Attach it in your WhatsApp group.");
              }
            })}
          >
            WhatsApp
          </button>
        </div>
      </div>
      <div className={s.kpis}>
        <article className={s.kpi}><span>HFR packages{missing.length ? " · partial" : ""}</span><strong>{pending ? "—" : totals.count}</strong></article>
        <article className={s.kpi}><span>Stations with HFR</span><strong>{pending ? "—" : totals.stations}</strong></article>
      </div>
      <div className={s.panelHead}><h3>{report.title}</h3><span>{subtitle}</span></div>
      <small className={s.reportMeta}>
        Amazon Hold for Redelivery: Received (DS → Customer) with dwell 0–1 day. Refresh today to capture; historical days keep the last snapshot.
      </small>
      {missing.length > 0 ? (
        <p role="status" className={s.note}>
          HFR snapshot unavailable for {missing.map((r) => r.stationCode).join(", ")}. Refresh today to capture.
        </p>
      ) : null}
      {(pending || data?.error || error) ? (
        <p role={data?.error || error ? "alert" : "status"} className={s.note}>
          {data?.error || error || "Loading Hold for Redelivery…"}
          {data?.error ? <button type="button" onClick={() => { setData(null); setRetry((r) => r + 1); }}>Retry</button> : null}
        </p>
      ) : null}
      <div className={s.scroll}>
        <ReportTable className={`${s.table} ${s.compactTable}`} reportTitle={report.title} reportCanExport={ready} reportExport={ready ? () => excel() : undefined}>
          <thead>
            <tr>
              {report.headers.map((h) => (
                <th key={h} aria-sort={sort.header === h ? (sort.direction === "asc" ? "ascending" : "descending") : "none"}>
                  <button type="button" className={s.sortButton} onClick={() => setSort({ header: h, direction: sort.header === h && sort.direction === "desc" ? "asc" : "desc" })}>
                    {h} {sort.header === h ? (sort.direction === "asc" ? "↑" : "↓") : "↕"}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {report.rows.map((row, i) => (
              <tr key={i}>
                {row.map((c, j) => (
                  <td key={j} style={{ textAlign: c.align, fontWeight: c.bold ? 650 : undefined }}>
                    {i < report.rows.length - report.totalRows && (j === 0 || /HFR packages|Shipment ID/.test(report.headers[j] || ""))
                      ? <button type="button" className={s.metricBtn} onClick={() => drill(i)}>{c.text}</button>
                      : c.text}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </ReportTable>
      </div>
      {ready && !rows.length ? <p className={s.empty}>No Hold for Redelivery packages for these filters.</p> : null}
      {detailTable ? (
        <div className={s.drawerScrim} onClick={() => setDetail(null)}>
          <aside className={s.drawer} role="dialog" aria-label="HFR shipment details" onClick={(e) => e.stopPropagation()}>
            <div className={s.drawerHead}>
              <h3>Hold for Redelivery · {detail?.length} shipments</h3>
              <button type="button" onClick={() => setDetail(null)}>Close</button>
            </div>
            <button
              type="button"
              onClick={() => void output(() => downloadReportExcel({
                title: "Hold for Redelivery shipment details",
                scope: subtitle,
                headers: detailTable.headers,
                rows: detailTable.rows.map((r) => r.map((c) => c.text)),
              }))}
            >
              Excel
            </button>
            <div className={s.scroll}>
              <table className={`${s.table} ${s.compactTable}`}>
                <thead><tr>{detailTable.headers.map((h) => <th key={h}>{h}</th>)}</tr></thead>
                <tbody>
                  {detailTable.rows.map((row, i) => (
                    <tr key={i}>
                      {row.map((c, j) => (
                        <td key={j}>
                          {j === 2
                            ? <button type="button" className={s.metricBtn} onClick={() => setTracking(c.text)}>{c.text} ↗</button>
                            : c.text}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </aside>
        </div>
      ) : null}
      {tracking ? <TrackingDetailModal trackingId={tracking} onClose={() => setTracking(null)} /> : null}
    </section>
  );
}
