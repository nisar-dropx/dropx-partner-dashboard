"use client";

import {useEffect,useState} from "react";
import styles from "./nl-loss.module.css";
import cards from "./loss-redispute-desk.module.css";

const path="/api/ops-pulse/lsc-connection";
type Status={state:string;pending?:boolean;finished?:string;tracked?:number;verified?:number;diagnostic?:boolean};
const messages:Record<string,string>={
  disconnected:"Sign in with the DropX account that can see Payments cases.",
  "session-required":"Amazon needs a fresh sign-in. Checks and reminders are paused.",
  reading:"Checking ticket access and Excel attachments…",
  delayed:"Check delayed. The next scheduled scan will retry.",
  partial:"Some cases still need review.",
  failed:"The last check failed.",
  complete:"Check complete.",
  pending:"A sign-in is already open. Finish it or cancel to start again.",
  "wrong-account":"No tracked Payments ticket found. Check the DropX account in the Amazon window.",
  "sign-in":"Finish signing in to Amazon, then try Verify again.",
  tracker:"No active tickets to verify. Check the tracking list.",
  expired:"Sign-in expired. Start again.",
  unavailable:"Could not reach the LSC connection. Retry shortly."
};
export function LscConnection(){
  const [status,set]=useState<Status>();
  const [view,setView]=useState("");
  const [busy,setBusy]=useState("");
  const [note,setNote]=useState("");
  async function refresh(){
    try{
      const res=await fetch(path,{cache:"no-store"});
      if(!res.ok)throw Error();
      set(await res.json());
    }catch{set({state:"unavailable"});}
  }
  useEffect(()=>{void refresh();},[]);
  useEffect(()=>{
    if(status?.state!=="reading")return;
    const timer=setInterval(()=>{void refresh();},15000);
    return ()=>clearInterval(timer);
  },[status?.state]);
  async function connect(action:"start"|"finish"|"cancel"){
    if(busy)return;
    setBusy(action);setNote("");
    try{
      const res=await fetch(path,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action})});
      if(!res.ok)throw Error();
      const reply=await res.json();
      if(reply.state==="started")setView(reply.url);
      else if(["connected","cancelled","expired"].includes(reply.state)||action==="cancel")setView("");
      if(!["connected","cancelled","started"].includes(reply.state))
        setNote((messages[reply.state]||messages.unavailable)+(reply.phase?" ("+reply.phase+")":""));
      await refresh();
    }catch{setNote(messages.unavailable);}
    finally{setBusy("");}
  }
  if(!status)return null;
  const pending=status.pending||!!view;
  return <div className={cards.listTools} style={{fontSize:13,padding:"10px 12px",background:"white"}}>
    <strong>Amazon LSC</strong>
    <span role="status">{busy ? (busy==="finish"?"Verifying access…":"Please wait…") : note || (pending ?
      "Sign in to Amazon within 9 minutes, then return here and select Verify." : messages[status.state])}</span>
    {!pending && status.finished && <span>
      {status.diagnostic?"Read-only check · ":""}{status.verified??0} of {status.tracked??0} tracked tickets verified ·{" "}
      {new Date(status.finished).toLocaleString("en-IN",{timeZone:"Asia/Kolkata",day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"})} IST
    </span>}
    {!pending && <span>Scans at 9 am, 2 pm and 7 pm IST · Follow-up after 3 quiet days</span>}
    <div style={{marginLeft:"auto",display:"flex",flexWrap:"wrap",gap:6}}>
      {pending ? <>
        {view && <button type="button" className={styles.button}
          onClick={()=>window.open(view,"_blank","noopener,noreferrer")}>Open Amazon sign-in</button>}
        <button type="button" disabled={!!busy} className={styles.button} onClick={()=>connect("finish")}>Verify</button>
        <button type="button" disabled={!!busy} className={styles.button} onClick={()=>connect("cancel")}>Cancel</button>
      </> : <>
        <button type="button" className={styles.button} disabled={!!busy} onClick={()=>refresh()}>Refresh status</button>
        <button type="button" className={styles.button} disabled={!!busy} onClick={()=>connect("start")}>
          {["disconnected","session-required","unavailable"].includes(status.state)?"Connect LSC":"Reconnect LSC"}
        </button>
      </>}
    </div>
  </div>;
}
