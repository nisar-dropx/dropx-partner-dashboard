import test from 'node:test';
import assert from 'node:assert/strict';
import {applyCountInclusions,countInclusionSource} from './payout-count-inclusion.ts';
import {payoutDailyCounts} from './payout-daily-counts.ts';
const line={code:'DELIVERY',label:'Delivery',componentType:'production',rate:17,count:0,amount:0};
const day={date:'2026-11-07',lines:[],baseAmount:0,workDayUnits:0,methodAmounts:[],exclusion:{reason:'Already paid ad hoc',reference:'request',production:[{code:'DELIVERY',count:75,rate:17}]}};
const entry=(count)=>({work_date:day.date,field_code:'DELIVERY',rate:17,source_key:countInclusionSource(day,line),included_units:count});
test('partial inclusion restores only chosen production and arithmetic pay; original exclusion and attendance remain',()=>{
 const result=applyCountInclusions(day,[line],[entry(25)]);
 assert.equal(result.baseAmount,425);assert.equal(result.lines[0].count,25);assert.equal(result.workDayUnits,0);
 assert.equal(result.exclusion.production[0].count,75);assert.equal(day.lines.length,0);
 assert.equal(payoutDailyCounts([result],line)[0].count,25);
 assert.deepEqual(applyCountInclusions(day,[line],[entry(25)]),result);
});
test('changed date, field, rate, exclusion request, negative, excessive and missing source cannot resurrect counts',()=>{
 for(const override of [{...entry(25),work_date:'2026-11-08'},{...entry(25),field_code:'PICKUP'},{...entry(25),rate:18},entry(-1),entry(76),entry(NaN),{...entry(25),source_key:'old'}])
  assert.equal(applyCountInclusions(day,[line],[override]).baseAmount,0);
 assert.equal(applyCountInclusions({...day,exclusion:{...day.exclusion,reference:'new'}},[line],[entry(25)]).baseAmount,0);
});
test('threshold override retains reported total and only reduces excluded units',()=>{
 const threshold={...line,count:50,reportedCount:75,thresholdDeducted:25,amount:850,thresholdPeriod:'day',thresholdMinimum:25};
 const before={...day,exclusion:undefined,lines:[threshold],baseAmount:850,methodAmounts:[{id:'method',label:'method',amount:850}]};
 const override={...entry(60),source_key:countInclusionSource(before,threshold)};
 const result=applyCountInclusions(before,[threshold],[override]);
 assert.equal(result.lines[0].count,60);assert.equal(result.lines[0].reportedCount,75);assert.equal(result.lines[0].thresholdDeducted,15);
 assert.equal(result.baseAmount,1020);assert.equal(result.methodAmounts[0].amount,1020);
});
