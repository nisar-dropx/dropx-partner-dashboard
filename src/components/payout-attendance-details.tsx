"use client";

import { Info } from "lucide-react";
import { useEffect, useId, useRef } from "react";
import { ReportTable } from "./report-table";
import type { WorkforcePayoutLine, WorkforcePayoutRow } from "./workforce-payout-table";
import { attachCloseButtonOnlyDialog } from "../lib/close-button-dialog";
import { payoutDailyAttendance } from "../lib/payout-daily-counts";
import styles from "./payout-count-details.module.css";

const units = (value: number) => value.toLocaleString("en-IN", { maximumFractionDigits: 4 });
const date = (value: string) => value.split("-").reverse().join("/");

export function PayoutAttendanceDetails({row,item}:{row:WorkforcePayoutRow;item:WorkforcePayoutLine}) {
  const dialog=useRef<HTMLDialogElement>(null),titleId=useId();
  useEffect(()=>{const node=dialog.current;if(node)return attachCloseButtonOnlyDialog(node);},[]);
  const days=payoutDailyAttendance(row.dailyBreakdown,item);
  return <>
    <button className={styles.trigger} type="button" aria-label={`Day-wise ${item.label} attendance for ${row.name}`} title="View day-wise attendance" onClick={()=>dialog.current?.showModal()}><Info size={17} aria-hidden="true"/></button>
    <dialog ref={dialog} className={styles.dialog} aria-labelledby={titleId} onCancel={event=>{event.preventDefault();event.stopPropagation();}} onKeyDown={event=>{if(event.key==="Escape")event.stopPropagation();}} onClick={event=>event.stopPropagation()}>
      <div className={styles.head}><div><h2 id={titleId}>{item.label} · Day-wise attendance</h2><p>{row.dropxId} · {row.name} · {row.location}</p></div><button type="button" className="button secondary compact" onClick={()=>dialog.current?.close()}>Close</button></div>
      <div className={styles.body}>
        <p>Attendance used in this payout, at rate Rs {units(item.rate)}. Pay units are {item.schedule==="per_hour"?"hours":item.schedule==="per_month"?"month units":"days"}. Use ⓘ on excluded dates for details. — means no matching payment line at this rate.</p>
        {days.some(day=>day.range)?<p>Range uploads record a total for the displayed period, not attendance for each individual date. Their totals are shown on the calculation date and are not distributed across days.</p>:null}
        <div className="table-wrap"><ReportTable><thead><tr><th scope="col">Date / period</th><th scope="col">Attendance</th><th scope="col">Pay units</th><th scope="col" className={styles.source}>Source</th><th scope="col" className={styles.reason}>Exclusion<br/>details</th></tr></thead>
          <tbody>{days.map(day=><tr key={day.date}><td>{day.range?<>{date(day.range.effectiveFrom)} – {date(day.range.effectiveTo)}<small>Calculated on {date(day.date)}</small></>:date(day.date)}</td><td>{day.range?`${units(day.range.quantity)} ${day.range.basis} · Range total`:day.source==="Bulk upload range"?"Range total only":`${units(day.attendance)} ${day.attendance===1?"day":"days"}`}</td><td>{day.exclusion?`${units(day.count)} · Excluded`:day.available?units(day.count):"—"}</td><td className={styles.source}>{day.exclusion?"—":day.source||"Not recorded"}</td><td className={styles.reason}>{day.exclusion?<>Excluded <AttendanceExclusionDetails row={row} item={item} day={day}/></>:"—"}</td></tr>)}</tbody>
          <tfoot><tr><th scope="row" colSpan={2}>Total pay units</th><td><strong>{units(item.count)}</strong></td><td colSpan={2}/></tr></tfoot>
        </ReportTable></div>
        {!days.length?<p>No day-wise attendance calculation details are available for this payout.</p>:null}
      </div>
    </dialog>
  </>;
}

function AttendanceExclusionDetails({row,item,day}:{row:WorkforcePayoutRow;item:WorkforcePayoutLine;day:ReturnType<typeof payoutDailyAttendance>[number]}) {
  const dialog=useRef<HTMLDialogElement>(null),titleId=useId();
  useEffect(()=>{const node=dialog.current;if(node)return attachCloseButtonOnlyDialog(node);},[]);
  const exclusion=row.dailyBreakdown.find(source=>source.date===day.date)?.exclusion;
  return <>
    <button className={styles.trigger} type="button" aria-label={`Attendance exclusion details for ${day.date}`} title="View exclusion details" onClick={()=>dialog.current?.showModal()}><Info size={17} aria-hidden="true"/></button>
    <dialog ref={dialog} className={styles.dialog} aria-labelledby={titleId} onCancel={event=>{event.preventDefault();event.stopPropagation();}} onKeyDown={event=>{if(event.key==="Escape")event.stopPropagation();}} onClick={event=>event.stopPropagation()}>
      <div className={styles.head}><div><h2 id={titleId}>Attendance exclusion details · {date(day.date)}</h2><p>{row.dropxId} · {row.name} · {row.location} · {item.label}</p></div><button type="button" className="button secondary compact" onClick={()=>dialog.current?.close()}>Close</button></div>
      <div className={styles.body}><dl className={styles.facts}>
        <dt>Reason</dt><dd>{day.exclusion}</dd>
        {exclusion?.reference?<><dt>Payment request</dt><dd>{exclusion.reference}</dd></>:null}
        {exclusion?.paymentStatus?<><dt>Payment status</dt><dd>{exclusion.paymentStatus}</dd></>:null}
        <dt>Attendance in this payout</dt><dd>{units(day.attendance)} {day.attendance===1?"day":"days"}</dd>
        <dt>Payable units</dt><dd>{units(day.count)} {item.schedule==="per_hour"?"hours":item.schedule==="per_month"?"month units":"days"}</dd>
        <dt>Rate</dt><dd>Rs {units(item.rate)}</dd>
        {day.range?<><dt>Uploaded period</dt><dd>{date(day.range.effectiveFrom)} – {date(day.range.effectiveTo)} · {units(day.range.quantity)} {day.range.basis}</dd></>:null}
      </dl></div>
    </dialog>
  </>;
}
