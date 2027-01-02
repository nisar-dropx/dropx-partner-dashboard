import test from 'node:test';import assert from 'node:assert/strict';import {workedImportEntries,refreshWorkedImportEdits} from './worked-id-import.ts';
const source={id:'src',ownerId:'w',stationId:'s',date:'2026-11-20',providerId:'123',client:'Amazon',remaining:{total_delivery:5,mfn:1},counts:{total_delivery:9,mfn:2}};
const record={workerId:'w',stationId:'s',date:'2026-11-20',version:2,scope:'delivery_without_punch',decision:'pending',candidates:[{workerId:'b',stationId:'x',version:4,label:'B · Worker · X'}],sources:[source]};
test('bulk decisions retain dated versions, own attendance and explicit owner answer',()=>{
 const e={record,decision:'Confirm mapped associate worked',reason:'Verified worked'};
 assert.equal(workedImportEntries([e])[0].decision,'confirmed_work');assert.equal(workedImportEntries([e])[0].version,2);
 const other={...e,decision:'Assign actual worker',person:record.candidates[0].label};
 assert.throws(()=>workedImportEntries([other]),/also worked/);
 const result=workedImportEntries([{...other,ownerWorked:'No'}])[0];assert.equal(result.workerId,'b');assert.equal(result.stationId,'x');assert.equal(result.version,4);assert.equal(result.sources[0].ownerWorked,false);
 assert.equal(result.sources[0].expectedOwner,'w');assert.deepEqual(result.sources[0].available,source.remaining);
});
test('bad dropdowns, locks, duplicate dates and exhausted sources block the preview',()=>{
 const e={record,decision:'Mark absent',reason:'Verified absence'};
 assert.throws(()=>workedImportEntries([{...e,decision:'unknown'}]),/dropdown/);
 assert.throws(()=>workedImportEntries([e,e]),/selected twice/);
 assert.throws(()=>workedImportEntries([{...e,record:{...record,lockReason:'Month locked'}}]),/Month locked/);
 assert.throws(()=>workedImportEntries([{...e,decision:'Assign actual worker',person:record.candidates[0].label,ownerWorked:'No',record:{...record,sources:[]}}]),/No unassigned/);
 assert.deepEqual(workedImportEntries([{...e,decision:''},e]).map(r=>r.decision),['not_worked']);
});

const alternative={...source,ownerId:'other-owner',providerId:'2002',id:'other',label:'DX2 · Actual owner · 2002 · X',counts:{total_delivery:20,c_return:8,mfn:12},remaining:{total_delivery:15,c_return:6,mfn:10}};
const punchRecord={...record,scope:'exceptions',deliveries:0,punches:1,alternativeSources:[alternative]};
test('punch bulk uses the selected associate and preserves every production metric',()=>{
 const edit={record:punchRecord,decision:'Worked using another ID',person:alternative.label,ownerWorked:'No',reason:'Confirmed actual delivery worker'};
 const result=workedImportEntries([edit])[0];
 assert.equal(result.workerId,record.workerId);assert.equal(result.stationId,record.stationId);
 assert.deepEqual(result.shares,[{source_shipment_id:'other',source_counts:alternative.counts,quantities:alternative.remaining,owner_worked:false,
  expected_owner:alternative.ownerId,expected_report_station:'s',expected_provider:'2002',expected_client:'Amazon'}]);
 assert.deepEqual(result.sources,[]);
 assert.equal(workedImportEntries([{...edit,ownerWorked:'Yes'}])[0].shares[0].owner_worked,true);
 assert.throws(()=>workedImportEntries([{...edit,ownerWorked:''}]),/ID owner/);
 assert.throws(()=>workedImportEntries([{...edit,person:'wrong date ID'}]),/provider ID/);
});
test('punch import handles absence/reopen and rejects unsafe decisions before sending',()=>{
 const edit={record:punchRecord,decision:'Mark absent',reason:'Verified absence'};
 assert.equal(workedImportEntries([edit])[0].decision,'not_worked');
 assert.equal(workedImportEntries([{...edit,decision:'Reopen saved update'}])[0].decision,'reopened');
 assert.throws(()=>workedImportEntries([{...edit,decision:'Assign actual worker'}]),/dropdown/);
 assert.throws(()=>workedImportEntries([{...edit,decision:'Confirm mapped associate worked'}]),/No own-ID/);
 assert.throws(()=>workedImportEntries([edit,edit]),/selected twice/);
 assert.throws(()=>workedImportEntries([{...edit,record:{...punchRecord,reviewElsewhere:'Y'}}]),/reviewed at Y/);
 assert.throws(()=>workedImportEntries([{...edit,record:{...punchRecord,bulkPeriods:[{}]}}]),/individual review/);
 assert.equal(workedImportEntries([{...edit,decision:'Confirm mapped associate worked',record:{...punchRecord,deliveries:5}}])[0].decision,'confirmed_work');
});

