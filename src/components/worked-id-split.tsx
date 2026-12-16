"use client";
import { useState } from "react";
import { SearchableSelect } from "./searchable-select";
import { workedIdRequest } from "@/lib/worked-id-request";
import { workedIdWorkerLabel } from "@/lib/worked-id-picker";
import {
  workedIdCounts, workedIdMetrics, workedIdPaymentMetrics, workedIdPaymentLabels,
  workedIdShareError, updateWorkedIdPaymentShare,
} from "@/lib/worked-id-review";
import styles from "./worked-id-review.module.css";

type Counts = ReturnType<typeof workedIdCounts>;
type Candidate = {workerId:string;stationId:string;stationCode:string;version:number;name:string;decision:string;dropxId:string};
type Source = {id:string;providerId:string;client:string;name:string;remaining:number;counts:Counts;available:Counts};
const key = (c:Candidate)=>c.workerId+"|"+c.stationId;

export function WorkedIdSplit({data,disabled,onBusy,onSaved}:{
  data:{ownerId:string;ownerVersion:number;stationId:string;date:string;candidates:Candidate[];sources:Source[]};
  disabled:boolean;onBusy:(busy:boolean)=>void;onSaved:(message:string)=>void;
}) {
  const sources = data.sources.filter(s=>s.remaining>=2);
  const owner = data.candidates.find(c=>c.workerId===data.ownerId);
  const [sourceId,setSourceId] = useState(sources.length===1?sources[0].id:"");
  const [first,setFirst] = useState("");
  const [second,setSecond] = useState(owner && owner.decision!=="not_worked"?key(owner):"");
  const [ownerStatus,setOwnerStatus] = useState("");
  const [counts,setCounts] = useState<Record<string,string>>({});
  const [reason,setReason] = useState("");
  const [confirmed,setConfirmed] = useState(false);
  const [error,setError] = useState("");
  const source=sources.find(s=>s.id===sourceId);
  const a=data.candidates.find(c=>key(c)===first), b=data.candidates.find(c=>key(c)===second);
  const retained=b?.workerId===data.ownerId;
  const options=(exclude?:string)=>data.candidates.filter(c=>c.workerId!==exclude && c.decision!=="not_worked")
    .map(c=>({value:key(c),label:workedIdWorkerLabel(c),helper:c.stationCode+(c.workerId===data.ownerId?" · ID owner":"")}));
  if (!sources.length) return <p role="status">Splitting needs at least two remaining deliveries on the same ID. Check existing allocations in Final updates.</p>;
  const available=source?.available || workedIdCounts({});
  const metrics=workedIdPaymentMetrics.filter(k=>available[k]>0);
  const quantities=metrics.reduce((q,k)=>updateWorkedIdPaymentShare(available,q,k,Number(counts[k]||0)),workedIdCounts({}));
  const rest=workedIdCounts({});
  for(const k of workedIdMetrics) rest[k]=available[k]-quantities[k];
  const complete=!!source && metrics.every(k=>counts[k]?.trim());
  const problem=complete && (workedIdShareError(available,quantities,true) || workedIdShareError(available,rest,true));
  const ready=!!a && !!b && a.workerId!==b.workerId && complete && !problem && (retained || !!ownerStatus) && reason.trim().length>=3;
  function reset(){setConfirmed(false);setError("");}
  async function save(){
    if (!ready || !confirmed || disabled || !source || !a || !b) return;
    onBusy(true);setError("");
    try {
      const body=await workedIdRequest("/api/provider-mapping/worked-id-review",{
        method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({
          mode:"split_performers", reportStationId:data.stationId, ownerId:data.ownerId,
          ownerVersion:data.ownerVersion, ownerWorked:retained || ownerStatus==="yes",confirmed,
          source:{id:source.id,providerId:source.providerId,client:source.client,counts:source.counts,available,quantities},
          entries:[a,b].map(({workerId,stationId,version})=>({workerId,stationId,version,date:data.date,reason,decision:"worked"})),
        }),
      });
      onSaved(body.message);
    }catch(e){setError(e instanceof Error?e.message:"Check Final updates before retrying.");setConfirmed(false);}
    finally{onBusy(false);}
  }
  return <div className={styles.splitWorkers}>
    <label>Imported ID · {data.date}
      <select value={sourceId} disabled={disabled} onChange={e=>{setSourceId(e.target.value);setCounts({});reset();}}>
        <option value="">Choose one report</option>
        {sources.map(s=><option key={s.id} value={s.id}>{s.providerId} · {s.name} · {s.client} · {s.remaining} of {s.counts.total_delivery} left</option>)}
      </select>
    </label>
    <div className={styles.bulkFields}>
      <label>DA 1 · enter their counts
        <SearchableSelect name={"split-first-"+data.date} value={first} options={options(data.ownerId)}
          maxOptions={data.candidates.length} placeholder="Search name or DropX ID" disabled={disabled}
          onValueChange={v=>{setFirst(v);if(v && v.split("|")[0]===b?.workerId)setSecond("");reset();}}/>
      </label>
      <label>DA 2 · receives the balance
        <SearchableSelect name={"split-second-"+data.date} value={second} options={options(a?.workerId)}
          maxOptions={data.candidates.length} placeholder="Owner or another DA" disabled={disabled}
          onValueChange={v=>{setSecond(v);setOwnerStatus("");reset();}}/>
      </label>
    </div>
    {b && !retained && <label>Did {owner?.name || "the ID owner"} work elsewhere that day?
      <select value={ownerStatus} disabled={disabled} onChange={e=>{setOwnerStatus(e.target.value);reset();}}>
        <option value="">Verify the full day</option><option value="yes">Yes · keep verified attendance</option>
        <option value="no">No · exclude the owner’s day from pay</option>
      </select>
    </label>}
    {source && <table><thead><tr><th>Work</th><th>Left</th><th>{a?.name || "DA 1"}</th><th>{b?.name || "DA 2"}</th></tr></thead>
      <tbody>{metrics.map(k=><tr key={k}>
        <td>{workedIdPaymentLabels[k]}</td><td>{available[k]}</td>
        <td><input type="number" inputMode="numeric" step={1} min={k==="total_delivery"?1:0} max={available[k]-(k==="total_delivery"?1:0)}
          value={counts[k]??""} disabled={disabled} aria-label={"DA 1 "+workedIdPaymentLabels[k]}
          onChange={e=>{setCounts({...counts,[k]:e.target.value});reset();}}/></td>
        <td>{counts[k]?rest[k]:"—"}</td>
      </tr>)}</tbody></table>}
    {problem && <p role="alert" className={styles.warning}>{problem}</p>}
    <label>Verification note<textarea disabled={disabled} maxLength={1800} value={reason} placeholder="How did you verify the split?" onChange={e=>{setReason(e.target.value);reset();}}/></label>
    <label className={styles.check}><input type="checkbox" disabled={!ready || disabled} checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>
      {ready ? `I verified ${a?.name} (${quantities.total_delivery}) and ${b?.name} (${rest.total_delivery}) worked on ${data.date}.` : "Verify both workers and their counts before saving."}
    </label>
    {error && <p className={styles.warning} role="alert">{error}</p>}
    <button type="button" className="button" disabled={disabled || !ready || !confirmed} onClick={save}>Save split &amp; update payouts</button>
  </div>;
}
