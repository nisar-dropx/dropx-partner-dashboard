import assert from 'node:assert/strict';
import test from 'node:test';
import {previewAttendanceBonus,attendancePlan,bonusTarget} from './da-attendance-rate-card.ts';
import {calculateWorkforceIncentives} from './workforce-incentive-calculation.ts';
const rules={bonus:100,cutoff:'08:00',maxLate:4,maxAbsent:4,minimumDays:0,attendancePct:85};
const start='2026-12-01',end='2026-12-31';
const policy={stationId:'KLZA',start,end,enabled:true,rules};
const member={stationId:'KLZA',workerId:'da1',base:1700,enrolledOn:start,from:start,to:'',mode:'station'};
const sample=Array.from({length:31},(_,i)=>({date:'2026-12-'+String(i+1).padStart(2,'0'),deliveries:i<27?31:0,punch:i<4?'08:01':i<27?'08:00':null}));
const project=(opts={})=>previewAttendanceBonus({policy,member,closed:true,asOf:end,month:'2026-12',days:sample,...opts});
test('monthly attendance targets include leap years',()=>{
 assert.deepEqual([28,29,30,31].map(d=>bonusTarget(rules,d,d)),[24,25,26,27]);
 assert.equal(bonusTarget({...rules,minimumDays:28},31,31),28);
});
test('only the assigned station, person and month have a plan',()=>{
 for(const opts of [{member:{...member,mode:'off'}},{policy:{...policy,enabled:false}},{policy:{...policy,start:'2027-01-01',end:''}}]){
  const b=project(opts);assert.equal(attendancePlan(b),undefined);assert.equal(b.earned,0);assert.equal(b.basePay,27*31*1700);
 }
 assert.throws(()=>project({member:{...member,stationId:'other'}}));
 assert.throws(()=>project({days:[...sample,sample[0]]}));
});
test('a mapped DA can see rules before enrolment without absences or punch data',()=>{
 const b=project({member:{...member,enrolledOn:''}});
 assert.equal(b.state,'unenrolled');assert.equal(b.absent+b.late+b.review+b.earned,0);
 assert.equal(attendancePlan(b).required,27);assert.equal('log' in attendancePlan(b),false);
 assert.equal(project({member:{...member,enrolledOn:'2026-12-15'}}).log[0].date,'2026-12-15');
});
test('the open day is still available until the first punch',()=>{
 const b=project({closed:false,asOf:'2026-12-28'});
 assert.equal(b.log.at(-1).status,'Awaiting punch');assert.equal(b.remaining,4);assert.equal(b.absent,0);assert.equal(b.earned,0);
});
test('check gaps rather than counting an unresolved day as absent or paying it',()=>{
 for(const days of [sample.slice(1),[{...sample[0],punch:null},...sample.slice(1)]]){
  const b=project({days});assert.equal(b.state,'review');assert.equal(b.earned,0);assert.equal(b.review,1);
 }
});
test('eligibility and gross agree with the existing payout engine at the cutoff and both limits',()=>{
 for(const variant of ['met','absent','late','custom','midmonth']){
  const days=structuredClone(sample);
  if(variant==='absent')Object.assign(days[26],{punch:null,deliveries:0});
  if(variant==='late')days[4].punch='08:01';
  const r=variant==='custom'?{...rules,bonus:150,cutoff:'08:30'}:rules;
  const b=project({days,member:{...member,mode:'custom',custom:r},closed:variant!=='midmonth',asOf:variant==='midmonth'?'2026-12-24':end});
  const common=d=>({id:d.date,workDate:d.date,providerId:'amz',stationId:'KLZA',locationModelId:null});
  const result=calculateWorkforceIncentives({companyId:'test',designationId:'da',from:start,to:b.asOf,
   plans:[{id:'attendance',code:'A',company_id:'test',station_id:'KLZA',designation_id:'da',provider_id:'amz',incentive_type:'attendance',cycle_type:'monthly',metric:'attendance_compliance',calculation_type:'flat_threshold',rate_value:r.bonus/100,minimum_present_days:27,allowed_late_days:4,reporting_time:r.cutoff,attendance_reward_type:'per_shipment',effective_from:start,effective_to:end,status:'active'}],
   attendance:b.log.map(d=>({...common(d),inTime:d.punch?d.date+'T'+d.punch+':00+05:30':null})),
   sources:b.log.filter(d=>d.deliveries).map(d=>({...common(d),totalDelivery:d.deliveries,totalActivity:d.deliveries}))});
  assert.equal(b.earned,result.amount*100);assert.equal(b.late,result.plans[0].cycles[0].lateDays);
  assert.equal(b.gross,b.basePay+result.amount*100);assert.equal(b.earned,['met','custom'].includes(variant)?27*31*r.bonus:0);
 }
});

import {offersAttendancePlan,upcomingAttendancePlan} from './da-attendance-rate-card.ts';
test('a scheduled January plan discloses only rules in December and never changes December pay',()=>{
 const future={...policy,start:'2027-01-01',end:''},now='2026-12-24';
 const december=project({policy:future});
 assert.equal(december.earned+december.potential+december.absent,0);
 assert.equal(december.basePay,december.gross);
 const plan=upcomingAttendancePlan(future,member,now);
 assert.equal(plan.required,27);assert.equal(plan.scheduled,true);
 assert.equal('log' in plan,false);
 for (const change of [{mode:'off'},{to:end},{stationId:'other'}])assert.equal(upcomingAttendancePlan(future,{...member,...change},now),undefined);
 assert.equal(upcomingAttendancePlan({...future,enabled:false},member,now),undefined);
 assert.equal(upcomingAttendancePlan(future,member,future.start),undefined);
});
test('ask for a choice only on a matching station, person and overlapping period',()=>{
 const row={stationId:'KLZA',workforceId:'new DA',effectiveFrom:start,effectiveTo:''};
 assert.equal(offersAttendancePlan(policy,row,start),true);
 for(const delta of [{stationId:'other'},{workforceId:''},{nilMapped:true},{effectiveTo:'2026-11-30'},{effectiveFrom:'2027-01-01'}]){
  assert.equal(offersAttendancePlan(policy,{...row,...delta},start),false);
 }
 assert.equal(offersAttendancePlan({...policy,enabled:false},row,start),false);
});
test('MG and fixed pay consume existing base once, independent of bonus type or shipment volume',()=>{
 for (const payBasis of ['daily_mg','monthly_mg','fixed_daily','fixed_monthly']){
  const m={...member,payBasis,base:payBasis.endsWith('mg')?65000:1900000};
  const days=sample.map(d=>({...d,deliveries:0,resolvedBase:d.punch?65000:0}));
  for(const reward of ['monthly','day','delivery']){
   const b=project({member:m,policy:{...policy,rules:{...rules,reward,bonus:5000}},days});
   assert.equal(b.basePay,27*65000);assert.equal(b.earned,reward==='delivery'?0:reward==='day'?27*5000:5000);
   assert.equal(b.gross,b.earned+27*65000);
  }
  const byDelivery=project({member:m,days:days.map((d,i)=>({...d,deliveries:sample[i].deliveries}))});
  assert.equal(byDelivery.gross,27*65000+27*31*100);
  assert.throws(()=>project({member:m}),/base pay/);
 }
});
