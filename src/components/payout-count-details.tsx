"use client";

import { Info } from "lucide-react";
import { useId, useRef } from "react";
import { ReportTable } from "@/components/report-table";
import type { WorkforcePayoutLine, WorkforcePayoutRow } from "@/components/workforce-payout-table";
import { payoutDailyCounts } from "@/lib/payout-daily-counts";
import styles from "./payout-count-details.module.css";

const units = (value: number) => value.toLocaleString("en-IN", { maximumFractionDigits: 2 });

export function PayoutCountDetails({ row, item }: { row: WorkforcePayoutRow; item: WorkforcePayoutLine }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const days = payoutDailyCounts(row.dailyBreakdown, item);
  const threshold = item.reportedCount !== undefined;
  return <>
    <button className={styles.trigger} type="button" aria-label={`Day-wise ${item.label} counts for ${row.name}`} title="View day-wise counts" onClick={() => dialog.current?.showModal()}><Info size={17} aria-hidden="true" /></button>
    <dialog ref={dialog} className={styles.dialog} aria-labelledby={titleId} onClick={event => { if (event.target === event.currentTarget) dialog.current?.close(); }}>
      <div className={styles.head}>
        <div><h2 id={titleId}>{item.label} · Day-wise counts</h2><p>{row.dropxId} · {row.name} · {row.location}</p></div>
        <button className="button secondary compact" type="button" onClick={() => dialog.current?.close()}>Close</button>
      </div>
      <div className={styles.body}>
        <p>Counts used in this payout, at rate {units(item.rate)}. Dates with no matching count are shown as —.</p>
        <div className="table-wrap"><ReportTable>
          <thead><tr><th scope="col">Date</th>{threshold ? <><th scope="col">Reported</th><th scope="col">Excluded</th></> : null}<th scope="col">{threshold ? "Payable" : "Count"}</th></tr></thead>
          <tbody>{days.map(day => <tr key={day.date}><td>{day.date.split("-").reverse().join("/")}</td>{threshold ? <><td>{day.available ? units(day.reported) : "—"}</td><td>{day.available ? units(day.excluded) : "—"}</td></> : null}<td>{day.available ? units(day.count) : "—"}</td></tr>)}</tbody>
          <tfoot><tr><th scope="row">Total</th>{threshold ? <><td>{units(item.reportedCount ?? 0)}</td><td>{units(item.thresholdDeducted ?? 0)}</td></> : null}<td><strong>{units(item.count)}</strong></td></tr></tfoot>
        </ReportTable></div>
        {!days.length ? <p>No day-wise calculation details are available for this payout.</p> : null}
      </div>
    </dialog>
  </>;
}
