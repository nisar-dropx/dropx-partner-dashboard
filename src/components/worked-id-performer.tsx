"use client";
import {useState,useEffect,useRef} from 'react';
import {workedIdWorkerLabel} from '@/lib/worked-id-picker';
import {SearchableSelect} from './searchable-select';
import {workedIdRequest} from '@/lib/worked-id-request';
import {WorkedIdProviderActivity} from './worked-id-provider-activity';
import {WorkedIdSplit} from './worked-id-split';
import styles from './worked-id-review.module.css';

export function WorkedIdPerformer({row,month,disabled,onSaved,onEditing,onBusy}:{row:any;month:string;disabled:boolean;onSaved:(message:string)=>void;onEditing?:(open:boolean)=>void;onBusy?:(busy:boolean)=>void}){
 const [open,setOpen]=useState(false),[data,setData]=useState<any>(null),[loading,setLoading]=useState(false),[error,setError]=useState(''),[selected,setSelected]=useState(''),[reason,setReason]=useState(''),[confirmed,setConfirmed]=useState(false),[saving,setSaving]=useState(false),[sources,setSources]=useState<string[]>([]);
 const [split,setSplit]=useState(false);
 const [ownerWorked,setOwnerWorked]=useState('');
 const editRef=useRef(onEditing);editRef.current=onEditing;useEffect(()=>{editRef.current?.(open);return()=>editRef.current?.(false);},[open]);
 async function load(two=false){setSplit(two);setReason("");setOwnerWorked("");setOpen(true);setLoading(true);setError('');setData(null);setConfirmed(false);
  try{const d=await workedIdRequest('/api/provider-mapping/worked-id-review?'+new URLSearchParams({station:row.stationId,worker:row.workerId,date:row.date,month,mode:'performer'}),{cache:'no-store'});if(d.ownerVersion!==row.version)throw Error("Another reviewer changed the owner. Refresh this day.");setData(d);setSelected(row.workerId+'|'+row.stationId);setSources(d.sources.filter((s:any)=>s.remaining>0).map((s:any)=>s.id));}
  catch(e){setError(e instanceof Error?e.message:'Could not load the actual workers. Retry.');}finally{setLoading(false);}}
 const person=data?.candidates.find((p:any)=>p.workerId+'|'+p.stationId===selected),mapped=person?.workerId===row.workerId;
 async function save(){if(!person||!confirmed)return;setSaving(true);onBusy?.(true);setError('');
  try{const body=await workedIdRequest('/api/provider-mapping/worked-id-review',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({scope:'delivery_without_punch',mode:mapped?undefined:'assign_performer',sources:data.sources.filter((s:any)=>sources.includes(s.id)).map((s:any)=>({id:s.id,counts:s.counts,available:s.available,expectedOwner:row.workerId,ownerWorked:ownerWorked==='yes'})),entries:[{workerId:person.workerId,stationId:person.stationId,date:row.date,version:person.version,decision:mapped?'confirmed_work':'worked',reason,shares:[]}]})});onSaved(body.message);}
  catch(e){setError(e instanceof Error?e.message:'Save could not be confirmed. Check Final updates before retrying.');}finally{setSaving(false);onBusy?.(false);}}
 return <section className={styles.bulk}>
  {!open?<div className={styles.tabs}>
   <button type="button" className="button secondary compact" disabled={disabled} onClick={()=>load()}>Change worker</button>
   <button type="button" className="button secondary compact" disabled={disabled} onClick={()=>load(true)}>Split between two DAs</button>
  </div>:<>
   <div style={{display:'flex',justifyContent:'space-between',gap:12}}><strong>Who actually worked · {row.date}</strong><button type="button" disabled={saving} className="button secondary compact" onClick={()=>setOpen(false)}>Close worker selection</button></div>
   {loading&&<p role="status">Checking dated mappings, attendance and existing allocations…</p>}
   {error&&<p className={styles.warning} role="alert">{error} {!data&&<button type="button" onClick={()=>load(split)}>Retry</button>}</p>}
   {data&&<div className={styles.tabs}>
     <button type="button" disabled={saving} aria-pressed={!split} onClick={()=>{setSplit(false);setConfirmed(false);setError("");}}>One DA</button>
     <button type="button" disabled={saving} aria-pressed={split} onClick={()=>{setSplit(true);setError("");}}>Two DAs · split counts</button>
   </div>}
   {data&&split&&<WorkedIdSplit data={data} disabled={saving||disabled} onSaved={onSaved} onBusy={busy=>{setSaving(busy);onBusy?.(busy);}}/>}
   {data&&!split&&<>
    <SearchableSelect name={'actual-worker-'+row.key} value={selected} maxOptions={data.candidates.length} disabled={saving} placeholder="Find name or DropX ID" options={[...data.candidates].sort((a:any,b:any)=>Number(b.workerId===row.workerId)-Number(a.workerId===row.workerId)||a.name.localeCompare(b.name)).map((p:any)=>({value:p.workerId+'|'+p.stationId,label:workedIdWorkerLabel(p)+(p.workerId===row.workerId?' · Mapped associate':''),helper:p.stationCode+' · '+p.punches+' punches · '+p.deliveries+' own-ID deliveries · '+(p.method||'Own fixed pay')}))} onValueChange={value=>{setSelected(value);setOwnerWorked("");setConfirmed(false);setError('');}}/>
    <small className={styles.sub}>Dated station / parent / XPT mapping · own fixed pay retained</small>
    {person&&<p className={styles.scope}>{person.punches?person.punches+' punches already recorded':'No biometric punch'} · {person.deliveries} own-ID deliveries. Attendance counts once; this does not create a second fixed salary.</p>}
    {data.sources.map((s:any)=><label key={s.id} style={{display:'flex',alignItems:'center',gap:10,marginTop:8}}><input type="checkbox" checked={sources.includes(s.id)} disabled={saving||mapped||s.remaining<=0} onChange={e=>{setConfirmed(false);setSources(ids=>e.target.checked?[...ids,s.id]:ids.filter(id=>id!==s.id));}}/><span><WorkedIdProviderActivity providerId={s.providerId} name={s.name} stationId={row.stationId} month={month}/><small className={styles.sub}>{s.counts.total_delivery} reported · {s.remaining} unassigned</small></span></label>)}
    {person?.decision==='not_worked'&&!mapped&&<p className={styles.warning}>This person is marked absent. Reopen their saved day first.</p>}
    {!mapped&&<label>Did {row.name}, the mapped associate, also work that day?<select value={ownerWorked} disabled={saving} onChange={e=>{setOwnerWorked(e.target.value);setConfirmed(false);}}><option value="">Choose after checking the full day</option><option value="yes">Yes · all remaining counts go to this DA, keep owner attendance</option><option value="no">No — mark them absent after reallocating all work</option></select></label>}
    {mapped?<button type="button" className="button secondary compact" onClick={()=>setOpen(false)}>Keep mapped associate</button>:<>
    <label>Verification note<textarea value={reason} disabled={saving} maxLength={1800} onChange={e=>setReason(e.target.value)} placeholder="What confirms this person worked on this date?"/></label>
    <label style={{display:'flex',gap:8,alignItems:'center'}}><input type="checkbox" checked={confirmed} disabled={saving} onChange={e=>setConfirmed(e.target.checked)}/>I verified {person?.name||'the selected person'} did this work.</label>
    <button type="button" className="button" disabled={disabled||saving||!confirmed||!person||reason.trim().length<3||(!mapped&&!sources.length)||(!mapped&&(!ownerWorked||person.decision==='not_worked'))} onClick={save}>{saving?'Saving & recalculating…':mapped?'Confirm work & update payout':'Assign work & update payouts'}</button>
    </>}
   </>}
  </>}
 </section>;
}
