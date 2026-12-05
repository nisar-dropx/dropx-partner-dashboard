import test from 'node:test';import assert from 'node:assert/strict';
import {highValueException as evaluateException,highValueHistoryRows} from './lm-high-value-exceptions.ts';
// Existing configurable three-day rules remain supported; production defaults are tested below.
const highValueException=(row,evidence,now)=>evaluateException(row,evidence,now,3);
const now=Date.parse('2026-11-14T23:00:00+05:30');
const row={stationCode:'JUGF',trackingId:'T1',shipmentValue:5000,state:'HELD',driverId:'',driverName:'',edd:'2026-11-20'};
const scan=(state,day,time='10:00')=>({state,time:`2026-11-${String(day).padStart(2,'0')}T${time}:00+05:30`,source:'JUGF',destination:'CUSTOMER_ADDRESS'});
const evidence=(history,state='HELD')=>({stationCode:'JUGF',trackingId:'T1',state,history,checkedAt:new Date(now).toISOString(),updatedAt:null,product:''});
test('TLPB 375307604535 middle-mile handover is not held stock on 5 December',()=>{
 const shipment={...row,stationCode:'TLPB',trackingId:'375307604535',shipmentValue:9490,state:'STATUS_UNVERIFIED'};
 const history=[
  {state:'INDUCTED',time:'2026-11-17T03:00:44.269Z',source:'TLPB',destination:'CUSTOMER_ADDRESS_1'},
  {state:'IN_TRANSIT',time:'2026-11-17T04:36:38.998Z',source:'TLPB',destination:'CUSTOMER_ADDRESS_1'},
  {state:'DELIVERY_REJECTED',time:'2026-11-17T08:38:18.202Z',source:'TLPB',destination:'CUSTOMER_ADDRESS_1',reasonCode:'NO_ITEMS_DELIVERED'},
  {state:'RECEIVED',time:'2026-11-17T09:55:36.224Z',source:'TLPB',destination:'MIDDLE_MILE_NODE',reasonCode:'TO_MIDDLE_MILE'}
 ];
 const proof={...evidence(history,'RECEIVED'),stationCode:'TLPB',trackingId:shipment.trackingId,updatedAt:history.at(-1).time};
 assert.equal(evaluateException(shipment,proof,Date.parse('2026-12-05T05:00:00Z')),null);
});
test('return handover resets prior attempts, but later reinduction can become stalled again',()=>{
 const old=[8,9,10].map(d=>scan('DELIVERY_FAILED',d));
 const handover={...scan('RECEIVED',11),reasonCode:'TO_MIDDLE_MILE',destination:'MIDDLE_MILE_NODE'};
 assert.equal(highValueException(row,evidence([...old,handover],'RECEIVED'),now),null);
 assert.equal(highValueException(row,evidence([...old,handover,scan('INDUCTED',14)]),now),null);
 assert.equal(highValueException(row,evidence([...old,{...handover,time:scan('RECEIVED',10,'11:00').time},scan('INDUCTED',11)]),now).kind,'stalled');
});
test('ordinary receipts and pending FC returns still alert; explicit onward transit does not',()=>{
 const inducted=scan('INDUCTED',5);
 for(const event of [scan('RECEIVED',10),{...scan('RECEIVED',10),destination:'MIDDLE_MILE_NODE'},scan('READY_FOR_FC_RETURN',10)]) {
  assert.equal(highValueException(row,evidence([inducted,event],event.state),now).kind,'stalled');
 }
 for(const state of ['IN_TRANSIT_DS_TO_FC','DEPARTED_FOR_FC','IN_TRANSIT_DS_TO_DS']) {
  assert.equal(highValueException(row,evidence([inducted,...[8,9,10].map(d=>scan('DELIVERY_FAILED',d))],state),now),null);
 }
});
test('old induction alone does not flag a shipment that is actively moving today',()=>{
 const e=evidence([scan('INDUCTED',10),scan('IN_TRANSIT',14)],'IN_TRANSIT');
 assert.equal(highValueException(row,e,now),null);
 const stalled=evidence([scan('INDUCTED',10)],'HELD');
 assert.equal(highValueException(row,stalled,now).kind,'stalled');
 assert.equal(highValueException({...row,shipmentValue:4999.99},stalled,now),null);
});
test('three distinct activity days qualify; duplicate scans do not inflate',()=>{
 const h=[scan('DELIVERY_FAILED',12),scan('DELIVERY_FAILED',13),scan('IN_TRANSIT',14)];
 assert.equal(highValueException(row,evidence(h),now).activityDays,3);
 assert.equal(highValueException(row,evidence([h[0],h[0],h[1]]),now),null);
});
test('rejected / ready for return / out on road stay open; delivered and confirmed FC return clear',()=>{
 for(const state of ['DELIVERY_REJECTED','READY_FOR_FC_RETURN','IN_TRANSIT_TO_CUSTOMER'])assert.ok(highValueException(row,evidence([scan('DELIVERY_FAILED',11),scan('DELIVERY_FAILED',12),scan('DELIVERY_FAILED',13)],state),now));
 for(const state of ['DELIVERED','CASH_AT_STATION','RETURNED_TO_FC'])assert.equal(highValueException(row,evidence([scan('DELIVERY_FAILED',11),scan('DELIVERY_FAILED',12),scan('DELIVERY_FAILED',13)],state),now),null);
});
test('unknown history, foreign station, invalid induction and ambiguous transit cannot establish three days',()=>{
 assert.equal(highValueException(row,evidence([]),now),null);
 assert.equal(highValueException(row,{...evidence([scan('INDUCTED',10)]),stationCode:'JUGD'},now),null);
 assert.equal(highValueException(row,evidence([{...scan('INDUCTED',10),source:'OTHER'}]),now),null);
 assert.equal(highValueException(row,evidence([{...scan('INDUCTED',10),reasonCode:'INDUCT_SHIPMENT_STATUS_CANNOT_BE_INDUCTED'}]),now),null);
 assert.equal(highValueException(row,evidence([12,13,14].map(d=>({...scan('IN_TRANSIT',d),destination:null}))),now),null);
});
test('verified return connection closes; a stale historical return cannot close later attempts',()=>{
 const h=[scan('INDUCTED',10),{...scan('DEPARTED',14),destination:'FULFILLMENT_CENTER'}];
 assert.equal(highValueException(row,evidence(h,'DEPARTED'),now),null);
 assert.equal(highValueException(row,evidence([...h,scan('DELIVERY_FAILED',14,'20:00')],'DELIVERY_FAILED'),now),null);
});
test('image history retains three separate attempt days despite many same-day scans',()=>{
 const rows=highValueHistoryRows([scan('DELIVERY_FAILED',11),scan('DELIVERY_FAILED',12),scan('DELIVERY_FAILED',13),...['10:10','10:11','10:12','10:13','10:14'].map(t=>scan('RECEIVED',14,t)),scan('IN_TRANSIT',14,'11:00')]);
 assert.deepEqual(rows.filter(h=>h.state==='DELIVERY_FAILED').map(h=>h.time.slice(8,10)),['13','12']);
 assert.equal(rows[0].state,'IN_TRANSIT');
 const attempted=highValueHistoryRows([scan('DELIVERY_FAILED',11),scan('DELIVERY_FAILED',12),scan('DELIVERY_FAILED',13),...['10:10','10:11','10:12','10:13','10:14'].map(t=>scan('RECEIVED',13,t))]);
 assert.equal(attempted.filter(h=>h.state==='DELIVERY_FAILED').length,3);
});

