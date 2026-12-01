import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import {custodyExportRows} from './physical-audit-custody-export.ts';
const capturedAt='2026-12-01T06:00:00Z';
const row=(tid,overrides={})=>({tid,kind:'route',state:'IN_TRANSIT_CUSTOMER_TO_DS',driverId:'A1',driverName:'Associate',updatedAt:'2026-11-30T06:00:00Z',value:null,...overrides});
test('custody Excel includes all filtered records, separate sections and honest unknown values',()=>{
  const rows=Array.from({length:25},(_,i)=>row(String(100000000000+i)));
  rows.push(row('001234567891',{state:'OUT_FOR_DELIVERY',updatedAt:capturedAt}));
  const data=custodyExportRows(rows,'KGQE',capturedAt);
  assert.equal(data.shipments.length,26);
  assert.equal(data.associates.length,2);
  assert.equal(data.associates.find(g=>g.Section==='RTS pending')['Previous-day shipments'],25);
  assert.equal(data.shipments[0]['Value INR'],'Unknown');
  const book=XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book,XLSX.utils.json_to_sheet(data.shipments),'Shipments');
  const roundtrip=XLSX.read(XLSX.write(book,{type:'buffer',bookType:'xlsx'}));
  const values=XLSX.utils.sheet_to_json(roundtrip.Sheets.Shipments);
  assert.ok(values.some(r=>r['Tracking ID']==='001234567891'));
});
test('masked preflight or active station identities cannot be exported as real tracking IDs',()=>{
  assert.throws(()=>custodyExportRows([row('preflight-0',{displayTid:'XXXXXXXX7891'})],'KGQE',capturedAt),/unlock/);
  assert.throws(()=>custodyExportRows([row('opaque-token',{displayTid:'XXXXXXXX7891'})],'KGQE',capturedAt),/unlock/);
});
test('filtered exports retain unknown dates and deduplicate shipments without fabricating RTS',()=>{
  const data=custodyExportRows([row('100000000001',{updatedAt:null,state:'IN_TRANSIT'}),row('100000000001',{updatedAt:null,state:'IN_TRANSIT'})],'KGQE',capturedAt);
  assert.equal(data.shipments.length,1);
  assert.equal(data.shipments[0].Section,'Needs verification');
  assert.equal(data.shipments[0]['Days since last source scan'],'Unknown');
  assert.equal(data.associates[0]['Date unavailable'],1);
});
