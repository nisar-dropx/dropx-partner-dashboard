import test from 'node:test';
import assert from 'node:assert/strict';
import { workedIdRequest } from './worked-id-request.ts';
const request = (response, init = {}) => workedIdRequest('/review', init, async () => response);
test('upstream HTML, malformed JSON and incomplete data are actionable errors, never empty cases', async () => {
  for (const response of [new Response('<html>error</html>', {status:502}), new Response('{}'), new Response('null')])
    await assert.rejects(request(response), /retry/i);
});
test('access and business validation remain distinct', async () => {
  await assert.rejects(request(new Response('', {status:403})), /session expired or access changed/i);
  await assert.rejects(request(Response.json({error:'Mapping locked for this payout month.'}, {status:400})), /Mapping locked/);
});
test('lost save response is explicitly uncertain and never automatically retried', async () => {
  let calls=0;
  await assert.rejects(workedIdRequest('/review', {method:'POST'}, async () => { calls++;throw Error('network'); }), /check Final updates before retrying/);
  assert.equal(calls,1);
  await assert.rejects(request(new Response('timeout', {status:504}), {method:'POST'}), /could not be confirmed/);
});
test('valid empty reports and committed saves with refresh warnings are successful', async () => {
  assert.deepEqual(await request(Response.json({rows:[]})), {rows:[]});
  assert.equal((await request(Response.json({review:{},message:'Saved. Refresh pending.'}), {method:'POST'})).message, 'Saved. Refresh pending.');
});

test('bulk performer evidence requires complete dated results', async()=>{
 const day={date:'2026-11-20',ownerId:'owner',candidates:[],sources:[]};
 assert.deepEqual((await request(Response.json({days:[day]}))).days,[day]);
 for(const days of [[],[{}],[day,{date:'2026-11-21'}]])await assert.rejects(request(Response.json({days})),/incomplete/);
});
test('superseded reads propagate cancellation to the fetch',async()=>{
 const controller=new AbortController();controller.abort();
 await assert.rejects(workedIdRequest('/review',{signal:controller.signal},async(_url,init)=>{assert.equal(init.signal.aborted,true);throw Error('aborted');}),/retry/);
});

test('all server-error write responses preserve uncertainty; no automatic second save',async()=>{
 for(const status of [500,502,503,504]){
  let calls=0;await assert.rejects(workedIdRequest('/review',{method:'POST'},async()=>{calls++;return Response.json({error:'Internal failure'},{status})}),/check Final updates before retrying/);
  assert.equal(calls,1);
 }
 for(const body of ['{}','null','{"review":null}','<html>timeout</html>'])
  await assert.rejects(request(new Response(body),{method:'POST'}),/save response could not be confirmed/);
});
