import { test } from 'node:test';
import assert from 'node:assert/strict';
import { missingWorkedIdHistoryDays, workedIdRowVisible, workedIdReviewByDay, workedIdPending, workedIdAllocationState, workedIdDailyNeedsReview } from './worked-id-history.ts';

test('saved days survive removed punches without inventing attendance', () => {
  const reviews = [{ station_id:'s', workforce_id:'w', work_date:'2026-11-03' }];
  const workers = new Map([['w',{ id:'w' }],['legacy',{ id:'w' }]]);
  const missing = missingWorkedIdHistoryDays(reviews, [], workers);
  assert.equal(missing.length,1);
  assert.equal(missing[0].synthetic,true);
  assert.equal(missing[0].punch_time,null);
  assert.equal(missingWorkedIdHistoryDays(reviews,[{account_id:'legacy',location_id:'s',punch_date:'2026-11-03'}],workers).length,0);
});
test('low volume is 1–14 across the whole day, not one station fragment',()=>{
 for(const [count,expected] of [[0,false],[1,true],[14,true],[15,false],[40,false]])assert.equal(workedIdRowVisible({hasPaySetup:true,ownDeliveries:count,punches:2},false,false,true),expected);
 assert.equal(workedIdRowVisible({hasPaySetup:true,ownDeliveries:10,punches:0},false,false,true),true);
 assert.equal(workedIdRowVisible({hasPaySetup:false,ownDeliveries:10},false,false,true),false);
});

test('final and reopened history survives changed pay setup and later delivery imports', () => {
  const row = {version:2,hasPaySetup:false,ownDeliveries:50,punches:0};
  assert.equal(workedIdRowVisible(row,false,false),true);
  assert.equal(workedIdRowVisible({...row,version:0},false,false),false);
  assert.equal(workedIdRowVisible(row,false,true),true,'Final history survives a late punch or changed payment terms');
  assert.equal(workedIdRowVisible(row,false,false,true),true);
});

test('one decision clears all related queues; partial allocation and approvals remain pending', () => {
  const review = {id:'r',workforce_id:'w',work_date:'2026-11-10',station_id:'old',decision:'confirmed_work'};
  const byDay = workedIdReviewByDay([review]);
  const related = {...byDay.get('w|2026-11-10'),stationId:'new'};
  assert.equal(workedIdPending(related),false);
  assert.equal(workedIdPending({...related,training:{status:'pending'}}),true);
  assert.equal(workedIdPending({...related,ownerAbsenceNeedsReview:true}),true);
  assert.equal(workedIdPending({...related,decision:'reopened'}),true);
  assert.throws(()=>workedIdReviewByDay([review,{...review,id:'conflict'}]),/Conflicting saved/);
});

test('allocation clearance uses every source across stations without concealing partial work',()=>{
 const own=[{id:'x',total_delivery:10},{id:'y',total_delivery:5}];
 for(const [values,remaining,resolved] of [[[10,0],5,false],[[10,5],0,true],[[15,0],5,false]]){
  const state=workedIdAllocationState(own,new Map([['x',values[0]],['y',values[1]]]),new Set(['x']));
  assert.equal(state.remainingDeliveries,remaining);assert.equal(state.resolvedByAllocation,resolved);
  assert.equal(workedIdPending({decision:'pending',...state}),!resolved);
 }
 assert.equal(workedIdAllocationState(own,new Map([['x',10],['y',5]]),new Set()).resolvedByAllocation,false,'A shared ID owner who also worked still needs their own decision');
});

test('Daily ID usage does not reopen resolved mismatches from raw biometric evidence',()=>{
 const raw={decision:'pending',hasStationDeliveryData:true,punches:0,ownDeliveries:10};
 assert.equal(workedIdDailyNeedsReview(raw),true);
 for(const decision of ['worked','confirmed_work','not_worked','other_work'])assert.equal(workedIdDailyNeedsReview({...raw,decision}),false);
 assert.equal(workedIdDailyNeedsReview({...raw,ownerExcluded:true}),false);
 assert.equal(workedIdDailyNeedsReview({...raw,lockReason:'Paid'}),false);
 assert.equal(workedIdDailyNeedsReview({...raw,hasStationDeliveryData:false}),false);
 assert.equal(workedIdDailyNeedsReview({...raw,decision:'reopened'}),true);
});
