'use client';
import {useMemo,useState} from 'react';
import {LossFinalResponseFile,type FinalResponseFile} from './loss-final-response-file';
import {isLaterApproval,outcomeStateError,parseFinalOutcomeRows,finalOutcomeError,type FinalOutcome} from '@/lib/ops-pulse/loss-final-outcome';
import type {RedisputeWindow} from './loss-redispute-desk';
import type {NlCase} from '@/lib/ops-pulse/nl-loss-policy';
import styles from './nl-loss.module.css';
import {redisputeStatus} from '@/lib/ops-pulse/loss-redispute-queue';
import {submitOutcomeBatches} from '@/lib/ops-pulse/loss-outcome-batches';
type Item=FinalOutcome & {
 sourceRow:number; tid:string; month:string; station:string; hasStation:boolean; rawOutcome:string;
 case_key:string; version:number; serverError?:string; uncertain?:boolean; later_approval?:boolean;
};
type Checked=Item & {error:string; amount?:number|null; rejectionDate?:string};
const key=(w:{month:string;case_key:string})=>`${w.month}|${w.case_key}`;
const money=new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR'});
const focusEditor=(node:HTMLFieldSetElement|null)=>{if(node)node.scrollIntoView({block:'nearest'});};
const outcomeLabel=(action:string)=>action==='won'?'Non-recoverable':action==='lost'?'Recoverable':'';
export function LossFinalOutcomeBatch({selected,windows,rows,onSaved,canExport}:{canExport:boolean;selected:RedisputeWindow[];windows:RedisputeWindow[];rows:NlCase[];onSaved:(windows:RedisputeWindow[])=>void}) {
 const today=new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Kolkata'});
 const [responseFile,setResponseFile]=useState<FinalResponseFile|null>(null),[uploading,setUploading]=useState(false),[sharedNote,setSharedNote]=useState('');
 const [open,setOpen]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[preview,setPreview]=useState<Item[]>([]);
 const [details,setDetails]=useState<Omit<FinalOutcome,'tt_reference'>>({action:'lost',note:'',outcome_on:today,recovery_month:''});
 const rowByKey=useMemo(()=>new Map(rows.map(r=>[key(r),r])),[rows]);
 const windowByKey=useMemo(()=>new Map(windows.map(w=>[key(w),w])),[windows]);
 const byTid=useMemo(()=>{const map=new Map<string,RedisputeWindow[]>();for(const w of windows){for(const tid of new Set([w.case_key,rowByKey.get(key(w))?.details.tid].filter(Boolean).map(String))){const id=`${w.month}|${tid}`;map.set(id,[...(map.get(id)||[]),w]);}}return map;},[windows,rowByKey]);
 const [source,setSource]=useState(''),[skipped,setSkipped]=useState(0);
 const [edit,setEdit]=useState<Item|null>(null),[errorsOnly,setErrorsOnly]=useState(false);
 const [saving,setSaving]=useState(false),[progress,setProgress]=useState('');
 const locked=busy||uploading;
 function clearPreview(){
  setMessage('');setPreview([]);setSharedNote('');setResponseFile(null);
  setEdit(null);setErrorsOnly(false);setSkipped(0);setSource('');
 }
 // Bind a version once per target. A refresh or a remark edit must never accept a changed shipment.
 function bind(p:Item):Item{
  const matches=byTid.get(`${p.month}|${p.tid}`);
  const w=matches?.length===1?matches[0]:undefined;
  return {...p,case_key:w?.case_key||'',version:w?.version??-1};
 }
 function manual(w:RedisputeWindow,i:number):Item{
  const row=rowByKey.get(key(w));
  return {...details,note:'',sourceRow:i+1,rawOutcome:'',hasStation:false,
   tid:String(row?.details.tid||w.case_key),month:w.month,case_key:w.case_key,version:w.version,
   station:row?.station_code||'',tt_reference:w.tt_reference||''};
 }
 // Rebind only previously unresolved IDs after the user changes the list filters.
 const resolved=preview.map(p=>p.case_key?p:bind(p));
 const counts=new Map<string,number>();
 for(const p of resolved)if(p.case_key)counts.set(key(p),(counts.get(key(p))||0)+1);
 function check(p:Item,editing=false):Checked{
  const w=windowByKey.get(key(p)),row=rowByKey.get(key(p));
  const expected=row?.station_code||'';
  const d={...p,station:p.hasStation?p.station:expected,note:sharedNote.trim()||p.note,response_attachment_id:responseFile?.id};
  const sameRow=!editing||resolved.some(v=>v.sourceRow===p.sourceRow&&key(v)===key(p));
  const duplicate=(counts.get(key(p))||0)>(sameRow?1:0);
  const rejectionDate=w && isLaterApproval(w,row?.report,d,today)?w.outcome_on:undefined;
  const stateError=w && (rejectionDate?'':outcomeStateError(w));
  const error=p.serverError||
   (!/^\d{4}-(0[1-9]|1[0-2])$/.test(p.month)?'Enter the original loss month as YYYY-MM.':
   !p.tid?'Enter the shipment ID, including any leading zeros.':
   !w||!row?'No unique match. Check the TID and select its original loss month and station in the filters above.':
   p.version!==w.version?'Shipment changed. Reload and validate the latest results.':
   duplicate?'Duplicate TID for this month. Correct the ID or skip the extra row.':
   p.hasStation&&(!p.station||p.station.toUpperCase()!==expected.toUpperCase())?`Station mismatch. Check this TID against ${expected} before correcting it.`:
   !open&&byTid.get(`${p.month}|${p.tid}`)?.length!==1?'Multiple matches. Check the shipment ID.':
   stateError||(p.tt_reference&&w.tt_reference!==p.tt_reference?'Ticket does not match this shipment. Check the ticket ID.':finalOutcomeError(d,today)));
  const confirmed=!!rejectionDate && p.later_approval===true;
  return {...d,error:error||(rejectionDate&&!confirmed?'Verify the later approval below.':''),
    later_approval:confirmed||undefined,rejectionDate:error?undefined:rejectionDate,amount:row?.amount};
 }
 const reviewed=resolved.map(p=>check(p)),ready=reviewed.filter(p=>!p.error);
 const errors=reviewed.length-ready.length;
 const onlyErrors=errorsOnly&&errors>0;
 const recoverable=ready.filter(p=>p.action==='lost').length;
 const cents=ready.reduce((sum,p)=>sum+Math.round(Number(p.amount||0)*100),0);
 const manualChanged=open&&preview.length>0&&(selected.length!==preview.length||selected.some(w=>!counts.has(key(w))));
 async function template(){if(!canExport)return;setBusy(true);setMessage('');try{const {buildOutcomeWorkbook}=await import('@/lib/ops-pulse/loss-outcome-workbook');const source=selected.length?selected:windows;const bytes=await buildOutcomeWorkbook(source.map(w=>({station:rowByKey.get(key(w))?.station_code||'',month:w.month,tid:String(rowByKey.get(key(w))?.details.tid||w.case_key),status:redisputeStatus(w),reason:[rowByKey.get(key(w))?.details.category,rowByKey.get(key(w))?.details.sub_category].filter(Boolean).join(' · '),amount:rowByKey.get(key(w))?.amount})));const url=URL.createObjectURL(new Blob([bytes as BlobPart],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));const link=document.createElement('a');link.href=url;link.download='redispute-final-outcomes.xlsx';document.body.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);setMessage(`${source.length} shipments included. Use the outcome dropdown; instructions are in README.`);}catch{setMessage('Unable to prepare the template. Please retry.');}finally{setBusy(false);}}
 const [pasteOpen,setPasteOpen]=useState(false),[pasted,setPasted]=useState('');
 function previewInput(input:unknown[][]){
  const parsed=parseFinalOutcomeRows(input);
  setSkipped(input.slice(1).filter(r=>r.some(v=>String(v).trim())).length-parsed.length);
  setPreview(parsed.map(p=>bind({...p,case_key:'',version:-1})));
 }
 async function upload(file?:File,text?:string){
  if(!file&&!text)return;
  clearPreview();setSource(file?.name||'Pasted outcomes');setBusy(true);setOpen(false);
  try{
   if((file?.size??new Blob([text||'']).size)>2*1024*1024)throw Error('Use a file up to 2 MB.');
   const XLSX=await import('xlsx');
   // Preserve identifiers and ISO dates in CSV/clipboard input.
   const book=file?XLSX.read(await file.arrayBuffer(),{type:'array',raw:true}):XLSX.read(text!,{type:'string',raw:true});
   const sheet=book.Sheets['Final outcomes']||book.Sheets[book.SheetNames[0]!];
   if(!sheet||!sheet['!ref'])throw Error('No data found. Choose the worksheet with the template headers and shipment rows.');
   const range=XLSX.utils.decode_range(sheet['!ref']);
   if(range.e.r>10000||range.e.c>99)throw Error('Use up to 10,000 shipments and the template columns. Remove surplus rows or formatting and try again.');
   previewInput(XLSX.utils.sheet_to_json<unknown[]>(sheet,{header:1,raw:false,defval:'',blankrows:true,range:0}));
   setPasteOpen(false);setPasted('');
  }catch(e){setMessage(e instanceof Error?e.message:'Upload failed.');}finally{setBusy(false);}
 }
 function updateDraft(){
  if(!edit)return;
  setPreview(resolved.map(p=>p.sourceRow===edit.sourceRow?edit:p));setEdit(null);
  setMessage(`Row ${edit.sourceRow} rechecked. ${check(edit,true).error||'Ready to submit.'}`);
 }
 function change(patch:Partial<Item>){
  if(!edit)return;
  const next={...edit,...patch,serverError:undefined};
  const original=resolved.find(p=>p.sourceRow===edit.sourceRow)!;
  next.later_approval=undefined;
  setEdit(next.month===original.month&&next.tid===original.tid?{...next,version:original.version,case_key:original.case_key}:bind(next));
 }
 function skip(row:number){
  setPreview(prev=>prev.filter(v=>v.sourceRow!==row));setSkipped(n=>n+1);
  setMessage(`Row ${row} skipped. No outcome submitted for this row.`);setEdit(null);
 }
 async function save(){
  if(locked||edit||manualChanged||!ready.length||(open&&errors))return;
  setBusy(true);setSaving(true);setMessage('');setProgress('');
  let submitted=0;
  try{
   const body=await submitOutcomeBatches<Checked,RedisputeWindow>(ready,async batch=>{
    const first=submitted+1;submitted+=batch.length;
    setProgress(`Submitting rows ${first}–${submitted} of ${ready.length}. Keep this page open while OpsPulse saves the outcomes.`);
    const payload=batch.map(({month,case_key,station,version,action,outcome_on,note,tt_reference,recovery_month,later_approval})=>
     ({month,case_key,station,version,action,outcome_on,note,tt_reference,recovery_month,later_approval}));
    const res=await fetch('/api/ops-pulse/losses/case-response',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'bulk_outcome',rows:payload,response_attachment_id:responseFile?.id,shared_response_note:sharedNote.trim()})});
    const data=await res.json();if(!res.ok)throw Error(data.error||'Unable to save.');return data;
   },onSaved);
   const results=new Map(body.results.map(r=>[key(r),r]));
   const saved=body.results.filter(r=>r.ok).length;
   const remaining=resolved.flatMap(p=>{
    const result=results.get(key(p));
    if(!result)return [p];
    if(result.ok)return [];
    const serverError=result.error||'Save could not be verified. Refresh before retrying.';
    return [{...p,serverError,uncertain:/refresh before retrying|may have saved/i.test(serverError)}];
   });
   if(remaining.length){setPreview(remaining);setErrorsOnly(true);}
   else{clearPreview();setOpen(false);}
   setMessage(`${saved} of ${body.results.length} final outcomes saved. ${remaining.length?`${remaining.length} left in the preview. `:''}${body.messages.join(' ')}`);
  }catch(e){setMessage(e instanceof Error?e.message:'Unable to save.');}
  finally{setBusy(false);setSaving(false);}
 }
 const draft=edit?check(edit,true):null;
 return <div className={styles.detail}>
  <div className={styles.toolbar}><button type="button" className={styles.button} disabled={busy||uploading} onClick={()=>{clearPreview();setOpen(!open);setPasteOpen(false);}}>Final outcome · bulk update</button>{canExport?<button type="button" className={styles.button} disabled={busy||uploading||!windows.length} onClick={()=>void template()}>Download outcomes · {selected.length?`${selected.length} selected`:`all ${windows.length} results`}</button>:null}<label className={styles.uploadControl}>Upload final outcomes<input aria-label="Upload final outcomes" type="file" accept=".xlsx,.csv" disabled={busy||uploading} onChange={e=>{void upload(e.target.files?.[0]);e.target.value='';}}/></label>
   <button type="button" className={styles.button} disabled={busy||uploading} aria-expanded={pasteOpen} onClick={()=>{clearPreview();setPasteOpen(!pasteOpen);setOpen(false);}}>Paste outcomes</button>
  </div>
  {pasteOpen?<div>
   <label>Paste template rows with headers
    <textarea rows={4} style={{width:'100%'}} disabled={busy} placeholder="Copy from Excel or Google Sheets, including the column headers" value={pasted} onChange={e=>setPasted(e.target.value)}/>
   </label>
   <button type="button" className={styles.button} disabled={busy||!pasted.trim()} onClick={()=>void upload(undefined,pasted)}>Preview pasted rows</button>
  </div>:null}
  {open?<fieldset disabled={busy||uploading} style={{border:0,padding:0}}><p>Use the recorded Amazon decision. An unchanged Recoverable status is not a final redispute response.</p><div className={styles.toolbar}>
   <label>Final outcome<select value={details.action} onChange={e=>{setPreview([]);setDetails(d=>({...d,action:e.target.value as 'lost'|'won'}));}}><option value="lost">Recoverable · redispute rejected</option><option value="won">Non-recoverable · redispute accepted</option></select></label>
   <label>Amazon response date<input type="date" max={today} value={details.outcome_on} onChange={e=>{setPreview([]);setDetails(d=>({...d,outcome_on:e.target.value}));}}/></label>
   {details.action==='lost'?<span>Recovery: latest open NL recovery month</span>:null}

   <button type="button" className={styles.button} disabled={!selected.length} onClick={()=>{setPreview(selected.map(manual));setMessage('');}}>Preview {selected.length} selected TIDs</button>
  </div></fieldset>:null}
  {source?<div className={styles.uploadSummary}>
   <span><strong>{source}</strong> · {busy&&!saving?'Validating…':`${preview.length} in preview · ${skipped} skipped`}</span>
   <small>Blank and pending outcomes are skipped. Fix a row here to recheck it before submitting.</small>
  </div>:null}
  {message||saving?<div className={styles.validationStatus} role="status">{saving?progress:message}</div>:null}
  {reviewed.length?<div className={styles.uploadSummary}>
   <div className={styles.toolbar}>
    <strong className={styles.done}>{ready.length} ready · {money.format(cents/100)}</strong>
    <span>{recoverable} recoverable · {ready.length-recoverable} non-recoverable</span>
    <strong className={errors?styles.rowIssue:styles.done}>{errors} need correction</strong>
    {errors?<button type="button" className={styles.button} aria-pressed={onlyErrors} disabled={locked||!!edit} onClick={()=>setErrorsOnly(!onlyErrors)}>{onlyErrors?'Show all rows':'Show errors'}</button>:null}
    <button type="button" className={styles.button} disabled={locked||!!edit} onClick={()=>{setPreview(resolved);setErrorsOnly(!!errors);setMessage(`Validation complete. ${ready.length} ready, ${errors} need correction. ${errors?'Check the highlighted rows.':'Review the totals and confirm to save.'}`);}}>Validate again</button>
    <button type="button" className={styles.button} disabled={locked} onClick={clearPreview}>Clear preview</button>
    <button type="button" className={styles.primary} disabled={locked||!!edit||!ready.length||manualChanged||(open&&!!errors)} onClick={()=>void save()}>{saving?'Saving…':errors&&!open?`Submit ${ready.length} ready only`:`Confirm final outcomes for ${preview.length} TIDs`}</button>
   </div>
   {manualChanged?<strong role="alert">Selection changed. Preview the selected TIDs again.</strong>:null}
   {errors&&!open?<span className={styles.rowIssue}>{ready.length?'Only ready rows will be submitted. Flagged rows will stay here for correction.':'No rows ready. Resolve the errors below before submitting.'}</span>:null}
   <small>Value is the original shipment amount. For a later Amazon approval, upload or paste a Non-recoverable row and confirm the replacement below. Earlier deductions stay unchanged. Only the outstanding balance can be scheduled.</small>
  </div>:null}
  {open||preview.length?<details open={open||!!sharedNote||!!responseFile||reviewed.some(p=>p.error.startsWith('Enter the final Amazon response'))}>
   <summary>{open?'Shared response and optional attachment':'Shared remark or attachment (optional)'}</summary>
   <label>{open?'Shared Amazon response / SLP remark (required)':'Shared remark (optional · replaces all uploaded remarks)'}<textarea required={open} value={sharedNote} maxLength={4000} disabled={locked||!!edit} onChange={e=>setSharedNote(e.target.value)} placeholder="Enter the Amazon response or your remark once for all selected TIDs (at least 10 characters)."/></label>
   <LossFinalResponseFile anchor={reviewed.find(p=>p.case_key&&!outcomeStateError(windowByKey.get(key(p))||{enabled:false}))||selected.find(w=>!outcomeStateError(w))||responseFile||undefined} value={responseFile} onChange={setResponseFile} disabled={busy||!!edit} onBusy={setUploading}/>
  </details>:null}
  {edit&&draft?<fieldset className={styles.rowEditor} disabled={locked} ref={focusEditor}>
   <legend>Correct row {edit.sourceRow} · {edit.tid||'Missing TID'}</legend>
   <label>Station<input value={edit.hasStation?edit.station:draft.station} readOnly={!edit.hasStation} onChange={e=>change({station:e.target.value.toUpperCase().trim()})}/></label>
   <label>Loss month<input placeholder="YYYY-MM" value={edit.month} onChange={e=>change({month:e.target.value.trim()})}/></label>
   <label>Shipment ID<input value={edit.tid} onChange={e=>change({tid:e.target.value.trim()})}/></label>
   <label>Final outcome<select value={edit.action} onChange={e=>change({action:e.target.value as FinalOutcome['action'],recovery_month:''})}>
    <option disabled value="">Choose an outcome</option><option value="lost">Recoverable</option><option value="won">Non-recoverable</option>
   </select></label>
   <label>Amazon response date<input type="date" max={today} value={edit.outcome_on} onChange={e=>change({outcome_on:e.target.value})}/></label>
   {edit.tt_reference||preview.find(p=>p.sourceRow===edit.sourceRow)?.tt_reference?<label>Ticket ID<input value={edit.tt_reference} onChange={e=>change({tt_reference:e.target.value.trim()})}/></label>:null}
   {edit.action==='lost'&&edit.recovery_month?<label>Recovery month<input placeholder="YYYY-MM" value={edit.recovery_month} onChange={e=>change({recovery_month:e.target.value.trim()})}/></label>:null}
   <label style={{gridColumn:'1 / -1'}}>{sharedNote.trim()?'Shared remark applies. Clear the shared remark to use this row’s reason.':'Final response / reason'}<textarea rows={2} maxLength={4000} readOnly={!!sharedNote.trim()} value={sharedNote.trim()||edit.note} onChange={e=>change({note:e.target.value})}/></label>
   <div className={styles.toolbar} style={{gridColumn:'1 / -1'}}>
    <strong role="status" className={draft.error?styles.rowIssue:styles.done}>{draft.error||`Ready · ${draft.station} · ${draft.tid} · ${money.format(draft.amount??0)}`}</strong>
    <button type="button" className={styles.primary} onClick={updateDraft}>Apply &amp; recheck</button>
    <button type="button" className={styles.button} onClick={()=>setEdit(null)}>Cancel</button>
    <button type="button" className={styles.button} onClick={()=>skip(edit.sourceRow)}>Skip this row</button>
   </div>
  </fieldset>:null}
  {reviewed.length?<div className={styles.outcomeTable}><table>
   <thead><tr>{['Row','Station / TID','Loss month','Final outcome','Response date','Validation / reason','Action'].map(h=><th key={h}>{h}</th>)}</tr></thead>
   <tbody>{reviewed.map((p,i)=>onlyErrors&&!p.error?null:<tr key={p.sourceRow} data-error={!!p.error}>
    <td>{p.sourceRow}</td><td>{p.station||'—'} · {p.tid||'Missing ID'}{p.amount!=null?<small>{money.format(p.amount)}</small>:null}</td>
    <td>{p.month||'—'}</td><td>{outcomeLabel(p.action)||p.rawOutcome||'Choose outcome'}
     {p.action?<small>{p.action==='lost'?p.recovery_month||'Latest open NL month':'Recovery stopped'}</small>:null}
    </td><td>{p.outcome_on||'Missing date'}</td>
    <td>{p.error?<strong role="alert" className={styles.rowIssue}>{p.error}</strong>:null}
     {!p.error||p.rejectionDate?<div>{p.note}</div>:null}
     {p.rejectionDate?<label><input type="checkbox" disabled={locked||!!edit} checked={!!p.later_approval}
      onChange={e=>{
       const confirmed=e.currentTarget.checked;
       setPreview(resolved.map(v=>v.sourceRow===p.sourceRow?{...v,later_approval:confirmed}:v));
      }}/> Replace rejection dated {p.rejectionDate} with approval dated {p.outcome_on}. Stop recovery for {p.tid}.</label>:null}
    </td>
    <td>{open||p.uncertain?null:<button type="button" className={styles.button} disabled={locked||!!edit} aria-label={`${p.error?'Fix':'Edit'} row ${p.sourceRow}`} onClick={()=>{setEdit(resolved[i]);setMessage('');}}>{p.error?'Fix row':'Edit'}</button>}</td>
   </tr>)}</tbody>
  </table></div>:null}
 </div>;
}
