import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import {PDFDocument} from 'pdf-lib';
import {physicalAuditWorkbook,physicalAuditPdf,physicalAuditHistoryWorkbook} from './physical-audit-report.ts';
import {writeFileSync,mkdirSync} from 'node:fs';
import {auditCustodyReconciliation} from './physical-audit-policy.ts';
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

test('final RTS counts subtract physical presence but preserve later movements and all excess scans',async()=>{
 const route=(tid,time='2026-11-30T11:00:00Z')=>({tid,kind:'route',state:'IN_TRANSIT_CUSTOMER_TO_DS',updatedAt:time,driverId:'A1',driverName:'Associate',value:100});
 const first=[route('10001'),route('10002'),route('10003'),route('10004'),route('10005')];
 const closing=[first[0],first[1],route('10003','2026-11-30T11:50:00Z'),{...first[3],kind:'expected',state:'RECEIVED'}];
 const scan=(tid,time='2026-11-30T11:30:00Z',duplicate=false)=>({id:tid+time,kind:'scan',tracking_id:tid,created_at:time,actor_name:'Auditor',duplicate,data:{}});
 const v={...view,items:[...rows,closing[3]],audit:{...view.audit,baseline:{rows:[...rows,...first],capturedAt:'2026-11-30T11:10:00Z'}},events:[scan('10001'),scan('10001','2026-11-30T11:31:00Z',true),scan('10003'),scan('10003','2026-11-30T11:55:00Z',true),scan('10004'),scan('10005'),scan('99999'),{kind:'check',data:{capture:{complete:true,capturedAt:'2026-11-30T12:00:00Z',rows:[...rows,...closing]}}}]};
 const result=auditCustodyReconciliation(v);
 assert.equal(result.sourceRts,3);assert.equal(result.scannedRts,1);assert.equal(result.remainingRts,2);assert.equal(result.movedAfterScan,1);
 assert.match(result.rows.find(r=>r.tid==='10004').outcome,/source confirms station receipt/);
 assert.match(result.rows.find(r=>r.tid==='10005').outcome,/absent from closing source/);
 const offline={...v,events:v.events.map(e=>e.kind==='scan' && e.tracking_id==='10003' && !e.duplicate ? {...e,created_at:'2026-11-30T11:59:00Z',data:{scannedAt:'2026-11-30T11:30:00Z'}} : e)};
 assert.match(auditCustodyReconciliation(offline).rows.find(r=>r.tid==='10003').outcome,/Route updated after scan/);
 assert.equal(auditCustodyReconciliation(offline).scannedRts,1);
 const book=physicalAuditWorkbook(v,[],false),s=XLSX.utils.sheet_to_json(book.Sheets.Summary)[0];
 assert.equal(s['RTS physically scanned at station'],1);assert.equal(s['RTS still unconfirmed at station'],2);
 assert.equal(XLSX.utils.sheet_to_json(book.Sheets['Extra shipments']).length,4);
 const reconciliation=XLSX.utils.sheet_to_json(book.Sheets['RTS reconciliation']);assert.equal(reconciliation.length,5);
 assert.match(reconciliation.find(r=>r['Tracking ID']==='10001').Result,/Amazon RTS still pending/);
 const pdf=await physicalAuditPdf(book,false);assert.ok(pdf.length>10000);
 writeFileSync('.tmp-audit-verification/rts-reconciliation.pdf',pdf);
 writeFileSync('.tmp-audit-verification/rts-reconciliation.xlsx',XLSX.write(book,{type:'buffer',bookType:'xlsx'}));
});
