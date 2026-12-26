"use client";
import {useRef,useState} from "react";
import {getAbsenceDetail} from "@/app/payments/process/actions";
import styles from "./finance-queue.module.css";

type Activity={name:string;code:string;active:boolean;deliveries:number;lastDay:string|null;days:{day:string;count:number}[]|null};
type Detail={
 info:Activity;recent:Activity;van?:string;workday:string;covered?:string;basis:string;unresolved?:boolean;
 used?:{client:string;id:string;deliveries:number;last_day:string}[];
 rates?:{client:string;id:string;method:string;rent?:string;rate?:string}[];
 pay?:{from:string;to:string;paid:number};
};
function amount(n:string|number) {
 return Number(n).toLocaleString("en-IN",{style:"currency",currency:"INR",maximumFractionDigits:2});
}
export function AbsenceDetail({id,label,station}:{id:string;label:string;station:string}){
 const modal=useRef<HTMLDialogElement>(null);
 const [record,setRecord]=useState<Detail|null>();
 async function open(){
   setRecord(undefined);
   modal.current?.showModal();
   try {setRecord(await getAbsenceDetail(id) || null);} catch {setRecord(null);}
 }
 return <>
  <button className={styles.person} type="button" onClick={open}>{label} ↗</button>
  <dialog aria-label="Associate activity and pay" ref={modal} className={styles.drawer}>
   <div className={styles.header}><div><small>{station} · Absence review</small>
    <h2>{record?.info?.name ?? label}</h2></div>
    <button type="button" className="button secondary compact" onClick={()=>modal.current?.close()}>Close</button>
   </div>
   {record===undefined ? <p role="status">Checking station records…</p> : !record ?
    <p>Unable to verify this assignment. Check the station and Fleet records.</p> :
    record.unresolved ? <p>No unique driver for {record.van || "this van"} on {record.workday}. Confirm the assignment with Fleet.</p> :
    <>
     <p>{record.info.code} · {record.van || station} · {record.workday}<br/><small>{record.basis}</small></p>
     <div className={styles.facts}>
      <div>Profile<strong>{record.recent.active?"Active":"Inactive or incomplete"}</strong></div>
      <div>Latest 15 days<strong>{record.recent.deliveries} deliveries</strong></div>
      <div>Last delivery in window<strong>{record.recent.lastDay || "None recorded"}</strong></div>
      <div>Station data through<strong>{record.covered || "Unavailable"}</strong></div>
     </div>
     <h3>15 days before the absence</h3>
     <p>{record.info.deliveries} deliveries · {record.info.days?.length || 0} delivery days</p>
     {record.used?.map((u,i)=><div key={i} className={styles.line}><span>{u.client} · {u.id || "No provider ID"}</span><b>{u.deliveries} delivered</b></div>)}
     {record.info.days?.length ? <details><summary>Daily delivery counts</summary>
      {record.info.days.map(d=><div className={styles.line} key={d.day}>{d.day}<b>{d.count}</b></div>)}
     </details>:null}
     <h3>Pay mapping on {record.workday}</h3>
     {record.rates?.map((r,i)=><div key={i}><small>{r.client} · {r.id} · {r.method?.replaceAll("_"," ")}</small>
        {r.rent && <div className={styles.line}>Daily van rent<b>{amount(r.rent)}</b></div>}
        {r.rate && <div className={styles.line}>Per delivery<b>{amount(r.rate)}</b></div>}</div>) ?? <p>No provider rate found for this date.</p>}
     <h3>Latest settled station payout</h3>
     {record.pay ? <div className={styles.line}>{record.pay.from} – {record.pay.to}<b>{amount(record.pay.paid)}</b></div> : <p>No settled payout found.</p>}
     <small>Delivery totals reflect imported records. Confirm leave and replacement work independently.</small>
    </>}
  </dialog>
 </>;
}
