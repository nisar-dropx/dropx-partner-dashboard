import test from 'node:test';
import assert from 'node:assert/strict';
import {saveAuditScanBatch} from './audit-scan-batch.ts';
import {sealAuditPreflight,openAuditPreflight} from './audit-preflight-ticket.ts';
test('batch preserves event identity, bounded concurrency and partial failures for safe retry',async()=>{
 const tasks=Array.from({length:20},(_,i)=>({eventId:String(i)}));
 let active=0,peak=0;
 const rows=await saveAuditScanBatch(tasks,async task=>{
  active++;peak=Math.max(peak,active);await new Promise(r=>setTimeout(r,2));active--;
  if(task.eventId==='5')throw Error('temporary error');return {id:task.eventId};
 });
 assert.equal(peak,4);assert.equal(rows.filter(r=>r.event).length,19);assert.equal(rows[5].error,'temporary error');
 assert.deepEqual(rows.map(r=>r.eventId),tasks.map(t=>t.eventId));
 await assert.rejects(saveAuditScanBatch([...tasks,...tasks],async()=>{}),/Invalid/);
 await assert.rejects(saveAuditScanBatch([],async()=>{}),/Invalid/);
});
test('readiness receipt reuses only the same users fresh station capture and hides tracking IDs',()=>{
 const now=Date.parse('2026-12-01T10:00:00Z'),scope={company:'c',actor:'u',location:'l',station:'TEST'},secret='test-secret';
 const capture={station:'TEST',complete:true,statuses:['Received'],startedAt:new Date(now-1000).toISOString(),capturedAt:new Date(now).toISOString(),rows:[{tid:'375123456789',state:'RECEIVED',kind:'expected',value:100,updatedAt:null,driverId:null}]};
 const token=sealAuditPreflight(capture,scope,secret,now);
 assert.ok(token);assert.equal(Buffer.from(token,'base64url').includes(Buffer.from('375123456789')),false);
 assert.deepEqual(openAuditPreflight(token,scope,secret,now+5000),capture);
 for(const field of ['company','actor','location','station'])assert.equal(openAuditPreflight(token,{...scope,[field]:'other'},secret,now),null);
 assert.equal(openAuditPreflight(token,scope,'wrong-secret',now),null);
 assert.equal(openAuditPreflight(token,scope,secret,now+90001),null);
 assert.equal(openAuditPreflight(token.slice(0,-10)+'tampered',scope,secret,now),null);
 assert.equal(openAuditPreflight('bad',scope,secret,now),null);
});
