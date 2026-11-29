"use client";
import { useEffect, useState } from "react";
import { LossPidTimeline } from "./loss-pid-timeline";
import { TrackingDetailModal } from "./tracking-detail-modal";
import type { PidEvent } from "@/lib/ops-pulse/loss-pid-history";
import type { LossCorrespondence } from "@/lib/ops-pulse/loss-correspondence";
import styles from "./nl-loss.module.css";
import detailStyles from "./loss-shipment-history.module.css";

export function lossUpdateTime(value?: string) {
  if (!value || !Number.isFinite(Date.parse(value))) return "—";
  return new Date(value).toLocaleString("en-IN", {
    day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: true, timeZone: "Asia/Kolkata",
  }) + " IST";
}
type Detail = {
  status: string; decision: string; stage: string; sourceUpdatedAt: string; correspondence: LossCorrespondence[];
  request: {status:string;remarks:string;reason:string;desk_note:string;updated_by_name:string;updated_at:string;filed_at:string|null} | null;
  ticketAccess:boolean; ticketHistory:Array<{id:string;month:string;action:string;note:string;actor:string;at:string;reference:string;stationReference:string;status:string}>;
  ticket: {status:string;reference:string;stationReference:string;url:string;note:string;actor:string;at:string} | null;
};
const safeLink = (value: string) => { try { const url=new URL(value); return url.protocol==='https:' && !url.username && !url.password ? url.href : undefined; } catch { return undefined; } };
const stageLabels:Record<string,string>={eDSP1:'Station dispute window',eDSP2:'Station response window',NL1:'Amazon review',NL2:'Final Amazon review',Completed:'Completed'};
const ticketStates:Record<string,string>={approved:'Approved · ticket to file',with_vendor:'Awaiting Amazon',won:'Non-recoverable',lost:'Recoverable',awaiting_review:'Awaiting review',returned:'Station correction needed',awaiting_station:'Awaiting station',cancelled:'Cancelled'};
export function LossShipmentHistory({ month, caseKey, tid, station, approximate }: { month: string; caseKey: string; tid: string; station?:string; approximate?:boolean }) {
  const [tab,setTab]=useState('replies');
  const [data,setData]=useState<{events:PidEvent[];tid:string;detail:Detail}|null>(null);
  const [error,setError]=useState(''),[retry,setRetry]=useState(0),[loading,setLoading]=useState(true);
  useEffect(()=>{
    const controller=new AbortController(); setLoading(true); setError(''); setData(null);
    fetch(`/api/ops-pulse/losses/history?${new URLSearchParams({month,case:caseKey})}`,{cache:'no-store',signal:controller.signal})
      .then(async r=>{const j=await r.json(); if(!r.ok)throw Error(j.error || 'Details could not be loaded.'); return j;})
      .then(j=>{if(!controller.signal.aborted)setData(j);})
      .catch(e=>{if(!controller.signal.aborted)setError(e.message);})
      .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return ()=>controller.abort();
  },[month,caseKey,retry]);
  const detail=data?.detail;
  return <section className={`${styles.shipmentHistory} ${detailStyles.detail}`} aria-label={`Shipment history for tracking ID ${tid}`}>
    <div className={detailStyles.head}><strong>{tid} · {month}</strong><div>{detail ? <span className={detailStyles.status}>{detail.status}</span> : null}<button type="button" className={styles.button} onClick={()=>setRetry(n=>n+1)} disabled={loading}>Refresh details</button></div></div>
    <div className={detailStyles.tabs} role="tablist" aria-label={`Shipment ${tid} sections`}>
      {[['replies','Tickets & replies'],['tracking','SCC tracking'],['history','Change history']].map(([key,label])=><button type="button" role="tab" aria-selected={tab===key} key={key} onClick={()=>setTab(key!)}>{label}</button>)}
    </div>
    {tab==='tracking' ? approximate ? <p>The exact tracking ID is unavailable for this case.</p> : <TrackingDetailModal key={retry} inline trackingId={tid} stationHint={station} onClose={()=>setTab('replies')}/> : loading ? <p role="status">Loading shipment details…</p> : error ? <p role="alert">{error}</p> : data && detail ? tab==='history' ? <LossPidTimeline key={`${month}:${caseKey}:${retry}`} month={month} caseKey={caseKey} initiallyOpen embedded loaded={data}/> : <>
      <div className={detailStyles.context}><span>Amazon status: <b>{detail.decision || 'Not recorded'}</b>{detail.stage ? ` · ${stageLabels[detail.stage] || detail.stage}` : ''}</span><span>Last synced {lossUpdateTime(detail.sourceUpdatedAt)}</span></div>
      {detail.ticket ? <div className={detailStyles.ticket}><strong>Ticket follow-up · {ticketStates[detail.ticket.status] || detail.ticket.status}</strong><p>Station ticket: <b>{detail.ticket.stationReference || 'Not recorded'}</b> · LSC ticket: <b>{detail.ticket.reference || 'Not recorded'}</b>{safeLink(detail.ticket.url) ? <> · <a href={safeLink(detail.ticket.url)} target="_blank" rel="noreferrer">Open ticket ↗</a></> : null}</p>{detail.ticket.note ? <p>{detail.ticket.note}</p>:null}<small>{detail.ticket.actor || 'Author not recorded'} · {lossUpdateTime(detail.ticket.at)}</small></div> : detail.ticketAccess ? <p className={detailStyles.note}>No separate ticket reference recorded. Disputes and replies recorded below remain available.</p> : null}
      {detail.ticketHistory?.length ? <details className={detailStyles.request}><summary>Ticket updates · {detail.ticketHistory.length}</summary>{detail.ticketHistory.map(t=><div key={t.id} className={detailStyles.ticket}><strong>{t.reference || t.stationReference} · {ticketStates[t.status] || t.status}</strong><p>{t.note}</p><small>{t.actor} · {lossUpdateTime(t.at)} · {t.month}</small></div>)}</details> : null}
      {detail.request ? <details className={detailStyles.request} open={['draft','submitted','returned'].includes(detail.request.status)}><summary>Station request · {detail.request.status==='submitted'?'Submitted · filing not yet confirmed':detail.request.status==='filed'?'Filed':detail.request.status==='returned'?'Returned for correction':'Draft'}</summary><p><b>{detail.request.reason}</b></p><p>{detail.request.remarks}</p>{detail.request.desk_note?<p>Desk update: {detail.request.desk_note}</p>:null}<small>{detail.request.updated_by_name || 'Author not recorded'} · {lossUpdateTime(detail.request.updated_at)}</small></details> : null}
      {detail.correspondence.length ? detail.correspondence.map((c,i)=><article key={i} className={detailStyles.round}>
        <strong>{c.round ? `Dispute round ${c.round}` : 'Dispute & response'}{i===0?' · latest saved details':''}</strong>
        <div className={detailStyles.messages}><div><h4>Our submission</h4>{c.reason?<b>{c.reason}</b>:null}<p>{c.partner || 'Submission text not recorded.'}</p><small>{c.partnerBy || 'Author not recorded'} · {lossUpdateTime(c.partnerAt)}</small></div><div><h4>Amazon response</h4><p>{c.amazon || 'No Amazon reply recorded for this round.'}</p>{c.amazon?<small>{c.amazonBy || 'Responder not recorded'} · {lossUpdateTime(c.amazonAt)}</small>:null}</div></div>
      </article>) : <p>No dispute or Amazon reply text recorded yet.</p>}
    </> : null}
  </section>;
}
