'use client';
import {useState} from 'react';
import {EvidencePreview} from './evidence-preview';
import styles from './nl-loss.module.css';
export type FinalResponseFile={id:string;file_name:string;content_type:string;month:string;case_key:string};
export const finalResponseFileUrl=(month:string,caseKey:string,id:string)=>`/api/ops-pulse/losses/case-response/attachment?${new URLSearchParams({month,case:caseKey,id})}`;
export function LossFinalResponseFile({anchor,value,onChange,disabled=false,onBusy}:{anchor?:{month:string;case_key:string};value:FinalResponseFile|null;onChange:(file:FinalResponseFile|null)=>void;disabled?:boolean;onBusy?:(busy:boolean)=>void}){
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 async function upload(file?:File){if(!file||!anchor)return;setBusy(true);onBusy?.(true);setError('');try{const f=new FormData();f.set('month',anchor.month);f.set('case',anchor.case_key);f.set('file',file);const r=await fetch('/api/ops-pulse/losses/case-response/attachment',{method:'POST',body:f});const j=await r.json();if(!r.ok)throw Error(j.error||'Upload failed.');onChange({...j.attachment,...anchor});}catch(e){setError(e instanceof Error?e.message:'Upload failed.');}finally{setBusy(false);onBusy?.(false);}}
 return <div><label>Amazon response screenshot or PDF<input type="file" accept="image/png,image/jpeg,image/webp,application/pdf" disabled={disabled||busy||!anchor} onChange={e=>{void upload(e.target.files?.[0]);e.target.value='';}}/></label><small>One file for all selected TIDs · up to 4 MB. Visible in each shipment’s history after saving.</small>{busy?<p role="status">Uploading response…</p>:null}{error?<p role="alert">{error}</p>:null}{value?<><EvidencePreview href={finalResponseFileUrl(value.month,value.case_key,value.id)} fileName={value.file_name} contentType={value.content_type} label="Amazon response" className={styles.button}/><button type="button" className={styles.button} disabled={busy||disabled} onClick={()=>onChange(null)}>Remove attachment</button></>:null}</div>;
}
