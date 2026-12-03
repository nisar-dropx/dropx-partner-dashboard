"use client";
import { useState, type ReactNode } from "react";
import { LossShipmentHistory, lossUpdateTime } from "./loss-shipment-history";
import styles from "./nl-loss.module.css";

/** A compact worklist row. Only the selected row expands into its existing editor. */
export function LossCaseRow({ station, tid, approximate, reason, value, date, updatedBy, historyCase, status, open, onTrack, onToggle, lossMonth, latestMonth, lossPeriod, monthColumn = !!lossMonth }: {
  monthColumn?: boolean; lossMonth?: string; latestMonth?: string; lossPeriod?: string;
  station: string; tid: string; approximate?: boolean; reason: string; value: string; date?: string; updatedBy?: string; historyCase?: {month: string; caseKey: string};
  status: ReactNode; open: boolean; onTrack: () => void; onToggle: () => void;
}) {
  const [historyOpen, setHistoryOpen] = useState(false);
  return <><div className={`${styles.caseTop} ${monthColumn ? styles.withLossMonth : ""}`}>
    <div className={styles.caseId}>{!approximate ? <button type="button" onClick={() => historyCase ? setHistoryOpen(v => !v) : onTrack()} aria-label={`Tracking and ticket details for ${tid}`} aria-expanded={historyOpen}>{station} · {tid} ↗</button> : <strong>{station} · ≈ {tid}</strong>}{lossMonth ? <LossMonthTag month={lossMonth} latestMonth={latestMonth} period={lossPeriod}/> : null}{historyCase ? <button type="button" className={styles.historyButton} aria-label={`History for ${tid}`} aria-expanded={historyOpen} onClick={() => setHistoryOpen(v => !v)}>History</button> : null}</div>
    <button type="button" className={styles.compactCaseToggle} aria-label={`${open ? "Close" : "Open"} ${tid} details`} aria-expanded={open} onClick={onToggle}>
      <span className={styles.caseReason} title={reason}>{reason}</span>
      <span className={styles.caseDate} title={lossUpdateTime(date)}>{date ? <><b>{updatedBy || "Actor not recorded"}</b><time dateTime={date}>{lossUpdateTime(date)}</time></> : "—"}</span>
      <strong>{value}</strong><span className={styles.caseStatus}>{status}</span><span>{open ? "−" : "+"}</span>
    </button>
  </div>{historyOpen && historyCase ? <LossShipmentHistory key={date || ""} {...historyCase} tid={tid} station={station} approximate={approximate}/> : null}</>;
}
export function LossCaseColumns({ readOnly = false, showLossMonth = false }: { readOnly?: boolean; showLossMonth?: boolean } = {}) {
  return <div className={`${styles.caseColumns} ${showLossMonth ? styles.withLossMonth : ""}`} aria-hidden="true"><span>Station · TID</span><div><span>Reason / period</span><span>Last updated by · date / time (IST)</span><span>Value</span><span>{readOnly ? "Status · view details" : "Status · click to update"}</span><span/></div></div>;
}

/** Original month stays visible even when recovery is carried into a newer cycle. */
export function LossMonthTag({month,latestMonth,period}:{month:string;latestMonth?:string;period?:string}) {
  if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))return null;
  const date=new Date(`${month}-01T00:00:00Z`);
  const short=date.toLocaleDateString('en-US',{month:'short',timeZone:'UTC'});
  const full=date.toLocaleDateString('en-GB',{month:'long',year:'numeric',timeZone:'UTC'});
  const earlier=!!latestMonth && month<latestMonth;
  const title=`Original loss month: ${full}${earlier?' · Earlier loss':''}${period&&period!==month?` · Source period: ${period}`:''}`;
  return <span className={`${styles.lossMonthTag} ${earlier?styles.earlierLossMonth:''}`} title={title} aria-label={title}>{short} ’{month.slice(2,4)}</span>;
}
