import assert from 'node:assert/strict';
import test from 'node:test';
import {overlappingProcessingByRow, withOverlappingProcessing} from './payout-overlapping-processing.ts';

test('DF1416 broader processing period is visible on a half-month and blocks a new file',()=>{
 const items=[{subjectId:'df1416',stationId:'chm',amount:7473.51,from:'2026-11-01',to:'2026-12-15'}];
 const map=overlappingProcessingByRow(items,[{workforce_id:'DF1416',station_id:'CHM'}],'2026-11-01','2026-11-15');
 const before={paid_amount:0,current_target_amount:791.01,processing_amount:0,history_count:0,eligible:true,available_to_pay:791.01};
 const after=withOverlappingProcessing(before,map.get('df1416|chm'));
 assert.equal(after.payment_status,'Payment Processing');assert.equal(after.eligible,false);assert.equal(after.available_to_pay,0);
 assert.equal(after.processing_amount,7473.51);assert.equal(after.current_target_amount,791.01);assert.equal(after.paid_amount,0);
 assert.equal(before.eligible,true);assert.equal(after.history_count,1);
});
test('exact ranges are not double counted and unrelated people locations and dates are excluded',()=>{
 const item={subjectId:'a',stationId:'s',amount:10,from:'2026-11-01',to:'2026-11-15'};
 const rows=[{workforce_id:'a',station_id:'s'}];
 assert.equal(overlappingProcessingByRow([item],rows,item.from,item.to).size,0);
 assert.equal(overlappingProcessingByRow([{...item,subjectId:'b'},{...item,stationId:'other'},{...item,from:'2026-11-16',to:'2026-11-30'}],rows,item.from,item.to).size,0);
 const unchanged={history_count:0};assert.equal(withOverlappingProcessing(unchanged),unchanged);
 assert.deepEqual(overlappingProcessingByRow([item,{...item,amount:20}],rows,'2026-11-15','2026-11-30').get('a|s'),{amount:30,count:2});
});
