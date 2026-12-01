import test from 'node:test';
import assert from 'node:assert/strict';
import {auditCustodyEvidence,auditEvidenceMatches,reconcileAuditCustody} from './physical-audit-custody-evidence.ts';
import {auditCustodyStatus} from './physical-audit-policy.ts';
const event=(state,day,extra={})=>({state,time:`2026-11-${day}T10:00:00.000Z`,reasonCode:'NONE',source:'KGQE',destination:'CUSTOMER_ADDRESS_1',scanBy:'Associate',...extra});
const proof=(history,extra={})=>auditCustodyEvidence({stationCode:'KGQE',packageStatus:history.at(-1).state,lastUpdatedTime:history.at(-1).time,historyComplete:true,history,...extra});
const row=p=>({tid:'123456789012',kind:'route',state:p.sourceState,updatedAt:p.sourceAt,driverId:'A123',value:null});
test('four observed false RTS patterns: receipt, hold and onward transfer survive administrative OTHER failure',()=>{
 for(const history of [
  [event('IN_TRANSIT','01'),event('RECEIVED','02'),event('DELIVERY_FAILED','03',{reasonCode:'OTHER'})],
  [event('IN_TRANSIT','01'),event('DELIVERY_FAILED','02',{reasonCode:'OTP_NOT_AVAILABLE'}),event('RECEIVED','03'),event('DELIVERY_FAILED','14',{reasonCode:'OTHER'})],
  [event('IN_TRANSIT','01'),event('HELD','02',{source:'PEUA',destination:'KGQE'}),event('DELIVERY_FAILED','12',{reasonCode:'OTHER'})],
 ]) {
  const p=proof(history);assert.equal(p.state,'station');assert.equal(p.station,'KGQE');
  const fixed=reconcileAuditCustody(row(p),'KGQE',p);assert.equal(fixed.kind,'expected');assert.equal(row(p).kind,'route');
 }
 const p=proof([event('RECEIVED','06'),event('IN_TRANSIT','07',{destination:'MBOX'}),event('DELIVERY_FAILED','08',{reasonCode:'OTHER'})],{stationCode:'MBOX'});
 assert.equal(p.state,'away');assert.equal(p.station,'MBOX');
 assert.equal(auditCustodyStatus(reconcileAuditCustody(row(p),'KGQE',p),'2026-12-01T10:00:00Z').category,'review');
});
test('genuine attempts and pickups stay RTS; new dispatch replaces returned custody',()=>{
 const dispatch=event('IN_TRANSIT','01'),attempt=event('DELIVERY_FAILED','02',{reasonCode:'OTP_NOT_AVAILABLE'});
 const p=proof([dispatch,attempt]);assert.equal(p.state,'rts');
 assert.equal(auditCustodyStatus({...row(p),custody:p},'2026-12-01T10:00:00Z').category,'rts');
 assert.equal(proof([dispatch,attempt,event('RECEIVED','03'),event('IN_TRANSIT','04')]).state,'road');
 for(const s of ['PICKUP_DONE','MFN_PICKUP_DONE','IN_TRANSIT_CUSTOMER_TO_DS'])assert.equal(proof([event(s,'04',{destination:'KGQE'})]).state,'rts');
 assert.equal(proof([dispatch,event('DELIVERED','02')]).state,'delivered');
});
test('partial, stale, mismatched, ambiguous and unknown evidence never proves custody',()=>{
 const history=[event('IN_TRANSIT','01'),event('RECEIVED','02')];
 for(const extra of [{historyComplete:false},{lastUpdatedTime:'invalid'},{lastUpdatedTime:'2026-11-03T10:00:00Z'},{packageStatus:'DELIVERY_FAILED'}])assert.equal(proof(history,extra).state,'unknown');
 assert.equal(proof([...history,event('UNKNOWN','03')]).state,'unknown');
 assert.equal(proof([...history,event('DELIVERY_FAILED','03',{reasonCode:'OTP_NOT_AVAILABLE'})]).state,'unknown','a later genuine attempt without its dispatch cannot prove the previous receipt still applies');
 assert.equal(proof([event('IN_TRANSIT','02'),event('RECEIVED','02')]).state,'unknown');
 assert.equal(proof([history[0],history[1],history[1]]).state,'station');
 assert.equal(proof(history,{stationCode:'MBOX'}).state,'unknown','a contradictory current station cannot become expected stock');
 const p=proof(history),r=row(p);
 assert.equal(auditEvidenceMatches({...r,updatedAt:'2026-11-03T10:00:00Z'},p),false);
 assert.equal(reconcileAuditCustody({...r,kind:'review'},'KGQE',p).kind,'review');
 assert.equal(reconcileAuditCustody(r,'QLDA',p).kind,'route');
 assert.equal(reconcileAuditCustody({...r,updatedAt:'2026-11-03T10:00:00Z'},'KGQE',p).kind,'route');
});
test('generic failed and old transit labels do not fabricate RTS, aliases match only same event',()=>{
 for(const state of ['DELIVERY_FAILED','UNDELIVERABLE','IN_TRANSIT','DEPARTED','DELIVERY_REJECTED'])assert.equal(auditCustodyStatus({kind:'route',state,updatedAt:'2026-11-01T10:00:00Z'},'2026-12-01T10:00:00Z').category,'review');
 const p=proof([event('IN_TRANSIT','01'),event('DELIVERY_FAILED','02',{reasonCode:'OTP_NOT_AVAILABLE'})]);
 assert.equal(auditEvidenceMatches({...row(p),state:'UNDELIVERABLE'},p),true);
 assert.equal(auditEvidenceMatches({...row(p),state:'RECEIVED'},p),false);
});

test('fresh source-confirmed customer direction identifies road without a history request',()=>{
 const item={kind:'route',state:'IN_TRANSIT',sourceDirection:'DS -> Customer',updatedAt:'2026-12-01T05:00:00Z'};
 assert.equal(auditCustodyStatus(item,'2026-12-01T10:00:00Z').category,'road');
 assert.equal(auditCustodyStatus(item,'2026-12-02T10:00:00Z').category,'review');
 assert.equal(auditCustodyStatus({...item,sourceDirection:null},'2026-12-01T10:00:00Z').category,'review');
});
