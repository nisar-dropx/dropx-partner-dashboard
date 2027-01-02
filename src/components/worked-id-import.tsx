"use client";
import {useEffect,useRef,useState} from 'react';
import {workedIdRequest} from '@/lib/worked-id-request';
import {workedImportOptions,workedImportEntries,refreshWorkedImportEdits} from '@/lib/worked-id-import';
import styles from './worked-id-review.module.css';
export function WorkedIdImport({rows,selected,month,scope,disabled,canEdit,onBusy,onSaved,onEditing}:{scope:string;rows:any[];selected:string[];month:string;disabled:boolean;canEdit:boolean;onBusy:(v:boolean)=>void;onSaved:(message:string)=>void;onEditing:(value:boolean)=>void}){
 const [edits,setEdits]=useState<any[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState(''),[validated,setValidated]=useState(''),[common,setCommon]=useState(''),[note,setNote]=useState('');const upload=useRef<HTMLInputElement>(null);
 useEffect(()=>{onEditing(edits.length>0);return ()=>onEditing(false);},[edits.length,onEditing]);
 const punch=scope==='exceptions',options=workedImportOptions(scope);
 const chosen=rows.filter(r=>selected.includes(r.key));
 async function run(action:()=>Promise<void>){setBusy(true);onBusy(true);setError('');try{await action();}catch(e){setValidated('');setError(e instanceof Error?e.message:'Could not complete the request.');}finally{setBusy(false);onBusy(false);}}
 async function template(list:any[]){return (await workedIdRequest('/api/provider-mapping/worked-id-review/bulk',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({month,scope,rows:list.map(r=>({workerId:r.workerId,stationId:r.stationId,date:r.date}))})})).rows;}
 function change(i:number,patch:any){setValidated('');setEdits(list=>list.map((e,j)=>j===i?{...e,...patch}:e));}
 async function download(){await run(async()=>{const records=await template(chosen.length?chosen:rows);const {buildWorkedIdImportWorkbook}=await import('@/lib/worked-id-import-workbook');const bytes=await buildWorkedIdImportWorkbook(records,month,scope);const url=URL.createObjectURL(new Blob([new Uint8Array(bytes)],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));const link=document.createElement('a');link.href=url;link.download=`${punch?'punch-no-deliveries':'deliveries-no-punch'}-${month}.xlsx`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);});}
 async function updateSelected(){await run(async()=>{if(!chosen.length||chosen.length>200)throw Error('Select 1–200 dates.');const records=await template(chosen);setEdits(records.map((record:any)=>({record,decision:'',person:punch?'':record.candidates.find((c:any)=>c.workerId===record.workerId)?.label||'',ownerWorked:'',reason:''})));setValidated('');});}
 async function refresh(list:any[]){
  return refreshWorkedImportEdits(list,await template(list.map(e=>e.record)));
 }
 async function fileChanged(file?:File){
  if(!file)return;
  setValidated('');
  await run(async()=>{
   if(file.size>8*1024*1024)throw Error('Use an Excel file smaller than 8 MB.');
   const {readWorkedIdImportWorkbook}=await import('@/lib/worked-id-import-workbook');
   const next=await readWorkedIdImportWorkbook(await file.arrayBuffer(),month,scope);
   if(!next.length||next.length>200)throw Error('Enter decisions for 1–200 dates. Leave other decisions blank.');
   const refreshed=await refresh(next);
   setEdits(refreshed);
   workedImportEntries(refreshed);
  });
  if(upload.current)upload.current.value='';
 }
 async function checkedEntries(){
  const selected=edits.filter(e=>e.decision);
  workedImportEntries(selected);
  return workedImportEntries(await refresh(selected));
 }
 async function validate(){await run(async()=>{
  const entries=await checkedEntries();
  await workedIdRequest('/api/provider-mapping/worked-id-review',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({mode:'import_batch',scope,preview:true,entries})});
  setValidated(JSON.stringify(entries));
 });}
 async function save(){await run(async()=>{
  const entries=await checkedEntries();
  if(JSON.stringify(entries)!==validated)throw Error('The updates changed. Validate them again before confirming.');
  const result=await workedIdRequest('/api/provider-mapping/worked-id-review',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({mode:'import_batch',scope,preview:false,entries})});
  setEdits([]);setValidated('');onSaved(result.message);
 });}
 return <section className={`${styles.bulk} ${styles.importPanel}`} style={{margin:'10px 0'}} aria-label={punch?"Bulk punch review updates":"Bulk no-punch updates"}>
  <div style={{display:'flex',gap:8,alignItems:'center',flexWrap:'wrap'}}><strong>{chosen.length} dates selected</strong><button type="button" className="button secondary compact" disabled={disabled||busy||!rows.length} onClick={download}>Download Excel · {chosen.length||rows.length}</button>{canEdit&&<><button type="button" className="button secondary compact" disabled={disabled||busy} onClick={()=>upload.current?.click()}>Upload updates</button><input ref={upload} type="file" accept=".xlsx" hidden onChange={e=>void fileChanged(e.target.files?.[0])}/><button type="button" className="button compact" disabled={disabled||busy||!chosen.length||chosen.length>200} onClick={updateSelected}>Update selected</button></>}{busy&&<span role="status">Checking current data…</span>}</div>
  {error&&<p role="alert" className={styles.warning}>{error}</p>}
  {!!edits.length&&<><div style={{display:'flex',gap:8,alignItems:'center',flexWrap:'wrap',marginTop:12}}><strong>Review {edits.length} dates</strong><select aria-label="Common decision" disabled={busy} value={common} onChange={e=>setCommon(e.target.value)}><option value="">Common decision</option>{options.map(d=><option key={d}>{d}</option>)}</select><input aria-label="Common verification note" placeholder="Common verification note" disabled={busy} value={note} onChange={e=>setNote(e.target.value)}/><button type="button" className="button secondary compact" disabled={busy||!common} onClick={()=>{setValidated('');setEdits(es=>es.map(e=>({...e,decision:common,reason:note||e.reason})));}}>Apply to these dates</button><button type="button" className="button secondary compact" disabled={busy} onClick={()=>{setEdits([]);setValidated('');}}>Close preview</button></div>
   <div style={{maxHeight:380,overflow:'auto',marginTop:10}}><table><thead><tr><th>Associate / date</th><th>Evidence</th><th>Update</th><th>Verification note</th></tr></thead><tbody>{edits.map((e,i)=><tr key={e.record.workerId+'|'+e.record.stationId+'|'+e.record.date}><td><strong>{e.record.name}</strong><small className={styles.sub}>{e.record.dropxId} · {e.record.stationCode} · {e.record.date}</small><small>{e.record.decision}</small></td><td>{e.record.deliveries} deliveries<small className={styles.sub}>{e.record.cReturn??'—'} C-return · {e.record.mfn??'—'} MFN</small><small className={styles.sub}>{e.record.punches} biometric punches</small><small>{e.record.payMethod}</small></td><td><select aria-label={`Decision ${e.record.dropxId} ${e.record.date}`} value={e.decision} disabled={busy} onChange={v=>change(i,{decision:v.target.value})}><option value="">Skip this date</option>{options.map(d=><option key={d}>{d}</option>)}</select>{['Assign actual worker','Worked using another ID'].includes(e.decision)&&<><select aria-label={`${punch?'Actual provider ID':'Actual worker'} ${e.record.date}`} value={e.person} disabled={busy} onChange={v=>change(i,{person:v.target.value})}><option value="">{punch?"Choose provider ID":"Choose worker"}</option>{e.record.candidates.map((c:any)=><option key={c.id||c.workerId+'|'+c.stationId}>{c.label}</option>)}</select><select aria-label={`Mapped associate also worked ${e.record.date}`} value={e.ownerWorked} disabled={busy} onChange={v=>change(i,{ownerWorked:v.target.value})}><option value="">{punch?"ID owner also worked?":"Mapped associate also worked?"}</option><option>Yes</option><option>No</option></select></>}</td><td><textarea aria-label={`Note ${e.record.dropxId} ${e.record.date}`} value={e.reason} disabled={busy} maxLength={1800} onChange={v=>change(i,{reason:v.target.value})}/></td></tr>)}</tbody></table></div>
   <div style={{display:'flex',gap:10,alignItems:'center',marginTop:10}}><button type="button" className="button secondary" disabled={busy} onClick={validate}>Validate updates</button><button type="button" className="button" disabled={busy||!validated} onClick={save}>Confirm & update payouts</button>{validated&&<span className={styles.punch}>Validated · all selected dates apply together</span>}</div>
  </>}
 </section>;
}
