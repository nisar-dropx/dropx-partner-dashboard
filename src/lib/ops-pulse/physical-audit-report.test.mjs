import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import {PDFDocument} from 'pdf-lib';
import {physicalAuditWorkbook,physicalAuditPdf,physicalAuditHistoryWorkbook} from './physical-audit-report.ts';
import {writeFileSync,mkdirSync} from 'node:fs';
const rows=Array.from({length:75},(_,i)=>({tid:String(372233440000+i),kind:'expected',state:'RECEIVED',value:i===0?null:125,updatedAt:'2026-11-30T11:00:00Z',driverId:'A123'}));
const view={audit:{id:'test-preview',station_code:'TEST',status:'completed',source_at:'2026-11-30T11:00:00Z',completed_at:'2026-11-30T12:00:00Z',created_by_name:'Verification fixture',baseline:{rows},completion:{remarks:'Synthetic verification only'}},items:rows,events:[{kind:'scan',tracking_id:rows[0].tid,created_at:'2026-11-30T11:30:00Z',actor_name:'Auditor',data:{},id:'one'},{kind:'scan',tracking_id:rows[0].tid,created_at:'2026-11-30T11:31:00Z',actor_name:'Auditor',duplicate:true,data:{},id:'two'}]};
test('Excel keeps identifiers as text, numeric values, full scan trail and explicit unknown evidence',()=>{
 const book=physicalAuditWorkbook(view,[],true), bytes=XLSX.write(book,{type:'buffer',bookType:'xlsx'}),read=XLSX.read(bytes,{type:'buffer'});
 const items=XLSX.utils.sheet_to_json(read.Sheets.Shipments),summary=XLSX.utils.sheet_to_json(read.Sheets.Summary)[0];
 assert.equal(items.length,75);assert.equal(items[0]['Tracking ID'],rows[0].tid);assert.equal(items[0]['Value INR'],'Unknown');assert.equal(items[1]['Value INR'],125);assert.equal(items[0].Ageing,'Unverified');assert.equal(summary.Matched,1);assert.equal(summary.Unscanned,74);assert.equal(XLSX.utils.sheet_to_json(read.Sheets['Scan trail']).length,2);
 mkdirSync('.tmp-audit-verification',{recursive:true});writeFileSync('.tmp-audit-verification/sample.xlsx',bytes);
});
test('PDF paginates the full shipment list and embeds report fonts',async()=>{
 const bytes=await physicalAuditPdf(physicalAuditWorkbook(view,[],false),false),doc=await PDFDocument.load(bytes);
 assert.ok(doc.getPageCount()>=3);assert.ok(bytes.length>10000);writeFileSync('.tmp-audit-verification/sample.pdf',bytes);
});
test('custody exports retain per-associate previous-day warnings separately from shortages',()=>{
 const pending={tid:'372233449999',kind:'route',state:'IN_TRANSIT_CUSTOMER_TO_DS',updatedAt:'2026-11-29T11:00:00Z',driverId:'A1',driverName:'Associate',value:100};
 const book=physicalAuditWorkbook({...view,audit:{...view.audit,baseline:{rows:[...rows,pending]}}},[],false);
 const groups=XLSX.utils.sheet_to_json(book.Sheets['Associate custody']);
 assert.equal(groups.length,1);assert.equal(groups[0].Section,'RTS pending');assert.equal(groups[0]['Previous days'],1);
 assert.equal(XLSX.utils.sheet_to_json(book.Sheets.Summary)[0].Unscanned,74);
 assert.equal(XLSX.utils.sheet_to_json(book.Sheets.Shipments).at(-1).Result,'Return collection · receipt pending');
});
test('history exports preserve daily counts, audit provenance and unavailable open-audit counts',async()=>{
 const rows=[{id:'a',station:'TEST',auditor:'Auditor',cluster:'Manager',day:'2026-12-01',createdAt:'2026-12-01T00:00:00Z',completedAt:null,status:'scanning',result:'scanning',expected:null,available:null,matched:null,missing:null,extra:null,labels:null}];
 const book=physicalAuditHistoryWorkbook(rows,'2026-12-01','2026-12-01');
 assert.deepEqual(book.SheetNames,['Summary','Daily','Audits']);
 const data=XLSX.utils.sheet_to_json(book.Sheets.Audits);assert.equal(data[0].Expected,'Not completed');
 assert.equal(XLSX.utils.sheet_to_json(book.Sheets.Daily)[0].scanning,1);
 const bytes=await physicalAuditPdf(book,true,['Summary','Daily','Audits']);assert.ok(bytes.length>1000);
});
