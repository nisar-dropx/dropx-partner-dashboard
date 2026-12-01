import test from 'node:test';
import assert from 'node:assert/strict';
import {auditScanFeedback,auditScanTones,auditFeedbackWithLookup,auditPaymentLabel,mergeAuditLookup} from './audit-scan-feedback.ts';
test('success requires a server-acknowledged match, including opaque station IDs',()=>{
  assert.equal(auditScanFeedback({tracking_id:'opaque-123'},[{tid:'opaque-123'}]).tone,'success');
  assert.equal(auditScanFeedback({tracking_id:'other'},[{tid:'opaque-123'}]).tone,'error');
  assert.match(auditScanFeedback({tracking_id:'other'},[]).message,/saved as extra/);
});
test('live SCC fills extra details without changing saved-as-extra result or accepting another ID',()=>{
 const scan={tid:'000123',...auditScanFeedback({tracking_id:'000123'},[])};
 const data={status:'found',trackingId:'000123',stationCode:'TEST',packageStatus:'READY_FOR_FC_RETURN',orderAmount:850,paymentMethod:'CASH',lastUpdatedTime:'2026-12-01T01:00:00Z',history:[],observedAt:'2026-12-01T02:00:00Z'};
 const enriched=auditFeedbackWithLookup(scan,data,'TEST');
 assert.equal(enriched.value,850);assert.equal(enriched.handling.code,'fc');
 assert.equal(enriched.tone,'error');assert.match(enriched.message,/saved as extra/);
 assert.equal(auditFeedbackWithLookup(scan,{...data,trackingId:'other'},'TEST'),scan);
 assert.match(auditFeedbackWithLookup(scan,{...data,stationCode:'OTHER'},'TEST').handling.label,/Wrong station/);
 assert.equal(auditPaymentLabel('cash'),'COD');assert.equal(auditPaymentLabel('PREPAY'),'Prepaid');
 assert.equal(auditPaymentLabel('pplan'),'pplan');assert.equal(auditPaymentLabel(null),'Payment type unavailable');
});
test('duplicates cannot sound successful even when they belong to the expected list',()=>{
  assert.equal(auditScanFeedback({tracking_id:'123',duplicate:true},[{tid:'123'}]).tone,'error');
});

test('opening partial SCC details retains known money and payment without reverting status',()=>{
 const old={status:'found',trackingId:'123',packageStatus:'RECEIVED',lastUpdatedTime:'2026-12-01T03:00:00Z',orderAmount:850,paymentMethod:'CASH'};
 const partial={...old,packageStatus:'READY_FOR_FC_RETURN',lastUpdatedTime:'2026-12-01T04:00:00Z',orderAmount:null,paymentMethod:null};
 const merged=mergeAuditLookup(old,partial);
 assert.equal(merged.orderAmount,850);assert.equal(merged.paymentMethod,'CASH');assert.equal(merged.packageStatus,'READY_FOR_FC_RETURN');
 assert.equal(mergeAuditLookup(merged,old).packageStatus,'READY_FOR_FC_RETURN');
 assert.equal(mergeAuditLookup(old,{...partial,orderAmount:0}).orderAmount,0);
 assert.equal(mergeAuditLookup(old,{...partial,trackingId:'456'}).orderAmount,null);
});

test('older SCC cannot roll back census status; missing value can still be filled and invalid amounts are rejected',()=>{
 const scan={tid:'123',tone:'success',message:'Matched · saved',sourceStatus:'READY_FOR_FC_RETURN',updatedAt:'2026-12-01T03:00:00Z',handling:{code:'fc'},value:null};
 const data={status:'found',trackingId:'123',packageStatus:'RECEIVED',lastUpdatedTime:'2026-12-01T01:00:00Z',orderAmount:850,paymentMethod:'CASH',history:[]};
 const filled=auditFeedbackWithLookup(scan,data,'TEST');
 assert.equal(filled.sourceStatus,'READY_FOR_FC_RETURN');assert.equal(filled.handling.code,'fc');assert.equal(filled.value,850);
 for(const amount of [NaN,Infinity,-1,'850']) assert.equal(auditFeedbackWithLookup(scan,{...data,orderAmount:amount},'TEST').value,null);
 assert.equal(auditFeedbackWithLookup(scan,{...data,orderAmount:0},'TEST').value,0);
 assert.equal(auditFeedbackWithLookup(scan,{...data,lastUpdatedTime:scan.updatedAt},'TEST').sourceStatus,'READY_FOR_FC_RETURN');
});
test('saved, rejected and queued sounds have distinct bounded patterns',()=>{
  assert.equal(new Set(Object.values(auditScanTones).map(v=>JSON.stringify(v))).size,Object.keys(auditScanTones).length);
  for(const notes of Object.values(auditScanTones)) for(const [frequency,duration,delay] of notes){
    assert.ok(frequency>=100 && frequency<=2000);
    assert.ok(duration>0 && duration<.5 && delay+duration<1);
  }
});
test('handling sounds do not confuse saving with a parcel handling exception',()=>{
  const handling={code:'fc',colour:'red',label:'Return to FC',detail:'Return area',attempts:1,checkedAt:'2026-12-01T04:00:00Z'};
  const result=auditScanFeedback({tracking_id:'opaque'},[{tid:'opaque',handling}]);
  assert.equal(result.tone,'return');
  assert.equal(result.message,'Matched · saved');
  assert.equal(result.handling.code,'fc');
  assert.equal(auditScanFeedback({tracking_id:'opaque',duplicate:true},[{tid:'opaque',handling}]).tone,'error');
  const extra=auditScanFeedback({tracking_id:'other'},[],[{tid:'123',handling}],'123');
  assert.equal(extra.tone,'error');
  assert.equal(extra.handling.code,'fc');
});
