import test from 'node:test';
import assert from 'node:assert/strict';
import {assignedTerms,evaluateAssignment,bonusLine,nextMonth} from './da-bonus-live.ts';
const a={id:'plan-1',mapping_id:'mapping-1',workforce_id:'worker-1',station_id:'station-1',station_code:'KLZA',starts_on:'2027-01-01',ends_on:null,enrolled_on:'2026-11-01',method:'PER_PACKET',payment_values:{DELIVERY:17,CRETURN:17},rules:{bonus:100,cutoff:'08:00',maxAbsent:4,maxLate:4,minimumDays:26,attendancePct:85,reward:'delivery'}};
const punches=Array.from({length:27},(_,i)=>{const date='2027-01-'+String(i+1).padStart(2,'0');return {date,time:date+'T02:30:00Z'};});
const rows=punches.map(p=>({date:p.date,units:17}));
const project=(person=a,days=punches,today='2027-02-01')=>evaluateAssignment(person,'2027-01',today,days,rows);
test('January targets and rate without disclosing activity',()=>{
 assert.equal(nextMonth('2026-12-24'),a.starts_on);
 const plan=assignedTerms(a,'2026-12-24');
 assert.equal(plan.scheduled,true);assert.equal(plan.required,27);assert.equal(plan.base,1700);assert.ok(!('log' in plan));
 assert.equal(assignedTerms({...a,payment_values:{DELIVERY:18}},'2026-12-24').base,1800);
 assert.equal(evaluateAssignment(a,'2026-12','2027-01-02',[],[]).mapped,false);
});
test('monthly increment once, confirmed in February only',()=>{
 const b=project();assert.equal(b.earned,45900);assert.equal(b.log[0].punch,'08:00');
 assert.equal(bonusLine(a,b).amount,459);assert.equal(b.gross,459*1800);
 assert.equal(project(a,punches,'2027-01-31').earned,0);
 assert.equal(project({...a,enrolled_on:null}).state,'unenrolled');
 assert.equal(project({...a,enrolled_on:'2027-01-02'}).units,26*17);
});
test('malformed, missing, manual or wrong-station punches hold payment',()=>{
 for(const p of [{time:null},{time:'bad'},{location:'another'},{manual:'request'},{source:'manual_approved'}]){
  const b=project(a,[{...punches[0],...p},...punches.slice(1)]);
  assert.equal(b.state,'review');assert.equal(b.earned,0);
 }
});
test('first punch, no duplicate attendance, five late days fail',()=>{
 const late=punches.map((p,i)=>i<5?{...p,time:p.date+'T02:31:00Z'}:p);
 assert.equal(project(a,late).earned,0);
 const fixed=project(a,[...late,punches[2]]);assert.equal(fixed.present,27);assert.equal(fixed.late,4);assert.equal(fixed.earned,45900);
});
test('individual day and flat rewards preserve the existing pay calculation',()=>{
 for(const method of ['MG_PER_DAY','MG_PER_MONTH','FIXED_PAY_PER_DAY','FIXED_PAY_PER_MONTH']){
  const b=project({...a,method,rules:{...a.rules,reward:'day',bonus:1250}});assert.equal(b.earned,27*1250);
  assert.equal(project({...a,method,rules:{...a.rules,reward:'monthly',bonus:50000}}).earned,50000);
 }
});
test('valid exits display in IST, including overnight, without changing awards',()=>{
 const first=punches[0], baseline=project();
 for(const [outTime,expected] of [['2027-01-01T12:45Z','18:15'],['2027-01-01T19:12Z','00:42 +1'],['2027-01-01T01:25Z',null],['bad',null],['2027-01-03T12:00Z',null]]){
   const b=project(a,[{...first,outTime},...punches.slice(1)]);
   assert.equal(b.log[0].punchOut,expected);
   assert.equal(b.earned,baseline.earned);
 }
});
