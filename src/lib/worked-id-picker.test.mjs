import test from 'node:test';
import assert from 'node:assert/strict';
import {workedIdSourceLabel,workedIdSourceKey,workedIdWorkerLabel,workedIdEmptySources} from './worked-id-picker.ts';
import {workedIdRowVisible} from './worked-id-history.ts';
import {hasWorkedIdFixedSalary} from './worked-id-review.ts';
import {keepIncludedAttendance} from './worked-id-attendance-adjustments.ts';

test('28-day confirmation keeps 27 uploaded days and adds only the explicitly missing day',()=>{
 const drafts=Array.from({length:28},(_,i)=>({enabled:true,decision:'confirmed_work',row:{date:i+1,bulkPeriods:[{id:'period',attendance_basis:'days'}]},attendanceChoices:{}}));
 const included=keepIncludedAttendance(drafts,'confirmed_work');
 assert.equal(27+included.reduce((n,d)=>n+Number(d.attendanceChoices.period),0),27);
 included[27]={...included[27],attendanceChoices:{period:'1'}};
 assert.equal(27+included.reduce((n,d)=>n+Number(d.attendanceChoices.period),0),28);
 assert.deepEqual(drafts[0].attendanceChoices,{},'Never edits the original evidence/draft in place');
 const excluded={...drafts[0],enabled:false},absent={...drafts[0],decision:'not_worked'},hours={...drafts[0],row:{bulkPeriods:[{id:'hours',attendance_basis:'hours'}]}};
 const result=keepIncludedAttendance([excluded,absent,hours],'confirmed_work');
 assert.equal(result[0],excluded);assert.equal(result[1],absent);assert.equal(result[2],hours);
 assert.equal(keepIncludedAttendance([absent],'not_worked')[0].attendanceChoices.period,'0');
});
test('picker identity is DropX ID, workforce name and provider ID, including legacy imported names',()=>{
 const s={ownerDropxId:'JGBA40027',ownerName:'DIGVIJAY MARKAM',provider_employee_id:'2000073897445',provider_employee_name:'Digvijay / DROP / 205972870',client:'AMAZON',ownerId:'one'};
 assert.equal(workedIdSourceLabel(s),'JGBA40027 · DIGVIJAY MARKAM · 2000073897445');
 assert.notEqual(workedIdSourceKey(s),workedIdSourceKey({...s,ownerId:'two'}),'Bulk selection cannot merge different dated owners');
 assert.equal(workedIdWorkerLabel({dropxId:'JDBD1150',name:'DIPESH',providerIds:['2000080401085','2000080401085']}),'JDBD1150 · DIPESH · 2000080401085');
 assert.ok(!workedIdSourceLabel({provider_employee_id:'123'}).includes('undefined'));
});
test('empty dated delivery choices distinguish missing imports and locked records',()=>{
 assert.match(workedIdEmptySources({hasStationDeliveryData:false},[]),/report is missing/);
 assert.match(workedIdEmptySources({hasStationDeliveryData:true},[]),/No eligible alternative/);
 assert.match(workedIdEmptySources({hasStationDeliveryData:true},[{lockReason:'paid'}]),/locked/);
});
test('all three fresh queues require a dated positive fixed component; mixed pay qualifies',()=>{
 const fixed={code:'MG_PER_DAY',type:'amount'},packet={code:'DELIVERY',type:'production'};
 for(const [components,values,expected] of [[[packet],{DELIVERY:20},false],[[fixed,packet],{MG_PER_DAY:500,DELIVERY:20},true],[[fixed],{MG_PER_DAY:0},false],[[{...fixed,active:false}],{MG_PER_DAY:500},false]]) {
  const hasFixedPay=hasWorkedIdFixedSalary(components,values);
  for(const [gap,low,deliveries,punches] of [[false,false,0,1],[true,false,5,0],[false,true,14,1]])assert.equal(workedIdRowVisible({hasFixedPay,hasPaySetup:true,ownDeliveries:deliveries,punches,version:0},false,gap,low),expected);
 }
 assert.equal(workedIdRowVisible({hasFixedPay:true,ownDeliveries:15},false,false,true),false);
 assert.equal(workedIdRowVisible({hasFixedPay:true,ownDeliveries:3,punches:1},false,true),false);
});
