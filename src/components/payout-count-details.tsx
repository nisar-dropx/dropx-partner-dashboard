"use client";

import { Info } from "lucide-react";
import { useEffect, useId, useRef } from "react";
import { ReportTable } from "@/components/report-table";
import type { WorkforcePayoutLine, WorkforcePayoutRow } from "@/components/workforce-payout-table";
import { payoutDailyCounts } from "@/lib/payout-daily-counts";
import { attachCloseButtonOnlyDialog } from "@/lib/close-button-dialog";
import styles from "./payout-count-details.module.css";

const units = (value: number) => value.toLocaleString("en-IN", { maximumFractionDigits: 2 });

function useCloseButtonDialog() {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    return attachCloseButtonOnlyDialog(node);
  }, []);
  return dialog;
}

export function PayoutCountDetails({ row, item }: { row: WorkforcePayoutRow; item: WorkforcePayoutLine }) {
  const dialog = useCloseButtonDialog();
  const titleId = useId();
  const days = payoutDailyCounts(row.dailyBreakdown, item);
  const threshold = item.reportedCount !== undefined;
  return <>
    <button className={styles.trigger} type="button" aria-label={`Day-wise ${item.label} counts for ${row.name}`} title="View day-wise counts" onClick={() => dialog.current?.showModal()}><Info size={17} aria-hidden="true" /></button>
    <dialog ref={dialog} className={styles.dialog} aria-labelledby={titleId} onCancel={event => { event.preventDefault(); event.stopPropagation(); }} onKeyDown={event => { if (event.key === "Escape") event.stopPropagation(); }} onClick={event => event.stopPropagation()}>
      <div className={styles.head}>
        <div><h2 id={titleId}>{item.label} · Day-wise counts</h2><p>{row.dropxId} · {row.name} · {row.location}</p></div>
        <button className="button secondary compact" type="button" onClick={() => dialog.current?.close()}>Close</button>
      </div>
      <div className={styles.body}>
        <p>Counts used in this payout, at rate {units(item.rate)}. Use ⓘ on excluded dates for details. — means no matching payable line at this rate.</p>
        <div className="table-wrap"><ReportTable>
          <thead><tr><th scope="col">Date</th>{threshold ? <><th scope="col">Reported</th><th scope="col">Excluded</th></> : null}<th scope="col">{threshold ? "Payable" : "Count"}</th><th scope="col">Exclusion details</th></tr></thead>
          <tbody>{days.map(day => <tr key={day.date}><td>{day.date.split("-").reverse().join("/")}</td>{threshold ? <><td>{day.available ? units(day.reported) : "—"}</td><td>{day.available ? units(day.excluded) : "—"}</td></> : null}<td>{day.exclusion ? "0 · Excluded" : day.available ? units(day.count) : "—"}</td><td className={styles.reason}>
            {day.exclusion || day.excluded > 0 ? <>Excluded<PayoutExclusionDetails day={day} row={row} item={item} /></> : "—"}
          </td></tr>)}</tbody>
          <tfoot><tr><th scope="row">Total</th>{threshold ? <><td>{units(item.reportedCount ?? 0)}</td><td>{units(item.thresholdDeducted ?? 0)}</td></> : null}<td><strong>{units(item.count)}</strong></td><td /></tr></tfoot>
        </ReportTable></div>
        {!days.length ? <p>No day-wise calculation details are available for this payout.</p> : null}
      </div>
    </dialog>
  </>;
}

function PayoutExclusionDetails({ day, row, item }: { day: ReturnType<typeof payoutDailyCounts>[number]; row: WorkforcePayoutRow; item: WorkforcePayoutLine }) {
  const dialog = useCloseButtonDialog();
  const titleId = useId();
  const sourceCount = day.exclusion ? day.exclusion.sourceCount : day.reported;
  const excludedCount = day.exclusion ? day.exclusion.sourceCount : day.excluded;
  const countLabel = (value: number | null) => value === null ? "Unavailable in payout source" : units(value);
  return <>
    <button className={styles.trigger} type="button" aria-label={`Exclusion details for ${day.date}`} title="View exclusion details" onClick={() => dialog.current?.showModal()}><Info size={17} aria-hidden="true" /></button>
    <dialog ref={dialog} className={styles.dialog} aria-labelledby={titleId} onCancel={event => { event.preventDefault(); event.stopPropagation(); }} onKeyDown={event => { if (event.key === "Escape") event.stopPropagation(); }} onClick={event => event.stopPropagation()}>
      <div className={styles.head}><div><h2 id={titleId}>Exclusion details · {day.date.split("-").reverse().join("/")}</h2><p>{row.dropxId} · {row.name} · {row.location} · {item.label}</p></div><button className="button secondary compact" type="button" onClick={() => dialog.current?.close()}>Close</button></div>
      <div className={styles.body}>
        <dl className={styles.facts}>
          <dt>Reason</dt><dd>{day.exclusion?.reason ?? `${item.thresholdPeriod === "month" ? "Monthly" : "Daily"} combined minimum threshold`}</dd>
          {day.exclusion?.reference ? <><dt>Payment request</dt><dd>{day.exclusion.reference}</dd></> : null}
          {day.exclusion?.paymentStatus ? <><dt>Payment status</dt><dd>{day.exclusion.paymentStatus}</dd></> : null}
          <dt>{day.exclusion ? "Units before day exclusion" : "Reported units"}</dt><dd>{countLabel(sourceCount)}</dd>
          <dt>Excluded units</dt><dd>{countLabel(excludedCount)}</dd>
          <dt>Payable units in this payout</dt><dd>{units(day.count)}</dd>
          <dt>Rate</dt><dd>Rs {units(item.rate)}</dd>
          <dt>Value excluded at this rate</dt><dd>{excludedCount === null ? "Unavailable" : `Rs ${units(excludedCount * item.rate)}`}</dd>
        </dl>
        <p>The excluded value is calculated from these units and this rate. It is not the amount of the separate payment request.</p>
      </div>
    </dialog>
  </>;
}
