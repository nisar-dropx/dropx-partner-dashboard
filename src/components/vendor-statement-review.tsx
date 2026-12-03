import { generateVendorBillingCycle, recordVendorServiceUnits, reviewVendorAdhoc, reopenVendorStatement } from "@/app/vendors/actions";
import { SubmitButton } from "@/components/submit-button";
import type { calculateVendorStatement } from "@/lib/vendor-statement";

type Snapshot = ReturnType<typeof calculateVendorStatement>;
export function VendorStatementReview({ cycle, contract, section, canEdit }: {
  cycle: { id: string; period_start: string; period_end: string; updated_at: string; reviewed_at: string | null; attendance_snapshot: Snapshot | null; status: string };
  contract: { id: string; attendance_source: string; rate_type: string; terms?: { secondary_hourly_rate?: number } };
  section: string; canEdit: boolean;
}) {
  const snapshot = cycle.attendance_snapshot;
  const editable = canEdit && cycle.status === "ready";
  const common = <><input type="hidden" name="contract_id" value={contract.id}/><input type="hidden" name="cycle_id" value={cycle.id}/><input type="hidden" name="version" value={cycle.updated_at}/><input type="hidden" name="return_section" value={section}/></>;
  return <details className="vendor-statement-review" open={!cycle.reviewed_at}>
    <summary>Service statement · {cycle.reviewed_at ? "Confirmed" : "Review required"} · {contract.attendance_source === "manual" ? "Manual service records / confirmed exceptions" : contract.attendance_source} · {snapshot?.adhoc?.length ?? 0} ad hoc matches</summary>
    <div className="panel-body">
      <p className="subtle">Review the original van, station and deployment reason. Confirmed vendor absence deducts one day regardless of how many replacement trips were booked. Unrelated extra capacity does not reduce vendor rent.</p>
      <h4>Ad hoc validation</h4>
      {snapshot?.adhoc?.length ? <div className="table-wrap"><table className="table"><thead><tr><th>Date / request</th><th>Station / reason</th><th>Ad hoc cost</th><th>Validation</th></tr></thead><tbody>{snapshot.adhoc.map(row => <tr key={row.id}>
        <td>{row.work_date}<br/><a href={`https://fin.dropxlogistics.com/payments/requests?view=${row.id}`} target="_blank" rel="noreferrer">{row.request_no}</a></td>
        <td>{row.station_code}<br/>{row.reason.replaceAll("_", " ")}</td><td>₹{Number(row.amount).toLocaleString("en-IN")}</td>
        <td><strong>{row.decision === "deduct" ? "Absence confirmed" : row.decision === "exclude" ? "Excluded with reason" : row.decision === "mismatch" ? "Mismatch — blocked" : "Awaiting validation"}</strong>{row.note ? <p>{row.note}</p> : null}
          {editable ? <form action={reviewVendorAdhoc} className="vendor-review-controls">{common}<input type="hidden" name="request_id" value={row.id}/><input type="hidden" name="fingerprint" value={row.fingerprint}/>
            <label>Decision<select className="select" name="decision" defaultValue={row.decision === "pending" ? "" : row.decision} required><option value="">Choose decision</option>{row.reason === "vendor_absent" && row.vehicle_id ? <option value="deduct">Confirm absence deduction</option> : null}<option value="exclude">Exclude from deduction</option><option value="mismatch">Flag source mismatch</option></select></label>
            <label>Evidence / reason<input className="field" name="note" defaultValue={row.note} minLength={5} required/></label><SubmitButton className="button secondary" pendingText="Saving">Save validation</SubmitButton>
          </form> : null}</td>
      </tr>)}</tbody></table></div> : <p>No matching replacement requests in this calculation. Refresh to check for newly recorded ad hoc deployments.</p>}
      <details><summary>Daily attendance and service units</summary><div className="table-wrap" style={{ maxHeight: 280, overflow: "auto" }}><table className="table"><thead><tr><th>Date</th><th>Payable units</th><th>Basis / evidence</th></tr></thead><tbody>{snapshot?.daily?.map(row => <tr key={row.day}><td>{row.day}</td><td>{row.units}</td><td>{row.deducted ? "Validated vendor absence" : row.note || (contract.attendance_source === "manual" && contract.rate_type === "fixed_cycle" ? "Fixed contract — no confirmed absence" : "Source service record")}</td></tr>)}</tbody></table></div></details>
      {editable ? <details><summary>Record service / correct attendance</summary><form action={recordVendorServiceUnits} className="form-grid four">{common}
        <label>From date<input className="field" type="date" name="from_date" defaultValue={cycle.period_start} min={cycle.period_start} max={cycle.period_end} required/></label>
        <label>Through date<input className="field" type="date" name="to_date" defaultValue={cycle.period_end} min={cycle.period_start} max={cycle.period_end} required/></label>
        <label>Service line<select className="select" name="service_code"><option value="primary">Primary service</option>{Number(contract.terms?.secondary_hourly_rate) > 0 ? <option value="housekeeping">Housekeeping hours</option> : null}</select></label>
        <label>{contract.rate_type === "hourly" ? "Hours per selected day" : contract.rate_type === "per_visit" ? "Visits per selected day" : "Day credit (0, 0.5 or 1)"}<input className="field" type="number" name="units" min="0" step="0.01" required/></label>
        <label>Evidence / correction reason<input className="field" name="note" minLength={5} placeholder="Approved roster, service log or absence evidence" required/></label>
        <SubmitButton className="button secondary" pendingText="Saving">Save service records</SubmitButton>
      </form><p className="subtle">The same units apply to each selected calendar day. Enter zero for confirmed non-service days. Every correction is retained in the audit history.</p></details> : null}
      {snapshot?.lines?.map(line => <p key={line.service}><strong>{line.service === "housekeeping" ? "Housekeeping" : "Primary service"}</strong> · {line.units} units · ₹{line.amount.toLocaleString("en-IN")}</p>)}
      {snapshot?.blockers?.length ? <div className="message-panel error"><strong>{snapshot.blockers.length} unresolved checks</strong><ul>{snapshot.blockers.slice(0,8).map((blocker,i) => <li key={i}>{blocker}</li>)}</ul>{snapshot.blockers.length > 8 ? <p>Remaining checks are shown in the daily service records.</p> : null}</div> : null}
      {editable ? <div className="vendor-review-actions"><form action={generateVendorBillingCycle}>{common}<SubmitButton className="button secondary" pendingText="Refreshing">Refresh calculation</SubmitButton></form>
        <form action={generateVendorBillingCycle}>{common}<input type="hidden" name="confirm_statement" value="yes"/><SubmitButton className="button primary" pendingText="Confirming" disabled={Boolean(snapshot?.blockers?.length)} confirmTitle="Confirm service statement" confirmMessage="Confirm that service records and all absence deductions for this period are complete?">Confirm service & deductions</SubmitButton></form>
      </div> : null}
      {canEdit && ["cancelled", "rejected", "returned"].includes(cycle.status) ? <form action={reopenVendorStatement}>{common}<p>Correction is available only if no bank file or payment has been started. The previous Finance request remains in history.</p><SubmitButton className="button secondary" pendingText="Reopening">Reopen for correction</SubmitButton></form> : null}
    </div>
  </details>;
}
