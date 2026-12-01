'use client';
import {useRef,useState} from 'react';
import {EvidencePreview} from './evidence-preview';
import styles from './nl-loss.module.css';
export type FinalResponseFile={id:string;file_name:string;content_type:string;month:string;case_key:string};
export const finalResponseFileUrl=(month:string,caseKey:string,id:string)=>`/api/ops-pulse/losses/case-response/attachment?${new URLSearchParams({month,case:caseKey,id})}`;
export function LossFinalResponseFile({anchor,value,onChange,disabled=false,onBusy}:{anchor?:{month:string;case_key:string};value:FinalResponseFile|null;onChange:(file:FinalResponseFile|null)=>void;disabled?:boolean;onBusy?:(busy:boolean)=>void}){
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const uploading=useRef(false);
 async function upload(file?:File){
  if(!file||!anchor||disabled||uploading.current)return;
  if(!file.size||file.size>4*1024*1024||!['image/png','image/jpeg','image/webp','application/pdf'].includes(file.type)){setError('Use a JPG, PNG, WEBP or PDF up to 4 MB.');return;}
  uploading.current=true;setBusy(true);onBusy?.(true);setError('');
  try{const f=new FormData();f.set('month',anchor.month);f.set('case',anchor.case_key);f.set('file',file);const r=await fetch('/api/ops-pulse/losses/case-response/attachment',{method:'POST',body:f});const j=await r.json();if(!r.ok)throw Error(j.error||'Upload failed.');onChange({...j.attachment,...anchor});}catch(e){setError(e instanceof Error?e.message:'Upload failed.');}finally{uploading.current=false;setBusy(false);onBusy?.(false);}
 }
 return <div>
  <div role="group" aria-label="Optional Amazon response attachment" aria-disabled={disabled||busy||!anchor} tabIndex={disabled||busy||!anchor?-1:0} style={{border:'1px dashed #b8c6da',borderRadius:8,padding:12}} onPaste={e=>{
   if(disabled||busy||!anchor)return;
   const item=Array.from(e.clipboardData.items).find(item=>item.kind==='file'&&item.type.startsWith('image/'));
   const image=item?.getAsFile();if(!image)return;
   e.preventDefault();void upload(image);
  }}>
   <label>Amazon response screenshot or PDF (optional)<input type="file" accept="image/png,image/jpeg,image/webp,application/pdf" disabled={disabled||busy||!anchor} onChange={e=>{void upload(e.target.files?.[0]);e.target.value='';}}/></label>
   <small>Choose a file, or click here and paste a copied image (Ctrl+V / ⌘V). Up to 4 MB.</small>
  </div>
  <small>You can save with a remark only. One attachment applies to all selected TIDs and appears in their history.</small>
  {busy?<p role="status">Uploading response…</p>:null}{error?<p role="alert">{error} You can retry or continue with your remark.</p>:null}
  {value?<><EvidencePreview href={finalResponseFileUrl(value.month,value.case_key,value.id)} fileName={value.file_name} contentType={value.content_type} label="Amazon response" className={styles.button}/><button type="button" className={styles.button} disabled={busy||disabled} onClick={()=>onChange(null)}>Remove attachment</button></>:null}
 </div>;
}
