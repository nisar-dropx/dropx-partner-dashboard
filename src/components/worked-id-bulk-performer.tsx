"use client";
import {useState,useEffect,useRef} from 'react';
import {workedIdWorkerLabel} from '@/lib/worked-id-picker';
import {SearchableSelect} from './searchable-select';
import {workedIdRequest} from '@/lib/worked-id-request';
import styles from './worked-id-review.module.css';
export function WorkedIdBulkPerformer({rows,month,disabled,onSaved,onBusy,onEditing}:{rows:any[];month:string;disabled:boolean;onSaved:(message:string)=>void;onBusy:(busy:boolean)=>void;onEditing?:(open:boolean)=>void}){
 const [days,setDays]=useState<any[]>([]),[open,setOpen]=useState(false),[loading,setLoading]=useState(false),[saving,setSaving]=useState(false),[error,setError]=useState(''),[person,setPerson]=useState(''),[reason,setReason]=useState(''),[ownerWorked,setOwnerWorked]=useState(''),[confirmed,setConfirmed]=useState(false);
 const first=rows[0];
 const editRef=useRef(onEditing);editRef.current=onEditing;useEffect(()=>{editRef.current?.(open);return()=>editRef.current?.(false);},[open]);
 async function load(){setOpen(true);setLoading(true);setDays([]);setError('');setConfirmed(false);setOwnerWorked('');
  try{if(!first||rows.some(r=>r.workerId!==first.workerId||r.stationId!==first.stationId))throw Error('Choose dates for one associate at one station.');
   const data=await workedIdRequest('/api/provider-mapping/worked-id-review?'+new URLSearchParams({station:first.stationId,worker:first.workerId,date:first.date,dates:rows.map(r=>r.date).join(','),month,mode:'performer'}),{cache:'no-store'});
   setDays(data.days);setPerson(first.workerId+'|'+first.stationId);
  }catch(e){setError(e instanceof Error?e.message:'Could not check selected dates.');}finally{setLoading(false);}}
 const candidates=(days[0]?.candidates||[]).filter((p:any)=>days.every(d=>d.candidates.some((c:any)=>c.workerId===p.workerId&&c.stationId===p.stationId&&(c.decision!=='not_worked'||c.workerId===first.workerId))));
 const selected=candidates.find((p:any)=>p.workerId+'|'+p.stationId===person),mapped=selected?.workerId===first?.workerId;
 async function save(){if(!selected||!confirmed)return;setSaving(true);onBusy(true);setError('');
  try{const entries=days.map(d=>{const c=d.candidates.find((p:any)=>p.workerId===selected.workerId&&p.stationId===selected.stationId);return {workerId:c.workerId,stationId:c.stationId,date:d.date,version:c.version,decision:mapped?'confirmed_work':'worked',reason,shares:[],sources:mapped?[]:d.sources.filter((s:any)=>s.remaining>0).map((s:any)=>({id:s.id,counts:s.counts,expectedOwner:d.ownerId,available:s.available,ownerWorked:ownerWorked==='yes'}))};});
   const result=await workedIdRequest('/api/provider-mapping/worked-id-review',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({mode:'assign_performer_batch',entries})});onSaved(result.message);
  }catch(e){setError(e instanceof Error?e.message:'Save could not be confirmed. Check Final updates before retrying.');}finally{setSaving(false);onBusy(false);}}
 return <section className={styles.bulk}>{!open?<button type="button" className="button secondary compact" disabled={disabled||rows.length<2} onClick={load}>{workedIdWorkerLabel(first || {})} · Change worker ▾</button>:<>
  <div style={{display:'flex',justifyContent:'space-between',gap:8}}><strong>Actual worker · {days.length||rows.length} dates</strong><button type="button" className="button secondary compact" disabled={saving} onClick={()=>setOpen(false)}>Close</button></div>
  {loading&&<p role="status">Checking selected dates together…</p>}{error&&<p role="alert" className={styles.warning}>{error} {!days.length&&<button type="button" onClick={load}>Retry</button>}</p>}
  {!!days.length&&<><SearchableSelect name="bulk-actual-worker" value={person} disabled={saving} placeholder="Worker eligible on all selected dates" options={candidates.map((p:any)=>({value:p.workerId+'|'+p.stationId,label:workedIdWorkerLabel(p)+(p.workerId===first.workerId?' · Mapped associate':''),helper:p.stationCode}))} onValueChange={v=>{setPerson(v);setConfirmed(false);}}/>
   <small className={styles.sub}>Only workers eligible on every selected date appear. For a shared ID, open the date and choose Split between two DAs.</small>
   <div style={{display:'flex',gap:6,flexWrap:'wrap',margin:'8px 0'}}>{days.map(d=><span key={d.date} className={styles.scope}>{d.date.slice(8)} · {d.sources.reduce((n:number,s:any)=>n+s.remaining,0)} unassigned</span>)}</div>
   {!mapped&&<label>Did {first.name} also work?<select value={ownerWorked} disabled={saving} onChange={e=>setOwnerWorked(e.target.value)}><option value="">Check all selected dates</option><option value="yes">Yes — preserve their attendance decision</option><option value="no">No — mark absent after all work is reassigned</option></select></label>}
   {mapped?<button type="button" className="button secondary compact" onClick={()=>setOpen(false)}>Keep mapped associate</button>:<>
   <label>Common verification note<textarea value={reason} disabled={saving} maxLength={1800} onChange={e=>setReason(e.target.value)}/></label>
   <label style={{display:'flex',gap:8,alignItems:'center'}}><input type="checkbox" checked={confirmed} disabled={saving} onChange={e=>setConfirmed(e.target.checked)}/>I verified the selected worker for all these dates.</label>
   <button type="button" className="button" onClick={save} disabled={disabled||saving||!selected||!confirmed||reason.trim().length<3||(!mapped&&(!ownerWorked||days.some(d=>!d.sources.some((s:any)=>s.remaining>0))))}>{saving?'Saving & recalculating…':`Confirm ${days.length} dates & update payouts`}</button>
    </>}
  </>}
 </>}</section>;
}
