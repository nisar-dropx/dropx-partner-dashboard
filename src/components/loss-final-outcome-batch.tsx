'use client';
import {useMemo,useState} from 'react';
import {LossFinalResponseFile,type FinalResponseFile} from './loss-final-response-file';
import {outcomeStateError,parseFinalOutcomeRows,finalOutcomeError,type FinalOutcome} from '@/lib/ops-pulse/loss-final-outcome';
import type {RedisputeWindow} from './loss-redispute-desk';
import type {NlCase} from '@/lib/ops-pulse/nl-loss-policy';
import styles from './nl-loss.module.css';
import {redisputeStatus} from '@/lib/ops-pulse/loss-redispute-queue';
import {submitOutcomeBatches} from '@/lib/ops-pulse/loss-outcome-batches';
type Item=FinalOutcome & {month:string;case_key:string;version:number;station:string;error?:string;inputError?:string};
export function LossFinalOutcomeBatch({selected,windows,rows,onSaved,canExport}:{canExport:boolean;selected:RedisputeWindow[];windows:RedisputeWindow[];rows:NlCase[];onSaved:(windows:RedisputeWindow[])=>void}) {
 const today=new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Kolkata'});
 const [responseFile,setResponseFile]=useState<FinalResponseFile|null>(null),[uploading,setUploading]=useState(false),[sharedNote,setSharedNote]=useState('');
 const [open,setOpen]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[preview,setPreview]=useState<Item[]>([]);
 const [details,setDetails]=useState<Omit<FinalOutcome,'tt_reference'>>({action:'lost',note:'',outcome_on:today,recovery_month:''});
 const key=(w:{month:string;case_key:string})=>`${w.month}|${w.case_key}`;
 const rowByKey=useMemo(()=>new Map(rows.map(r=>[key(r),r])),[rows]);
 const windowByKey=useMemo(()=>new Map(windows.map(w=>[key(w),w])),[windows]);
 const byTid=useMemo(()=>{const map=new Map<string,RedisputeWindow[]>();for(const w of windows){for(const tid of new Set([w.case_key,rowByKey.get(key(w))?.details.tid].filter(Boolean))){const id=`${w.month}|${tid}`;map.set(id,[...(map.get(id)||[]),w]);}}return map;},[windows,rowByKey]);
 function item(w:RedisputeWindow,d:FinalOutcome):Item {return {...d,month:w.month,case_key:w.case_key,version:w.version,station:rowByKey.get(key(w))?.station_code||'',error:outcomeStateError(w)||(d.tt_reference&&w.tt_reference!==d.tt_reference?'Ticket does not match.':finalOutcomeError(d))};}
 const reviewed=preview.map(p=>{const w=windowByKey.get(key(p));const details={...p,note:sharedNote.trim()||p.note,response_attachment_id:responseFile?.id};return w?{...item(w,details),error:p.inputError||(p.version!==w.version?'Shipment changed. Preview the latest data again.':item(w,details).error)}:{...p,error:p.inputError||p.error||'Shipment is outside the current filtered results. Refresh the preview.'};});
 async function template(){if(!canExport)return;setBusy(true);setMessage('');try{const {buildOutcomeWorkbook}=await import('@/lib/ops-pulse/loss-outcome-workbook');const source=selected.length?selected:windows;const bytes=await buildOutcomeWorkbook(source.map(w=>({station:rowByKey.get(key(w))?.station_code||'',month:w.month,tid:String(rowByKey.get(key(w))?.details.tid||w.case_key),status:redisputeStatus(w),reason:[rowByKey.get(key(w))?.details.category,rowByKey.get(key(w))?.details.sub_category].filter(Boolean).join(' · '),amount:rowByKey.get(key(w))?.amount})));const url=URL.createObjectURL(new Blob([bytes as BlobPart],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));const link=document.createElement('a');link.href=url;link.download='redispute-final-outcomes.xlsx';document.body.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);setMessage(`${source.length} shipments included. Use the outcome dropdown; instructions are in README.`);}catch{setMessage('Unable to prepare the template. Please retry.');}finally{setBusy(false);}}
 const [pasteOpen,setPasteOpen]=useState(false),[pasted,setPasted]=useState('');
 function previewInput(input:unknown[][]){
  const parsed=parseFinalOutcomeRows(input);setMessage(`${parsed.length} outcomes entered; ${input.slice(1).filter(r=>r.some(v=>String(v).trim())).length-parsed.length} rows left unchanged. Review below before saving.`);setPreview(parsed.map(p=>{const matches=(byTid.get(`${p.month}|${p.tid}`)||[]);const w=matches.length===1?matches[0]:undefined;return w?{...item(w,p),inputError:p.inputError||(p.station&&p.station!==rowByKey.get(key(w))?.station_code?'Station does not match this shipment.':''),error:p.error||item(w,p).error}:{...p,case_key:p.tid,station:'',version:0,inputError:p.inputError||'Shipment not found uniquely in your accessible redisputes.'};}));
 }
 async function upload(file?:File,text?:string){
  if(!file&&!text)return;
  setMessage('');setPreview([]);setSharedNote('');setResponseFile(null);setBusy(true);setOpen(false);
  try{
   if((file?.size??new Blob([text||'']).size)>2*1024*1024)throw Error('Use a file up to 2 MB.');
   const XLSX=await import('xlsx');
   // Preserve identifiers and ISO dates in CSV/clipboard input.
   const book=file?XLSX.read(await file.arrayBuffer(),{type:'array',raw:true}):XLSX.read(text!,{type:'string',raw:true});
   const sheet=book.Sheets[book.SheetNames[0]!];
   if(!sheet)throw Error('The file has no sheet.');
   previewInput(XLSX.utils.sheet_to_json<unknown[]>(sheet,{header:1,raw:false,defval:''}));
   setPasteOpen(false);setPasted('');
  }catch(e){setMessage(e instanceof Error?e.message:'Upload failed.');}finally{setBusy(false);}
 }
 async function save(){if(busy||uploading||!reviewed.length||reviewed.some(r=>r.error))return;setBusy(true);setMessage('');try{const body=await submitOutcomeBatches<Item,RedisputeWindow>(reviewed,async batch=>{const res=await fetch('/api/ops-pulse/losses/case-response',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'bulk_outcome',rows:batch,response_attachment_id:responseFile?.id,shared_response_note:sharedNote.trim()})});const data=await res.json();if(!res.ok)throw Error(data.error||'Unable to save.');return data;},onSaved);const saved=body.results.filter(r=>r.ok);setPreview(prev=>prev.filter(p=>!saved.some(w=>key(w)===key(p))).map(p=>({...p,inputError:body.results.find(r=>key(r)===key(p))?.error||'Could not save. Refresh before retrying.'})));if(saved.length===reviewed.length){setOpen(false);setResponseFile(null);setSharedNote('');}setMessage(`${saved.length} of ${body.results.length} final outcomes saved. ${body.messages.join(' ')}`);}catch(e){setMessage(e instanceof Error?e.message:'Unable to save.');}finally{setBusy(false);}}
 return <div className={styles.detail}>
  <div className={styles.toolbar}><button type="button" className={styles.button} disabled={busy||uploading} onClick={()=>{setOpen(!open);setPasteOpen(false);setPreview([]);setSharedNote('');setResponseFile(null);setMessage('');}}>Final outcome · bulk update</button>{canExport?<button type="button" className={styles.button} disabled={busy||uploading||!windows.length} onClick={()=>void template()}>Download outcomes · {selected.length?`${selected.length} selected`:`all ${windows.length} results`}</button>:null}<label className={styles.button}>Upload final outcomes<input aria-label="Upload final outcomes" type="file" accept=".xlsx,.csv" disabled={busy||uploading} onChange={e=>{void upload(e.target.files?.[0]);e.target.value='';}}/></label>
   <button type="button" className={styles.button} disabled={busy||uploading} aria-expanded={pasteOpen} onClick={()=>{setPasteOpen(!pasteOpen);setOpen(false);setPreview([]);setMessage('');}}>Paste outcomes</button>
  </div>
  {pasteOpen?<div>
   <label>Paste template rows with headers
    <textarea rows={4} style={{width:'100%'}} disabled={busy} placeholder="Copy from Excel or Google Sheets, including the column headers" value={pasted} onChange={e=>setPasted(e.target.value)}/>
   </label>
   <button type="button" className={styles.button} disabled={busy||!pasted.trim()} onClick={()=>void upload(undefined,pasted)}>Preview pasted rows</button>
  </div>:null}
  {open?<fieldset disabled={busy||uploading} style={{border:0,padding:0}}><p>Use the recorded Amazon decision. An unchanged Recoverable status is not a final redispute response.</p><div className={styles.toolbar}>
   <label>Final outcome<select value={details.action} onChange={e=>setDetails(d=>({...d,action:e.target.value as 'lost'|'won'}))}><option value="lost">Recoverable · redispute rejected</option><option value="won">Non-recoverable · redispute accepted</option></select></label>
   <label>Amazon response date<input type="date" max={today} value={details.outcome_on} onChange={e=>setDetails(d=>({...d,outcome_on:e.target.value}))}/></label>
   {details.action==='lost'?<span>Recovery: latest open NL recovery month</span>:null}

   <button type="button" className={styles.button} disabled={!selected.length} onClick={()=>setPreview(selected.map(w=>item(w,{...details,note:sharedNote,tt_reference:w.tt_reference||'',response_attachment_id:responseFile?.id})))}>Preview {selected.length} selected TIDs</button>
  </div></fieldset>:null}
  {open||preview.length?<div><label>{open?'Shared Amazon response / SLP remark (required)':'Shared remark (optional · replaces all uploaded remarks)'}<textarea required={open} value={sharedNote} maxLength={4000} disabled={busy||uploading} onChange={e=>setSharedNote(e.target.value)} placeholder="Enter the Amazon response or your remark once for all selected TIDs (at least 10 characters)."/></label><LossFinalResponseFile anchor={preview.find(p=>!p.inputError)||selected.find(w=>!outcomeStateError(w))||responseFile||undefined} value={responseFile} onChange={setResponseFile} disabled={busy} onBusy={setUploading}/></div>:null}
  {reviewed.length?<><p><strong>{reviewed.filter(p=>p.action==='lost').length} recoverable · {reviewed.filter(p=>p.action==='won').length} non-recoverable · {reviewed.filter(p=>p.error).length} need correction</strong></p><div className={styles.tableWrap}><table><thead><tr>{['Station / TID','Loss month','Final outcome','Response date','NL recovery month','Reason / validation'].map(h=><th key={h}>{h}</th>)}</tr></thead><tbody>{reviewed.map((p,i)=><tr key={i}><td>{p.station} · {p.case_key}</td><td>{p.month}</td><td>{p.action==='lost'?'Recoverable':'Non-recoverable'}</td><td>{p.outcome_on}</td><td>{p.action==='lost'?p.recovery_month||'Latest open NL recovery month':'Stopped'}</td><td>{p.error?<strong role="alert">{p.error}</strong>:p.note}</td></tr>)}</tbody></table></div><p>Earlier deductions remain unchanged. Only the outstanding balance can be scheduled; unassigned cases remain Allocation required.</p><button type="button" className={styles.primary} disabled={busy||uploading||reviewed.some(p=>p.error)} onClick={()=>void save()}>{busy?'Saving…':`Confirm final outcomes for ${preview.length} TIDs`}</button><button type="button" className={styles.button} disabled={busy||uploading} onClick={()=>setPreview([])}>Clear preview</button></>:null}
  {message?<p role="status">{message}</p>:null}
 </div>;
}
