"use client";
import { useState } from "react";
import { workedIdRequest } from "@/lib/worked-id-request";
import styles from "./worked-id-review.module.css";

type Options = {
  rows:{id:string;code:string}[];
  from:string;today:string;mapping:string;version:string;profile:string;
};
const endpoint="/api/provider-mapping/worked-id-review/station";

export function WorkedIdStationChange({row,disabled,onBusy,onSaved}:{
  row:any;disabled:boolean;onBusy:(value:boolean)=>void;onSaved:(message:string)=>void;
}) {
  const [options,setOptions]=useState<Options|null>(null);
  const [error,setError]=useState("");
  const [target,setTarget]=useState("");
  const [date,setDate]=useState("");
  const [reason,setReason]=useState("");
  const [loading,setLoading]=useState(false);
  const source={worker:row.workerId,station:row.stationId};
  const destination=options?.rows.find(site=>site.id===target);
  async function load(){
    setLoading(true);setError("");
    try{setOptions(await workedIdRequest(endpoint+"?"+new URLSearchParams(source),{cache:"no-store"}));}
    catch(e){setError(e instanceof Error?e.message:"Could not load station choices.");}
    finally{setLoading(false);}
  }
  async function save(){
    if(!options||!destination||disabled)return;
    if(!window.confirm("Move "+row.name+" from "+row.stationCode+" to "+destination.code+" effective "+date+"? This changes the Workforce profile and future pay station. Earlier dates keep their existing mapping."))return;
    setError("");onBusy(true);
    try{
      const result=await workedIdRequest(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({...source,target,date,reason,version:options.version,profile:options.profile,mapping:options.mapping})});
      onSaved("Workforce and pay station updated to "+destination.code+" from "+date+". "+
        (result.refreshed?"Check remaining dates for separate issues.":"Payout refresh pending. Check Workforce Payouts before release."));
    }catch(e){setError(e instanceof Error?e.message:"Refresh to check the station change.");}
    finally{onBusy(false);}
  }
  return <details onToggle={e=>{if(e.currentTarget.open&&!options&&!loading)void load();}}>
    <summary>Change permanent station</summary>
    <p>Use this for an onboarding error or permanent move. The provider ID and rates stay the same. For a temporary shift, review the individual dates below.</p>
    {loading&&<p role="status">Checking current profile and station access…</p>}
    {error&&<p role="alert" className={styles.warning}>{error}</p>}
    {options && (!options.rows.length ? <p>No other eligible station for this provider and profile.</p> :
      <div className={styles.bulkFields}>
        <label>New pay and profile station
          <select value={target} disabled={disabled} onChange={e=>setTarget(e.target.value)}>
            <option value="">Choose station</option>
            {options.rows.map(s=><option key={s.id} value={s.id}>{s.code}</option>)}
          </select>
        </label>
        <label>Effective from
          <input type="date" min={options.from} max={options.today} disabled={disabled} value={date} onChange={e=>setDate(e.target.value)}/>
        </label>
        <label>Reason for permanent change
          <input value={reason} maxLength={500} disabled={disabled} onChange={e=>setReason(e.target.value)}/>
        </label>
        <button type="button" className="button secondary" disabled={disabled||!destination||date<options.from||date>options.today||reason.trim().length<5} onClick={save}>
          Update profile and pay station
        </button>
      </div>)}
    {disabled&&<p>Clear selected day decisions before changing the permanent station.</p>}
  </details>;
}
