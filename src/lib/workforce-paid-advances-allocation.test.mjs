import assert from 'node:assert/strict';
import test from 'node:test';
import {fitWorkforceAdvances} from './workforce-paid-advances-allocation.ts';
const row=(station,net=1000,worker='w')=>({id:station,locationId:station,reviewSubjectId:worker,reviewSubjectType:'workforce',netAmount:net,deductions:0,deductionBreakdown:[]});
const due=(id,amount=1500)=>({advance_id:id,worker_id:'w',amount,paid_at:'2026-10-01'});
test('one worker across stations recovers once and retains unpaid take-home',()=>{
 const rows=fitWorkforceAdvances([row('b'),row('a'),row('x',900,'other')],[due('a')],[{workforce_id:'w',status:'paid',instruction_amount:500}],[]);
 assert.deepEqual(rows.map(r=>r.netAmount),[500,0,900]);
 assert.equal(rows.reduce((s,r)=>s+r.deductions,0),1500);
});
test('processing bank files stay unchanged; later unpaid payroll carries the balance',()=>{
 const rows=fitWorkforceAdvances([row('a')],[due('a')],[{workforce_id:'w',status:'processing',instruction_amount:1000}],[]);
 assert.equal(rows[0].deductions,0);
});
test('paid salary does not hide scheduled deductions and prior allocations remain identifiable',()=>{
 const rows=fitWorkforceAdvances([row('a',2000)],[due('a-new',500),due('z-old',500)],
   [{workforce_id:'w',status:'paid',instruction_amount:1500}],
   [{workforce_id:'w',station_id:'a',advance_id:'z-old',amount:500}]);
 assert.equal(rows[0].netAmount,1000);
 assert.deepEqual(rows[0].deductionBreakdown.map(d=>d.recoveryKey),['ADVANCE:z-old','ADVANCE:a-new']);
});
test('the full due balance is displayed even when published deductions used only part of it',()=>{
 const prior=[{workforce_id:'w',station_id:'a',advance_id:'old',amount:200}];
 const rows=fitWorkforceAdvances([row('a')],[due('old',500),due('new',600)],[],prior);
 assert.deepEqual(rows[0].deductionBreakdown.map(x=>x.amount).sort(),[500,600]);
 assert.equal(rows[0].netAmount,-100);
 assert.equal(fitWorkforceAdvances([row('b')],[due('old',500)],[],prior)[0].netAmount,500);
});

test('a published advance exceeding recalculated pay gives a negative net without blocking other workers',()=>{
 const rows=fitWorkforceAdvances([row('a',100),row('b',900,'other')],[due('old',500)],[],[{workforce_id:'w',station_id:'a',advance_id:'old',amount:500}]);
 assert.equal(rows[0].netAmount,-400);assert.equal(rows[0].deductions,500);assert.equal(rows[1].netAmount,900);
});

test('full due advances apply to zero pay and do not duplicate on repeated calculation',()=>{
 const rows=[row('a',0)];
 fitWorkforceAdvances(rows,[due('old',500)],[],[]);
 fitWorkforceAdvances(rows,[due('old',500)],[],[]);
 assert.equal(rows[0].netAmount,-500);assert.equal(rows[0].deductions,500);assert.equal(rows[0].deductionBreakdown.length,1);
});

test('historical allocations cannot deduct more than the current due amount',()=>{
 const rows=fitWorkforceAdvances([row('a',100)],[due('old',200)],[],[{workforce_id:'w',station_id:'a',advance_id:'old',amount:500}]);
 assert.equal(rows[0].deductions,200);assert.equal(rows[0].netAmount,-100);
});

test('advance plus loss deductions retain their full amounts and yield the arithmetic net',async()=>{
 const {applyWorkforceLossRecoveries}=await import('./workforce-loss-recovery.ts');
 const rows=[{...row('a',1000),grossPayment:1000}];
 applyWorkforceLossRecoveries(rows,[{worker_id:'w',recovery_key:'LOSS:one',amount:800,deduction_month:'2026-11',label:'Shipment loss'}]);
 fitWorkforceAdvances(rows,[due('old',700)],[],[]);
 assert.equal(rows[0].deductions,1500);assert.equal(rows[0].netAmount,-500);
});
