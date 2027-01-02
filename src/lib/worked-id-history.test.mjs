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

test('processed ad hoc days remain viewable and leave the pending queue',()=>{
 for (const status of ['processed','paid']){
  const row={decision:'pending',lockReason:'Ad hoc '+status+' · REF',hasFixedPay:true,ownDeliveries:29,punches:0};
  assert.equal(workedIdRowVisible(row,false,true),true);
  assert.equal(workedIdPending(row),false);
 }
 assert.equal(workedIdPending({decision:'pending',lockReason:'Ad hoc processing · REF'}),true);
});

test('evidence checks never turn a past absence into new payroll credit',async()=>{
 const {workedIdChecks}=await import('./worked-id-history.ts');
 const day={decision:'not_worked',linkedPunchStations:['XPT']};
 assert.equal(workedIdPending(day),false);
 assert.deepEqual(workedIdChecks(day),['Absence with a biometric punch']);
 assert.equal(workedIdChecks({decision:'confirmed_work',lockReason:'Ad hoc paid · REF'}).length,1);
 assert.deepEqual(workedIdChecks({decision:'worked',punches:2}),[]);
});

test('station review groups once per DA-day and selects only the chosen station and safe dates',async()=>{
 const {workedIdStationQueue,workedIdDayCount,workedIdMatchingDates}=await import('./worked-id-history.ts');
 const d={date:'2026-12-01',workerId:'w',stationId:'x',crossStationReview:true,crossStationPending:true,crossStationDay:true,hasFixedPay:true,decision:'pending'};
 const rows=[d,{...d,stationId:'y'},{...d,date:'2026-12-02',ownDeliveries:12,stationCode:'X',punchSites:['X'],reportSites:['X · 12'],workReports:[{stationId:'x',deliveries:12}]}];
 assert.equal(workedIdDayCount(rows),2);
 assert.ok(workedIdStationQueue(d,true));assert.equal(workedIdStationQueue(d,false),false);
 assert.equal(workedIdStationQueue({...d,crossStationReview:false},true),false);
 assert.equal(workedIdPending({...d,crossStationPending:false}),false);
 const selected=workedIdMatchingDates(rows.map(row=>({row,shares:[]})),'x');
 assert.deepEqual(selected.map(r=>!!r.enabled),[false,false,true]);
 assert.equal(selected[0].decision,undefined);
 assert.equal(selected[2].decision,'confirmed_work');
 for(const extra of [{lockReason:'Paid'},{version:1},{unlocatedPunch:true},{nilReports:['N']},{bulkPeriods:[{}]},{reviewElsewhere:true}])
  assert.equal(workedIdMatchingDates([{row:{...rows[2],...extra},enabled:false,shares:[]}],'x')[0].enabled,false);
 assert.equal(workedIdMatchingDates([{row:rows[2],enabled:false,shares:[{}]}],'x')[0].enabled,false);
});

test('14 days with two mappings show 14 rows, only 13 matching work dates, and no duplicate credit',async()=>{
 const {workedIdReviewDays,workedIdMatchingDates,workedIdStationHint}=await import('./worked-id-history.ts');
 const dates=Array.from({length:14},(_,i)=>String(i+1));
 const rows=dates.flatMap(date=>['B','A'].map(stationId=>({
   workerId:'one',stationId,stationCode:stationId,date,punchSites:['A'],hasFixedPay:true,crossStationPending:true,
   ownDeliveries:date==='14'?0:35,reportSites:date==='14'?[]:['A · 35'],workReports:date==='14'?[]:[{stationId:'A',deliveries:35}]
 })));
 assert.equal(workedIdReviewDays(rows).length,14);
 assert.equal(workedIdReviewDays([...rows,{...rows[0],workerId:'two'}]).length,15);
 const drafts=rows.map(row=>({row,enabled:false,shares:[]}));
 const matched=workedIdMatchingDates(drafts).filter(d=>d.enabled);
 assert.equal(matched.length,13);
 assert.ok(matched.every(d=>d.row.stationId==='A'&&d.decision==='confirmed_work'));
 assert.equal(workedIdStationHint(rows.at(-1)),'Check work or missing report');
 for(const changes of [{punchSites:['A','B']},{reportSites:['A','B']},{ownDeliveries:44},{punchSites:['B']},{unlocatedPunch:true}]){
  const one={...drafts[1],row:{...rows[1],...changes}};
  assert.equal(workedIdMatchingDates([one])[0].enabled,false);
 }
 const manual={...drafts[0],enabled:true,decision:'not_worked'};
 assert.deepEqual(workedIdMatchingDates([manual,drafts[1]]),[manual,drafts[1]]);
});

import { workedIdReviewStatuses, workedIdReviewable, workedIdShowEvidence, workedIdBulkDays, workedIdReviewDays as groupDays, workedIdLatestReports, workedIdReportDates } from './worked-id-history.ts';
test('paid dates are read-only without treating a lock as a decision',()=>{
  const row={decision:'pending',lockReason:'Bank payment paid'};
  assert.deepEqual(workedIdReviewStatuses(row),['readonly']);
  assert.equal(workedIdReviewable(row),false);
  assert.deepEqual(workedIdReviewStatuses({...row,decision:'confirmed_work',version:2}),['readonly','reviewed']);
  assert.deepEqual(workedIdReviewStatuses({...row,lockReason:'Ad hoc processed · REF'}),['readonly']);
  assert.deepEqual(workedIdReviewStatuses({...row,lockReason:null}),['pending']);
  assert.deepEqual(workedIdReviewStatuses({decision:'reopened',reviewElsewhere:'Y',version:2}),['readonly']);
  assert.equal(workedIdShowEvidence({version:2},false),true);
  assert.equal(workedIdShowEvidence(row,false),true);
  assert.equal(workedIdShowEvidence({version:0},false),false);
});
test('a split punch is one day and needs a station choice before bulk update',()=>{
  const x={date:'2026-12-01',stationId:'X',workerId:'W'},y={...x,stationId:'Y'};
  const one={...x,date:'2026-12-02'};
  const days=groupDays([x,y,one,{...one,workerId:'other',lockReason:'paid'}]);
  assert.equal(days.length,3);
  assert.deepEqual(workedIdBulkDays(days),[one]);
  assert.deepEqual(workedIdBulkDays([[x],[one]], [x,y,one]),[one]);
  assert.deepEqual(workedIdBulkDays([[x,{...y,reviewElsewhere:'X'}]]),[x]);
});
test('latest work dates use the selected month, client and allowed stations',()=>{
  const stations=new Map([['X',{id:'x'}],['Y',{id:'y'}]]);
  const data=workedIdReportDates([['X','Amazon','2026-12-23'],['Y','Amazon','2026-12-28'],
    ['X','Amazon','2026-12-22'],['X','Flipkart','2026-12-15'],['Z','Amazon','2026-12-31'],
    ['Y','Amazon','2027-01-01']].map(([station_code,client,work_date])=>({station_code,client,work_date})),stations,'2026-12-01','2026-12-31');
  assert.deepEqual(workedIdLatestReports(data,new Set(['x'])),[['Amazon','2026-12-23'],['Flipkart','2026-12-15']]);
  assert.deepEqual(workedIdLatestReports(data,new Set(['y'])),[['Amazon','2026-12-28']]);
  assert.deepEqual(workedIdLatestReports(data,new Set()),[]);
});
