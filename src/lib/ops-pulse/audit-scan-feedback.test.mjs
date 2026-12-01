import test from 'node:test';
import assert from 'node:assert/strict';
import {auditScanFeedback,auditScanTones} from './audit-scan-feedback.ts';
test('success requires a server-acknowledged match, including opaque station IDs',()=>{
  assert.equal(auditScanFeedback({tracking_id:'opaque-123'},[{tid:'opaque-123'}]).tone,'success');
  assert.equal(auditScanFeedback({tracking_id:'other'},[{tid:'opaque-123'}]).tone,'error');
  assert.match(auditScanFeedback({tracking_id:'other'},[]).message,/saved as extra/);
});
test('duplicates cannot sound successful even when they belong to the expected list',()=>{
  assert.equal(auditScanFeedback({tracking_id:'123',duplicate:true},[{tid:'123'}]).tone,'error');
});
test('saved, rejected and queued sounds have distinct bounded patterns',()=>{
  assert.equal(new Set(Object.values(auditScanTones).map(v=>JSON.stringify(v))).size,3);
  for(const notes of Object.values(auditScanTones)) for(const [frequency,duration,delay] of notes){
    assert.ok(frequency>=100 && frequency<=2000);
    assert.ok(duration>0 && duration<.5 && delay+duration<1);
  }
});
