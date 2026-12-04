import test from 'node:test';import assert from 'node:assert/strict';import {workedImportEntries} from './worked-id-import.ts';
const record={workerId:'w',stationId:'s',date:'2026-11-20',version:2,candidates:[{workerId:'b',stationId:'x',version:4,label:'B · Worker · X'}],sources:[{id:'src',remaining:5,counts:{total_delivery:5}}]};
test('bulk decisions retain dated versions, own attendance and explicit owner answer',()=>{
 const e={record,decision:'Confirm mapped associate worked',reason:'Verified worked'};
 assert.equal(workedImportEntries([e])[0].decision,'confirmed_work');assert.equal(workedImportEntries([e])[0].version,2);
 const other={...e,decision:'Assign actual worker',person:record.candidates[0].label};
 assert.throws(()=>workedImportEntries([other]),/also worked/);
 const result=workedImportEntries([{...other,ownerWorked:'No'}])[0];assert.equal(result.workerId,'b');assert.equal(result.stationId,'x');assert.equal(result.version,4);assert.equal(result.sources[0].ownerWorked,false);
});
test('bad dropdowns, locks, duplicate dates and exhausted sources block the preview',()=>{
 const e={record,decision:'Mark absent',reason:'Verified absence'};
 assert.throws(()=>workedImportEntries([{...e,decision:'unknown'}]),/dropdown/);
 assert.throws(()=>workedImportEntries([e,e]),/selected twice/);
 assert.throws(()=>workedImportEntries([{...e,record:{...record,lockReason:'Month locked'}}]),/Month locked/);
 assert.throws(()=>workedImportEntries([{...e,decision:'Assign actual worker',person:record.candidates[0].label,ownerWorked:'No',record:{...record,sources:[]}}]),/No unassigned/);
 assert.deepEqual(workedImportEntries([{...e,decision:''},e]).map(r=>r.decision),['not_worked']);
});

const alternative={id:'other',label:'DX2 · Actual owner · 2002 · X',counts:{total_delivery:20,c_return:8,mfn:12},remaining:{total_delivery:15,c_return:6,mfn:10}};
const punchRecord={...record,scope:'exceptions',deliveries:0,punches:1,alternativeSources:[alternative]};
test('punch bulk uses the selected associate and preserves every production metric',()=>{
 const edit={record:punchRecord,decision:'Worked using another ID',person:alternative.label,ownerWorked:'No',reason:'Confirmed actual delivery worker'};
 const result=workedImportEntries([edit])[0];
 assert.equal(result.workerId,record.workerId);assert.equal(result.stationId,record.stationId);
 assert.deepEqual(result.shares,[{source_shipment_id:'other',source_counts:alternative.counts,quantities:alternative.remaining,owner_worked:false}]);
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
