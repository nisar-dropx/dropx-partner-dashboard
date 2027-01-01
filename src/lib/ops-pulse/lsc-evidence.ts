import ExcelJS from "exceljs";
import JSZip from "jszip";
import {activityBlocks,filingRequest,wantsEvidence} from "./lsc-reminder.ts";

export type Shipment = {tid:string; station:string; month:string; hidden:boolean};
export const maxFileBytes = 5*1024*1024;

export async function readShipmentFile(bytes:Buffer) {
  if (bytes.length>maxFileBytes) throw Error("file-size");
  const files = Object.values((await JSZip.loadAsync(bytes)).files);
  let size=0;
  for (const entry of files) {
    if (entry.dir) continue;
    size += (entry as unknown as {_data:{uncompressedSize:number}})._data.uncompressedSize;
    if (files.length>400 || !Number.isSafeInteger(size) || size>24*1024*1024 ||
        /vbaProject|embeddings\/|externalLinks\//i.test(entry.name)) throw Error("unsafe-file");
  }
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(new Uint8Array(bytes).buffer);
  const shipments: Shipment[]=[];
  for (const sheet of book.worksheets) {
    if (sheet.rowCount>5000 || sheet.columnCount>150) throw Error("sheet-size");
    const cols = new Map<string,number>();
    sheet.getRow(1).eachCell((c,n)=>{
      const k=c.text.toLowerCase().replace(/[^a-z]/g,"");
      if (["trackingid","tid","shipmentid","stationcode","station","lossmonth"].includes(k)){
        const key = k==="lossmonth"?"month":k.startsWith("station")?"station":"tid";
        if (cols.has(key)) throw Error("ambiguous-column");
        cols.set(key,n);
      }
    });
    if (!sheet.actualRowCount) continue;
    if (cols.size!==3) throw Error("headers");
    sheet.eachRow((row,n)=>{
      if(n===1) return;
      const val=(key:string)=>row.getCell(cols.get(key)!).value;
      const id=val("tid"), station=val("station"), date=val("month");
      if (id==null && station==null) return;
      // Some station workbooks link the TID to shipment history. Never open
      // the link or use its destination as a substitute for a missing ID.
      let tid=String(id).trim();
      if (id && typeof id==="object" && "hyperlink" in id && typeof id.text==="string") {
        tid=id.text.trim();
        const linked=id.hyperlink.match(/\d{10,}/g) || [];
        if(!linked.length||linked.some(x=>x!==tid)) throw Error("conflicting-link");
      }
      if (!/^\d{10,16}$/.test(tid) || (typeof id==="number" && !Number.isSafeInteger(id)) ||
          typeof station!=="string" || !/^[A-Z0-9]{3,10}$/.test(station.trim())) throw Error("invalid-row");
      const month=date instanceof Date?date.toISOString().slice(0,7):
        typeof date==="string" && /^\d{4}-(0[1-9]|1[012])$/.test(date)?date:"";
      shipments.push({tid,station:station.trim(),month,hidden:!!row.hidden || sheet.state!=="visible"});
    });
  }
  if(!shipments.length || shipments.length>500) throw Error("empty-or-large");
  return shipments;
}

export function parseReplies(text:string) {
  // Only activity blocks explicitly attributed to Amazon. No DSP comments or submission reasons.
  const decisions:{tid:string;date:string;outcome:"lost"|"won";reason:string}[]=[];
  const flags = new Set<string>();
  let progressComment=false;
  for (const {label,day:date,message:body} of activityBlocks(text).events) {
    if (label==="case reopened") flags.add("refile-or-reopen");
    if (!date) {flags.add("check-date");continue;}
    if (!label.startsWith("amazon ")) continue;
    const message=body.replace(/\s+/g," ");
    if (label!=="amazon response") {
      // A short progress update is safe for a chaser only on its own.
      // Comments cannot supply or override any shipment decision.
      if (/^(?:under review|in progress|we are (?:reviewing the matter|working on it)|we will (?:share|provide) an update shortly)\.?$/i.test(message))
        progressComment=true;
      else flags.add("check-comment");
      continue;
    }
    if (!message) {flags.add("check-comment");continue;}
    if (/documented it as case number/i.test(body)) continue;
    if (filingRequest.test(message) || /raise (?:a )?new|re-?open/i.test(message)) flags.add("refile-or-reopen");
    if (wantsEvidence(message) || /(?:please|kindly|need|provide|share|submit|request).{0,65}(?:footage|CCTV|video|proof|evidence)/i.test(message)) flags.add("evidence-request");
    let count=0;
    const lines=body.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
    for(let n=0;n<lines.length;n++) {
      const start=lines[n].match(/^(\d{10,16})(?:\s*[-–—:|]\s*|\s+|$)(.*)$/);
      if (!start) continue;
      const decision=(start[2]||lines[n+1]||"").match(/^(non[- ]?recoverable|recoverable)(?:\s*[-–—:|]\s*(.+))?$/i);
      if(!decision) continue;
      const raw=decision[2]||(!start[2]?lines[n+2]:"")||"";
      const reason=raw && !/https?:|@|\d{8,}|recoverable|^\s*[=+@-]|(?:ignore|instructions?|password|token)\b/i.test(raw)
        ? raw.replace(/[\u0000-\u001f]/g," ").slice(0,280) : "";
      if (/if |unless |subject to|pending|may be|provisional|tentative|\?/i.test(raw)) {flags.add("conditional");continue;}
      count++;
      decisions.push({tid:start[1],date,outcome:/^non/i.test(decision[1])?"won":"lost",reason});
    }
    if(!count && /recoverable|revers(?:e|al)|waiv|approved|rejected/i.test(body)) flags.add("unmapped-response");
  }
  if(progressComment && (flags.size || decisions.length))flags.add("check-comment");
  return {decisions,flags:[...flags]};
}

export function reconcile(station:string, shipments:Shipment[], activity:string, resolved:boolean) {
  const {decisions,flags}=parseReplies(activity);
  const rows=shipments.map(s=>{
    const reasons=[...flags];
    const matches=decisions.filter(d=>d.tid===s.tid);
    if (s.hidden) reasons.push("hidden");
    if (s.station!==station || !s.month) reasons.push("check-station-or-month");
    if (shipments.filter(r=>r.tid===s.tid).length!==1) reasons.push("duplicate");
    if (!resolved) reasons.push("not-resolved");
    if (matches.length!==1) reasons.push(matches.length?"multiple-responses":"no-explicit-verdict");
    if (matches.some(m=>m.outcome==="lost" && !m.reason)) reasons.push("reason-needed");
    return {...s,matches,holds:reasons};
  });
  return {rows,flags,unmatched:decisions.filter(d=>!shipments.some(s=>s.tid===d.tid))};
}