const deliveryEdit={record,decision:'Assign actual worker',person:record.candidates[0].label,ownerWorked:'Yes',reason:'Verified route'};
const punchEdit={record:punchRecord,decision:'Worked using another ID',person:alternative.label,ownerWorked:'Yes',reason:'Verified borrowed ID'};
for(const [label,edit,field] of [['punch',punchEdit,'alternativeSources'],['delivery',deliveryEdit,'sources']]){
 test(label+' assignment matches the original report, dated owner and each remaining quantity on every refresh',()=>{
  const row=edit.record,report=row[field][0];
  const current=structuredClone(row);
  const [fresh]=refreshWorkedImportEdits([edit],[current]);
  assert.equal(fresh.record,current);
  for(const change of [{id:'replaced'},{stationId:'other-site'},{date:'2026-11-21'},{ownerId:'another-dx-id'},{providerId:'new-provider'},{client:'Other'},
      {remaining:{...report.remaining,mfn:0}},{counts:{...report.counts,mfn:50}},{remaining:5},{ownerId:undefined}]) {
   const stale={...row,[field]:[{...report,...change}]};
   assert.throws(()=>refreshWorkedImportEdits([edit],[stale]),/fresh template/);
   assert.throws(()=>refreshWorkedImportEdits([{...edit,record:stale}],[row]),/fresh template/);
  }
  for(const change of [{version:4},{date:'2026-11-21'},{punches:7},{deliveries:24},{[field]:[]},{[field]:[report,report]}]){
   assert.throws(()=>refreshWorkedImportEdits([edit],[{...row,...change}]),/fresh template/);
  }
 });
 test(label+' imports cannot replace or reopen saved shares, even if no details are included in the workbook',()=>{
  for(const decision of [edit.decision,'Reopen saved update','Mark absent','Confirm mapped associate worked']){
   assert.throws(()=>workedImportEntries([{...edit,decision,record:{...edit.record,decision:'worked'}}]),/individual review/);
  }
 });
}
test('delivery assignments reject a replaced worker with the same label, an ambiguous name or an additional source',()=>{
 const worker=record.candidates[0];
 for(const candidates of [[],[worker,worker],[{...worker,version:5}],[{...worker,workerId:'new'}],[{...worker,stationId:'new'}]]){
  assert.throws(()=>refreshWorkedImportEdits([deliveryEdit],[{...record,candidates}]),/actual worker/);
 }
 const second={...source,id:'src2',providerId:'222'};
 const current={...record,sources:[source,second]};
 assert.throws(()=>refreshWorkedImportEdits([deliveryEdit],[current]),/remaining work/);
 const [reordered]=refreshWorkedImportEdits([{...deliveryEdit,record:{...record,sources:[second,source]}}],[current]);
 assert.deepEqual(workedImportEntries([reordered])[0].sources.map(s=>s.id),['src','src2']);
});
