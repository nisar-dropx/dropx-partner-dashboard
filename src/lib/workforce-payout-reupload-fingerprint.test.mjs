import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveRevokedPayoutFingerprint } from './workforce-payout-reupload-fingerprint.ts';
test('new and active workbooks retain the same fingerprint', async () => {
  assert.equal(await resolveRevokedPayoutFingerprint('abc',async()=>null),'abc');
  assert.equal(await resolveRevokedPayoutFingerprint('abc',async()=>({id:'1',revoked:false})),'abc');
});
test('revoked workbook can be reuploaded and active retries stay idempotent',async()=>{
  const find=async hash=>hash==='abc'?{id:'1',revoked:true}:null;
  const next=await resolveRevokedPayoutFingerprint('abc',find);
  assert.notEqual(next,'abc'); assert.equal(await resolveRevokedPayoutFingerprint('abc',find),next);
  assert.equal(await resolveRevokedPayoutFingerprint('abc',async hash=>hash==='abc'?{id:'1',revoked:true}:{id:'2',revoked:false}),next);
  assert.notEqual(await resolveRevokedPayoutFingerprint('abc',async hash=>hash==='abc'?{id:'1',revoked:true}:hash===next?{id:'2',revoked:true}:null),next);
});
test('failed fingerprint lookup cannot bypass duplicate protection',async()=>{
  await assert.rejects(resolveRevokedPayoutFingerprint('abc',async()=>{throw new Error('Database unavailable')}),/Database unavailable/);
});
