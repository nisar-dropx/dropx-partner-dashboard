"use client";
import { useEffect, useRef, useState } from "react";

export function ChallanDocumentViewer({url,title,onClose}:{url:string;title:string;onClose:()=>void}) {
 const dialog=useRef<HTMLDialogElement>(null);
 const [file,setFile]=useState<{url:string;mime:string}|null>(null);
 const [error,setError]=useState("");
 useEffect(()=>{dialog.current?.showModal();},[]);
 useEffect(()=>{
  const abort=new AbortController();let blobUrl="";
  fetch(url,{signal:abort.signal,cache:"no-store"}).then(async r=>{
   if(!r.ok) { const e=await r.json();throw new Error(e.error||"Document unavailable."); }
   const blob=await r.blob();blobUrl=URL.createObjectURL(blob);setFile({url:blobUrl,mime:blob.type});
  }).catch(e=>{if(!abort.signal.aborted)setError(e.message);});
  return()=>{abort.abort();if(blobUrl)URL.revokeObjectURL(blobUrl);};
 },[url]);
 return <dialog ref={dialog} onCancel={onClose} style={{width:"min(1000px,94vw)",height:"85vh",border:"1px solid #dce3ec",borderRadius:14,padding:16,zIndex:1000}} aria-label={title}>
  <header style={{display:"flex",alignItems:"center",gap:12,marginBottom:12}}><strong style={{flex:1}}>{title}</strong><a href={url} target="_blank" rel="noreferrer">Open in new tab ↗</a><button type="button" onClick={onClose} autoFocus>Close</button></header>
  {error?<p role="alert">{error}</p>:!file?<p role="status">Loading challan…</p>:file.mime.startsWith("image/")?<img src={file.url} alt={title} style={{maxWidth:"100%",maxHeight:"calc(100% - 50px)",objectFit:"contain"}}/>:<iframe title={title} src={file.url} style={{width:"100%",height:"calc(100% - 50px)",border:0}}/>}
 </dialog>;
}
