import assert from 'node:assert/strict';
import test from 'node:test';
import {resolvePayoutRelativeActions} from './workforce-payout-relative-actions.ts';
const input=(type,field,value,action='ADDITION')=>({rowNumber:2,action,workforceId:'w',locationId:'s',dropxId:'D1',inputType:type,fieldCode:field,effectiveFrom:'2026-10-01',effectiveTo:'2026-10-30',numericValue:value,additionalPaymentFieldId:'bonus'});
const row={reviewSubjectId:'w',locationId:'s',paymentDetailsAvailable:true,status:'Ready for review',dailyBreakdown:Array.from({length:20},(_,i)=>({date:'2026-10-'+String(i+1).padStart(2,'0'),workDayUnits:1,lines:[{code:'RATE',rate:500,count:1,schedule:'per_day'}]})),additionalPaymentBreakdown:[{fieldId:'bonus',inputValue:5,rateValue:20}],deductionBreakdown:[{code:'FINE',amount:100}]};
test('addition and reduction use calculated biometric workdays and preserve the source',()=>{
 const before=JSON.stringify(row);
 assert.equal(resolvePayoutRelativeActions([input('ATTENDANCE','WORK_DAYS',3)],[row]).rows[0].numericValue,23);
 const result=resolvePayoutRelativeActions([input('ATTENDANCE','WORK_DAYS',3,'REDUCTION')],[row]);
 assert.equal(result.rows[0].numericValue,17);assert.equal(result.rows[0].previousValue,20);assert.equal(result.rows[0].enteredValue,3);assert.equal(result.rows[0].requestedAction,'REDUCTION');assert.equal(result.rows[0].action,'UPSERT');assert.equal(JSON.stringify(row),before);
});
test('empty fields and missing payout rows start at zero for Addition',()=>{
 for(const i of [input('ADDITIONAL_PAYMENT','NEW',500),input('DEDUCTION','NEW',50),input('PRODUCTION_UNITS','NEW',5),input('PAYMENT_FIELD_VALUE','NEW',10),input('ATTENDANCE','WORK_DAYS',2)]) {
  const result=resolvePayoutRelativeActions([i],[]);assert.deepEqual(result.issues,[]);assert.equal(result.rows[0].numericValue,i.numericValue);assert.equal(result.rows[0].previousValue,0);
 }
 assert.match(resolvePayoutRelativeActions([input('DEDUCTION','NEW',1,'REDUCTION')],[]).issues[0].message,/cannot exceed/);
});
test('rejects negative and excessive attendance results and ambiguous dated rates',()=>{
 assert.match(resolvePayoutRelativeActions([input('ATTENDANCE','WORK_DAYS',21,'REDUCTION')],[row]).issues[0].message,/cannot exceed/);
 assert.match(resolvePayoutRelativeActions([input('ATTENDANCE','WORK_DAYS',11)],[row]).issues[0].message,/exceeds/);
 const varied={...row,dailyBreakdown:[...row.dailyBreakdown,{date:'2026-10-21',workDayUnits:1,lines:[{code:'RATE',rate:600}]}]};
 assert.match(resolvePayoutRelativeActions([input('PAYMENT_FIELD_VALUE','RATE',2)],[varied]).issues[0].message,/changing rates/);
});
test('units-times-rate changes units and preserves current rate unless supplied',()=>{
 const result=resolvePayoutRelativeActions([input('ADDITIONAL_PAYMENT','BONUS',2)],[row]).rows[0];
 assert.equal(result.numericValue,7);assert.equal(result.rateValue,20);
 assert.equal(resolvePayoutRelativeActions([{...input('ADDITIONAL_PAYMENT','BONUS',2),rateValue:30}],[row]).rows[0].rateValue,30);
 assert.equal(resolvePayoutRelativeActions([input('DEDUCTION','FINE',25,'REDUCTION')],[row]).rows[0].numericValue,75);
});
test('production adjusts reported units, not threshold-reduced payable units; hours are counted once per day',()=>{
 const r={...row,dailyBreakdown:[{date:'2026-10-01',workDayUnits:1,lines:[{code:'DELIVERY',reportedCount:30,count:20},{code:'HOUR1',count:8,schedule:'per_hour'},{code:'HOUR2',count:8,schedule:'per_hour'}]}]};
 assert.equal(resolvePayoutRelativeActions([input('PRODUCTION_UNITS','DELIVERY',5)],[r]).rows[0].numericValue,35);
 assert.equal(resolvePayoutRelativeActions([input('ATTENDANCE','WORK_HOURS',2)],[r]).rows[0].numericValue,10);
});