test('numbered customer destinations count as delivery activity, one day of repeated scans does not',()=>{
 const h=[11,12,13].map(d=>({...scan('IN_TRANSIT',d),destination:'CUSTOMER_ADDRESS_1'}));
 assert.equal(highValueException(row,evidence(h,'IN_TRANSIT'),now).activityDays,3);
 assert.equal(highValueException(row,evidence(h.map(x=>({...x,time:h[0].time})),'IN_TRANSIT'),now),null);
});
test('station age or first-seen dates cannot establish stalled shipment without scans',()=>{
 assert.equal(highValueException({...row,firstSeenAt:'2026-11-01T10:00:00+05:30'},evidence([]),now),null);
 assert.equal(highValueException(row,evidence([scan('INDUCTED',12)]),now),null);
});
test('stalled requires 72 hours; normal new dispatch clears idle but not repeated activity',()=>{
 assert.equal(highValueException(row,evidence([scan('INDUCTED',11,'23:01')]),now),null);
 assert.equal(highValueException(row,evidence([scan('INDUCTED',11,'23:00')]),now).idleDays,3);
 const h=[scan('INDUCTED',5),scan('DELIVERY_FAILED',8),scan('RECEIVED',14)];
 assert.equal(highValueException(row,evidence(h),now).kind,'stalled');
});
test('clear out-of-delivery-area reason is excluded but out-of-delivery-time is not',()=>{
 const h=[scan('INDUCTED',5),{...scan('DELIVERY_FAILED',8),reasonCode:'OUT_OF_DELIVERY_AREA'}];
 assert.equal(highValueException(row,evidence(h),now),null);
 for(const reasonCode of ['WRONG_NODE','WRONG_PLANNED_STATION_FC_RETURN'])assert.equal(highValueException(row,{...evidence(h),reasonCode},now),null);
 assert.equal(highValueException(row,{...evidence(h),reasonCode:'NONE'},now),null);
 assert.equal(highValueException(row,evidence(h.map(x=>({...x,reasonCode:'OUT_OF_DELIVERY_TIME'}))),now).kind,'stalled');
});
test('completed delivery resets old activity evidence and a current return handover is excluded',()=>{
 const h=[scan('DELIVERY_FAILED',8),scan('DELIVERY_FAILED',9),scan('DELIVERY_FAILED',10),scan('DELIVERED',11),scan('INDUCTED',14)];
 assert.equal(highValueException(row,evidence(h),now),null);
 assert.equal(highValueException(row,evidence([...h,{...scan('IN_TRANSIT',14),destination:'MIDDLE_MILE_NODE'}],'IN_TRANSIT'),now),null);
});


test('default five-day rule ignores shorter idle and repeated activity, includes the boundary',()=>{
 assert.equal(evaluateException(row,evidence([scan('INDUCTED',9,'23:01')]),now),null);
 assert.equal(evaluateException(row,evidence([scan('INDUCTED',9,'23:00')]),now).idleDays,5);
 assert.equal(evaluateException(row,evidence([11,12,13,14].map(d=>scan('DELIVERY_FAILED',d)),'IN_TRANSIT'),now),null);
 assert.equal(evaluateException(row,evidence([10,11,12,13,14].map(d=>scan('DELIVERY_FAILED',d)),'IN_TRANSIT'),now).activityDays,5);
});
