"use client";

import {useState} from "react";
import Link from "next/link";
import {LossStationTable} from "./loss-station-table";
import {LossWorkbook} from "./loss-workbook";
import {NlLiveCases} from "./nl-live-cases";
import {NlRecoveryDownloadButton} from "./nl-recovery-download-modal";
import type {NlLiveView} from "@/lib/ops-pulse/nl-live";
import type {LossFact} from "@/lib/ops-pulse/loss-station-summary";
import {lossFilterValues} from "@/lib/ops-pulse/loss-list-controls";
import {originBreakdown,originLink,recoveryOrigin,selectedOrigins,toggleOrigin} from "@/lib/ops-pulse/nl-recovery-origin";
import styles from "./nl-loss.module.css";

type ResultsView=Pick<NlLiveView,"cases"|"station"|"cluster"|"reason"|"latestMonth"|"phase"|"window"|"canDispute"|"canDesk"|"canApprove"|"outcomes"|"settings"|"canRecovered"|"showRedisputeBreakdown"|"origin"> & {month:string};
const money=new Intl.NumberFormat("en-IN",{style:"currency",currency:"INR",maximumFractionDigits:2});
const shortMonth=(value:string)=>new Date(value+"-01T00:00:00Z").toLocaleDateString("en-US",{month:"short",year:"2-digit",timeZone:"UTC"});

export function NlRecoveryResults({v,facts,href,back,ledgerReady,hasWorkbook}:{
 v:ResultsView; facts:LossFact[]; href:string; back:string; ledgerReady:boolean; hasWorkbook:boolean;
}){
 const [selection,setSelection]=useState<string[]>(v.showRedisputeBreakdown?selectedOrigins(v.origin):[]);
 const groups=v.showRedisputeBreakdown?originBreakdown(facts):[];
 const keys=groups.map(g=>g.origin);
 const active=(id:string)=>!selection.length||selection.includes(id);
 const visibleFacts=selection.length?facts.filter(r=>active(recoveryOrigin(r))):facts;
 const cases=selection.length?v.cases.filter(r=>active(recoveryOrigin(r))):v.cases;
 const single=/^\d{4}-\d\d$/.test(v.month);
 const filterOn=!!selection.length||keys.some(id=>id!=="current");
 const workbook=new URLSearchParams({kind:"nl",month:v.month,station:v.station,cluster:v.cluster,reason:v.reason,origin:selection.join(",")});
 const missing=selection.filter(s=>!keys.includes(s));
 const all=!selection.length;
 const filter=filterOn?<div className={styles.originBar} role="group" aria-label="Original loss month">
   <span>Recoverable by loss month</span>
   <button type="button" aria-pressed={all} onClick={()=>setSelection([])}>All</button>
   {groups.map(({origin,count,paise,total})=>{
    const current=origin==="current";
    const label=current?(single?shortMonth(v.month):"Same month"):shortMonth(origin)+" redisputes";
    return <label key={origin} data-selected={active(origin)} title={`${label} · ${count} recoverable of ${total} TIDs`}>
     <input type="checkbox" aria-label={label} checked={active(origin)} onChange={()=>setSelection(toggleOrigin(keys,selection,origin))}/>
     {label} <b>{count}</b> {money.format(paise/100)}
    </label>;
   })}
   {missing.length?<small>No matches for {missing.map(m=>m==="current"?"same month":shortMonth(m)).join(", ")}. Choose All to reset.</small>:null}
 </div>:null;
 return <>
  {hasWorkbook?<details className={styles.compactDetails}><summary>Bulk recovery update</summary>
   <LossWorkbook kind="nl" query={workbook.toString()} canUpload={v.canDispute} scope={v.station?`stations ${lossFilterValues(v.station).join(", ")}`:"your stations"}/>
  </details>:null}
  <LossStationTable key={selection.join(",")} facts={visibleFacts} title="Station recovery updates" href={originLink(href,selection)}
   ledgerReady={ledgerReady} showRedisputeBreakdown={v.showRedisputeBreakdown}
   headerControls={<>{filter}{!v.station&&v.cases.length?<NlRecoveryDownloadButton cases={cases} month={v.month} outcomes={v.outcomes} label="Download CSV"/>:null}</>}/>
  {v.station?<>
   <div className={styles.context}>
    <Link href={originLink(back,selection)}>← All station totals</Link>
    <span>Stations {lossFilterValues(v.station).join(", ")}</span>
   </div>
   <NlLiveCases key={selection.join(",")} stageView="final" month={v.month} latestMonth={v.latestMonth} cases={cases}
     window={v.window} initialPhase={v.phase} canDispute={v.canDispute} canDesk={v.canDesk}
     canApprove={v.canApprove} outcomes={v.outcomes} settings={v.settings} canRecovered={v.canRecovered}
     showRedisputeBreakdown={v.showRedisputeBreakdown} showOrigin={filterOn}/>
  </>:null}
 </>;
}
