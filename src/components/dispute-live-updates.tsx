"use client";
import {createContext,useContext,useRef,useState,type ReactNode,type FormEvent} from "react";
import {reviewPayoutInline,refreshPayoutReviewTicket,type InlineDisputeResult} from "../app/payments/disputes/actions";
import {UrlPager} from "./url-pager";
import styles from "./payout-review-desk.module.css";
import {mergeDisputeChange,liveDisputeCount} from "../lib/dispute-live-state";

type Update=InlineDisputeResult & {fromStatus:string};
type LiveContext={view:string;status:string;updates:Map<string,Update>;update:(value:Update)=>void};
const Context=createContext<LiveContext|null>(null);
export function DisputeLiveProvider({children,view,status,scopeKey}:{children:ReactNode;view:string;status:string;scopeKey:string}){
 const [stored,setStored]=useState({scopeKey,updates:new Map<string,Update>()});
 const updates=stored.scopeKey===scopeKey?stored.updates:new Map<string,Update>();
 return <Context.Provider value={{view,status,updates,update:value=>setStored(prior=>({scopeKey,updates:mergeDisputeChange(prior.scopeKey===scopeKey?prior.updates:new Map<string,Update>(),value)}))}}>{children}</Context.Provider>;
}
export function DisputeLiveCount({initial,statuses}:{initial:number;statuses:string[]}){
 const live=useContext(Context);
 return <>{liveDisputeCount(initial,statuses,live?.updates.values()??[])}</>;
}
export function DisputeLivePager(props:Parameters<typeof UrlPager>[0]){
 const live=useContext(Context),removed=[...(live?.updates.values()??[])].filter(update=>update.removed).length;
 return <UrlPager {...props} total={Math.max(0,props.total-removed)}/>;
}
export function useDisputeLiveUpdates(){return useContext(Context);}
export function DisputeLiveTicket({id,status,version,children}:{id:string;status:string;version:number;children:ReactNode}){
 const live=useContext(Context),[busy,setBusy]=useState(false),[error,setError]=useState(""),[uncertain,setUncertain]=useState(false);
 const busyRef=useRef(false),update=live?.updates.get(id);
 async function submit(event:FormEvent<HTMLDivElement>){
  const form=event.target;if(!(form instanceof HTMLFormElement)||!form.querySelector('[name="dispute_id"]'))return;
  event.preventDefault();event.stopPropagation();if(busyRef.current)return;
  const data=new FormData(form),submitter=(event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement|null;
  if(submitter?.name)data.set(submitter.name,submitter.value);
  data.set("queue_view",live?.view??"team");data.set("queue_status",live?.status??"active");
  busyRef.current=true;setBusy(true);setError("");
  try{
   const result=await reviewPayoutInline(data);
   if(!result.ok){setError(result.error||"Unable to save this dispute.");return;}
   live?.update({...result,fromStatus:status});
  }catch{setUncertain(true);setError("The save could not be confirmed. Check this ticket before trying again.");}
  finally{busyRef.current=false;setBusy(false);}
 }
 async function retryDetails(){
  const data=new FormData();data.set("dispute_id",id);data.set("queue_view",live?.view??"team");data.set("queue_status",live?.status??"active");setBusy(true);
  try{const result=await refreshPayoutReviewTicket(data);if(!result.ok)throw Error(result.error);setUncertain(false);setError("");live?.update({...update,...result,fromStatus:status,refreshFailed:false});}
  catch{setError("Updated details could not load. Please try again.");}finally{setBusy(false);}
 }
 if(update?.removed)return null;
 if(update?.version && update.version>version){
  if(update.refreshFailed)return <section className={styles.card}><p role="status">Saved. Updated details could not load.</p><button type="button" className="button secondary" disabled={busy} onClick={()=>void retryDetails()}>Retry details</button>{error?<p role="alert">{error}</p>:null}</section>;
  return <>{update.ticket}</>;
 }
 return <div onSubmitCapture={event=>void submit(event)} aria-busy={busy} style={{minWidth:0}}>
  <fieldset disabled={busy||uncertain} style={{border:0,margin:0,padding:0,minWidth:0}}>{children}</fieldset>
  {busy?<p role="status" className={styles.hint}>Saving this dispute…</p>:null}
  {error?<p role="alert" className={styles.danger}>{error}</p>:null}
  {uncertain?<button type="button" className="button secondary" disabled={busy} onClick={()=>void retryDetails()}>Check updated ticket</button>:null}
 </div>;
}
