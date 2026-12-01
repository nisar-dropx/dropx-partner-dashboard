import test from 'node:test';
import assert from 'node:assert/strict';
import { auditShipmentHandling } from './physical-audit-handling.ts';
import { eddVerificationFromLookup } from './edd-verification.ts';
const checkedAt='2026-12-01T05:00:00Z';
const event=(state,time)=>({state,time});
const base=[event('INDUCTED','2026-11-28T03:00:00Z'),event('IN_TRANSIT','2026-11-28T05:00:00Z'),event('DELIVERY_FAILED','2026-11-28T11:00:00Z')];
function sample(history,state='RECEIVED',complete=true){
 const updatedAt=history.at(-1).time;
 const row={tid:'00123',state,kind:'expected',value:null,updatedAt,driverId:null};
 const pkg={trackingId:'00123',state,verification:eddVerificationFromLookup({packageStatus:state,lastUpdatedTime:updatedAt,history,historyComplete:complete})};
 return {row,pkg};
}
test('one distinct attempt is HFR for delivery even with future EDD',()=>{
 const {row,pkg}=sample([...base,event('RECEIVED','2026-11-29T03:00:00Z')]);
 pkg.promisedDeliveryDate='2026-12-03';
 assert.equal(auditShipmentHandling(row,pkg,checkedAt).code,'hfr');
 assert.equal(auditShipmentHandling(row,pkg,checkedAt).colour,'blue');
});
test('two distinct dispatch cycles are HCR; duplicate scans are not',()=>{
 const duplicate=sample([...base,event('DELIVERY_FAILED','2026-11-28T11:00:00Z'),event('RECEIVED','2026-11-29T03:00:00Z')]);
 assert.equal(auditShipmentHandling(duplicate.row,duplicate.pkg,checkedAt).code,'hfr');
 const ambiguous=sample([...base,event('DELIVERY_FAILED','2026-11-28T12:00:00Z'),event('RECEIVED','2026-11-29T03:00:00Z')]);
 assert.equal(auditShipmentHandling(ambiguous.row,ambiguous.pkg,checkedAt).code,'review');
 const two=sample([...base,event('RECEIVED','2026-11-29T03:00:00Z'),event('OUT_FOR_DELIVERY','2026-11-29T05:00:00Z'),event('DELIVERY_FAILED','2026-11-29T11:00:00Z'),event('RECEIVED','2026-11-30T03:00:00Z')]);
 assert.equal(auditShipmentHandling(two.row,two.pkg,checkedAt).code,'hcr');
 assert.equal(auditShipmentHandling(two.row,two.pkg,checkedAt).attempts,2);
});
test('FC, rejection, delivered and route movements override attempt cohorts',()=>{
 for(const [state,kind,code] of [['READY_FOR_FC_RETURN','expected','fc'],['DELIVERY_REJECTED','route','rejected'],['IN_TRANSIT','route','road'],['DELIVERED','expected','review']]){
  const {row,pkg}=sample([...base,event(state,'2026-11-30T03:00:00Z')],state);
  const result=auditShipmentHandling({...row,kind},pkg,checkedAt);
  assert.equal(result.code,code);assert.equal(result.colour,'red');
 }
});
test('missing, incomplete, mismatched or stale history never invents HFR or fresh parcels',()=>{
 const {row,pkg}=sample([...base,event('RECEIVED','2026-11-29T03:00:00Z')]);
 for(const candidate of [undefined,{...pkg,trackingId:'other'},{...pkg,verification:{...pkg.verification,historyComplete:false}},{...pkg,verification:{...pkg.verification,latestEventAt:'2026-11-28T11:00:00Z'}},{...pkg,verification:{...pkg.verification,state:'HELD'}}])
  assert.equal(auditShipmentHandling(row,candidate,checkedAt).code,'review');
 assert.equal(auditShipmentHandling({...row,updatedAt:null},pkg,checkedAt).code,'review');
 assert.equal(auditShipmentHandling({...row,kind:'review'},pkg,checkedAt).colour,'red');
});
test('only complete never-dispatched history produces fresh dispatch guidance',()=>{
 const {row,pkg}=sample([event('INDUCTED','2026-11-30T03:00:00Z')],'INDUCTED');
 assert.equal(auditShipmentHandling(row,pkg,checkedAt).code,'dispatch');
 assert.equal(auditShipmentHandling(row,undefined,checkedAt).code,'review');
 const returned=sample([event('INDUCTED','2026-11-28T03:00:00Z'),event('OUT_FOR_DELIVERY','2026-11-28T05:00:00Z'),event('RECEIVED','2026-11-29T03:00:00Z')]);
 assert.equal(auditShipmentHandling(returned.row,returned.pkg,checkedAt).code,'review');
});
test('customer returns, MFN and wrong-station parcels cannot become delivery instructions',()=>{
 const {row,pkg}=sample([event('INDUCTED','2026-11-30T03:00:00Z')],'INDUCTED');
 for(const shipmentType of ['ReturnPickup','MFNPickup']) {
  const result=auditShipmentHandling({...row,shipmentType},pkg,checkedAt);
  assert.equal(result.code,'return_area'); assert.equal(result.colour,'amber');
 }
 assert.equal(auditShipmentHandling({...row,state:'AT_WRONG_STATION'},pkg,checkedAt).colour,'red');
 assert.equal(auditShipmentHandling({...row,state:'Received (DS -> FC)'},undefined,checkedAt).code,'fc');
 assert.equal(auditShipmentHandling({...row,state:'RECEIVED',sourceDirection:'DS -> FC'},pkg,checkedAt).code,'fc');
});
