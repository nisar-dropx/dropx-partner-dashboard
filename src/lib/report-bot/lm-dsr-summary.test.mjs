import {test} from 'node:test';
import assert from 'node:assert/strict';
import {dsrSummary,dsrGrandTotal,dsrColumns,dsrReportRow,dsrReportNote} from './lm-dsr-summary.ts';
import {dsrStatusText} from '../ops-pulse/dsr-statuses.ts';
test('KGQA live regression: all 659 assignments, not 622, form the denominator',()=>{
 const row=dsrSummary('KGQA',[{total:659,delivered:528,failed:40,rejected:10,oor:44,other:37,otherStatuses:{'RECEIVED_·_OUT_OF_DELIVERY_TIME':37}}]);
 assert.equal(row.Assigned,659);assert.equal(row['DSR %'],'80.12%');assert.equal(row['Amazon: Received · out of delivery time'],37);assert.equal(row['Source retries'],0);
 assert.deepEqual(dsrColumns([row]),['Station','Assigned','Delivered','Attempted','Rejected','On road','DSR %']);
 assert.equal(dsrReportRow(row).Attempted,40);assert.equal(dsrReportRow(row).Assigned,659);
 assert.match(dsrReportNote([row]),/37 assigned shipments have no confirmed delivery attempt/);
});
test('grand total is weighted, includes actual cancelled states, and keeps source failures explicit',()=>{
 const a=dsrSummary('A',[{total:10,delivered:5,failed:1,rejected:1,oor:0,other:3,otherStatuses:{CANCELLED:2,SOURCE_PENDING:1}}]);
 const b=dsrSummary('B',[{total:90,delivered:90,failed:0,rejected:0,oor:0}]);
 const total=dsrGrandTotal([a,b]);assert.equal(total['DSR %'],'95.00%');assert.equal(total.Assigned,100);assert.equal(total['Amazon: Cancelled'],2);assert.equal(total['Source retries'],1);
});
test('legacy unresolved counts remain in denominator and are not invented as an Amazon outcome',()=>{
 const row=dsrSummary('A',[{total:10,delivered:5,failed:0,rejected:0,oor:2,other:3}]);
 assert.equal(row['DSR %'],'50.00%');assert.equal(row['Source retries'],3);assert.equal(dsrStatusText({other:3}),'Source retry: 3');
});
test('invalid source totals fail rather than publishing an impossible percentage',()=>{
 assert.throws(()=>dsrSummary('A',[{total:2,delivered:3,failed:0,rejected:0,oor:0}]),/reconcile/);
 assert.throws(()=>dsrSummary('A',[{total:2,delivered:-1,failed:0,rejected:0,oor:0}]),/Invalid/);
});
