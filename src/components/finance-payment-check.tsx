type Activity = {
  code: string; name: string; role: string; workDay: string; active: boolean;
  lastDay: string | null; deliveries: number; days: {day: string; count: number}[] | null;
};
export type FinanceReview = {
  id: string; token: string; approved: boolean; reviewer: string | null; at: string | null;
  evidence: Activity | null; performer: Activity | null; reason: string | null; workDay: string | null;
  teamLeadMatch?: boolean; canApprove: boolean; block: string | null; alert: string | null; provider: string | null;
};

function ActivityDetails({label, row}: {label: string; row: Activity}) {
  return <details>
    <summary style={{cursor:"pointer"}}>{label} · <strong>{row.code}</strong> · {row.name} · {row.deliveries} deliveries</summary>
    <small>{row.role} · {row.active ? "Active" : "Inactive or incomplete"} · 15 days before {row.workDay}</small>
    <div>{row.days?.map(d => <div key={d.day}>{d.day} · {d.count} delivered</div>) ?? "No verified station deliveries in this window."}</div>
  </details>;
}

export function FinancePaymentCheck({review}: {review?: FinanceReview}) {
  if (!review) return <p role="alert">Finance check unavailable. Refresh before release.</p>;
  return <section style={{display:"grid", gap:6, padding:12, background:"#f5f7fa",borderRadius:10}}>
    <input type="hidden" name="review_token" value={review.token}/>
    <strong>{review.approved ? "Finance approved · " + (review.reviewer || "Verified reviewer") : "Finance review required"}</strong>
    <span>{[review.workDay,review.reason?.replaceAll("_"," "),review.provider].filter(Boolean).join(" · ")}</span>
    {review.evidence && <ActivityDetails label="Marked absent" row={review.evidence}/>}
    {review.performer && <ActivityDetails label="Performer" row={review.performer}/>}
    {review.teamLeadMatch && <strong style={{color:"#854d0e"}}>Team Lead account match · Check the beneficiary and proof before approving.</strong>}
    {review.alert && <strong style={{color:"#92400e"}}>{review.alert}</strong>}
    {review.block ? <strong role="alert" style={{color:"#991b1b"}}>{review.block}</strong> :
      !review.approved && (review.canApprove ? <>
        <small>Check the payee, account, amount and work evidence. The absent DA is not the replacement. Return discrepancies before release.</small>
        <small>Approving confirms you verified this beneficiary and supporting evidence.</small>
        {review.alert && <input className="field" name="review_note" maxLength={500} placeholder="How did you verify the extra volume?" aria-label="Volume evidence"/>}
      </> : <small>Requires an independent Accounts Executive or Finance Manager assigned to this station.</small>)}
  </section>;
}
