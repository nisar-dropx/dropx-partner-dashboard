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
