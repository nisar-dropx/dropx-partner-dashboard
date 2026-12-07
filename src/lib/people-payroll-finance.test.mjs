import test from 'node:test';
import assert from 'node:assert/strict';
import { payrollCanProcess, payrollNextStep, payrollPersonState, payrollPaymentSummary, payrollHasPendingPeople, selectionExpected } from './people-payroll-finance.ts';
const row = { status:'approved',changed:false,runApproved:true,clearance:true,clearanceRequired:true,readyCount:15,requiresOverride:false,canOverride:false,issues:[{name:'Needs correction',reason:'Correct bank details in People'}] };
test('eligible people can be paid despite other people needing corrections',()=>{
 assert.equal(payrollCanProcess(row,true),true);
 assert.match(payrollNextStep(row,'actor'),/15 ready to pay; 1 need correction/);
 for (const change of [{changed:true},{runApproved:false},{clearance:false},{readyCount:0},{requiresOverride:true},{status:'unknown'}]) assert.equal(payrollCanProcess({...row,...change},true),false);
 assert.equal(payrollCanProcess(row,false),false);
});
test('breakdown distinguishes partial pay, processing, holds and fully paid people',()=>{
 const base={paid:0,payable:0,remaining:100,processing:0,exclusion:null};
 const people=[{...base,paid:40,payable:60,remaining:60},{...base,processing:1},{...base,paid:100,remaining:0,exclusion:'No unpaid balance'},{...base,exclusion:'Salary on hold'},{...base,exclusion:'Correct bank details in People'},{...base,exclusion:'Payment exists in an overlapping payroll'},{...base,remaining:0,exclusion:'No unpaid balance'}];
 assert.deepEqual(people.map(payrollPersonState),['ready','processing','paid','held','correction','correction','no_balance']);
 const summary=payrollPaymentSummary(people);
 assert.deepEqual(summary,{ready:1,processing:1,paid:1,held:1,correction:2,no_balance:1});
 assert.equal(payrollHasPendingPeople({amountPaise:0,paymentSummary:summary}),true);
 assert.equal(payrollHasPendingPeople({amountPaise:0,paymentSummary:payrollPaymentSummary([people[2],people[6]])}),false);
});
test('selection binds person eligibility as well as salary totals',()=>{
 assert.deepEqual(selectionExpected([{id:'r',version:2,hash:'salary',eligibilityHash:'people',readyCount:15,amountPaise:12300}]),{r:{version:2,hash:'salary',eligibilityHash:'people',readyCount:15,amountPaise:12300}});
});

