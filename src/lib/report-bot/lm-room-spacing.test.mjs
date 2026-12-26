import test from 'node:test';
import assert from 'node:assert/strict';
import {recordPriorityPost, deliverRoomReminder, isWarRoom, ROOM_GAP, RoomBusy} from './lm-room-spacing.ts';
import {dispatchSlotDue} from './lm-dispatch-window.ts';

const room={company:'DropX',location:'mapped-station',group:'shared',day:'2026-12-25'};
function fixture(){
 const rows=new Map(),sent=[];
 let now=Date.parse(room.day+'T16:00:00+05:30');
 const key=r=>[r.company_id,r.location_id,r.business_date,r.cache_key].join('|');
 const db={from(name){
   assert.equal(name,'report_bot_cod_route_cache');
   const checks=[];let write=null,create=null;
   return {
     select(){return this},order(){return this},limit(){return this},
     match(scope){checks.push(row=>Object.entries(scope).every(([k,v])=>row[k]===v));return this},
     in(k,values){checks.push(row=>values.includes(row[k]));return this},
     gt(k,v){checks.push(row=>row[k]>v);return this},
     lte(k,v){checks.push(row=>row[k]<=v);return this},
     eq(k,v){assert.equal(k,'payload->>token');checks.push(row=>row.payload.token===v);return this},
     update(values){write=values;return this},
     upsert(row,options){if(!options.ignoreDuplicates){rows.set(key(row),row);return {error:null}}assert.equal(options.ignoreDuplicates,true);create=row;return this},
     async maybeSingle(){
       if(create){
         if(rows.has(key(create)))return {data:null};
         rows.set(key(create),create);return {data:create};
       }
       const data=[...rows.values()].find(row=>checks.every(check=>check(row)))??null;
       if(data&&write)Object.assign(data,write);
       return {data};
     },
     async single(){const result=await this.maybeSingle();assert.ok(result.data);return result},
   }
 }};
 const run=(category,r=room,post=async()=>{sent.push(category)})=>deliverRoomReminder(db,r,category,post,()=>now);
 return {run,sent,rows,priority:()=>recordPriorityPost(db,room,'closing',()=>now),tick:ms=>now+=ms};
}
test('one group-wide winner across jobs on both new and expired rows',async()=>{
 const f=fixture();
 for(let i=1;i<=2;i++){
   const result=await Promise.allSettled(['edd','scrub','bank','closing','slip'].map(c=>f.run(c)));
   assert.equal(result.filter(r=>r.status==='fulfilled').length,1);
   assert.equal(result.filter(r=>r.reason instanceof RoomBusy).length,4);
   assert.equal(f.sent.length,i);
   f.tick(ROOM_GAP-1);
   await assert.rejects(f.run('slip'),RoomBusy);
   f.tick(1);
 }
});
test('gap starts on successful delivery and stays isolated across groups and companies',async()=>{
 const f=fixture();
 await f.run('bank',room,async()=>f.tick(30000));
 await f.run('bank',{...room,group:'another room'});
 await f.run('edd',{...room,company:'other'});
 f.tick(ROOM_GAP-1000);
 await assert.rejects(f.run('closing'),RoomBusy);
 f.tick(1000);
 await f.run('closing');
 assert.deepEqual(f.sent,['bank','edd','closing']);
});
test('failed post leaves a short retry lease and does not count as delivered',async()=>{
 const f=fixture();
 await assert.rejects(f.run('bank',room,async()=>{throw Error('offline')}),/offline/);
 await assert.rejects(f.run('scrub'),RoomBusy);
 f.tick(120000);await f.run('bank');assert.deepEqual(f.sent,['bank']);
});
test('crossing IST midnight cannot reset spacing',async()=>{
 const f=fixture();f.tick(470*60000);await f.run('closing');
 f.tick(12*60000);await assert.rejects(f.run('closing',{...room,day:'2026-12-26'}),RoomBusy);
});
test('only LM War Room EDD gets extra recovery time and never overlaps next slot',()=>{
 for(const name of ['KTUB: War room','GDRD & XAPH : War room','RPRN WARROOM','JUGD, JUGF ,SPBE: War room'])assert.ok(isWarRoom(name));
 for(const name of ['OD Ops: DropX','Internal (LM): KL team',null])assert.equal(isWarRoom(name),false);
 const at=Date.parse(room.day+'T16:31:00+05:30');
 assert.equal(dispatchSlotDue(room.day,'16:00',['16:00'],'edd',at,true),true);
 assert.equal(dispatchSlotDue(room.day,'16:00',['16:00'],'edd',at,false),false);
 assert.equal(dispatchSlotDue(room.day,'16:00',['16:00','16:30'],'edd',at,true),false);
});

test('urgent posts extend quiet time without overwriting another lease or delaying another urgent alert',async()=>{
 const f=fixture();
 await f.run('edd');
 f.tick(20*60000);await f.priority();
 f.tick(5*60000);await f.priority();
 assert.equal(f.rows.size,2);
 f.tick(10*60000);await assert.rejects(f.run('bank'),RoomBusy);
 await f.run('bank',{...room,group:'other'});
 f.tick(20*60000);await f.run('bank');
 assert.deepEqual(f.sent,['edd','bank','bank']);
});
