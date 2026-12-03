import test from 'node:test';import assert from 'node:assert/strict';
import {readWorkedIdRows,workedIdReadBatches} from './worked-id-read.ts';
test('paged reads preserve every row and ordering with bounded concurrency',async()=>{
 let active=0,maximum=0,calls=0;
 const data=Array.from({length:2251},(_,i)=>({id:i}));
 const result=await readWorkedIdRows(()=>({async range(a,b){calls++;active++;maximum=Math.max(maximum,active);await new Promise(r=>setTimeout(r,1));active--;return {data:data.slice(a,b+1),error:null};}}));
 assert.deepEqual(result.data,data);assert.equal(result.error,null);assert.equal(maximum,3);assert.ok(calls<=7);
});
test('failed middle page cannot return a partial success',async()=>{
 const result=await readWorkedIdRows(()=>({async range(a){return a===1000?{data:null,error:{message:'Unavailable'}}:{data:Array.from({length:a<1500?500:0},(_,i)=>a+i),error:null};}}));
 assert.equal(result.data,null);assert.equal(result.error.message,'Unavailable');
});
test('short first page needs just one query and chunks never exceed four simultaneous reads',async()=>{
 let calls=0;await readWorkedIdRows(()=>({async range(){calls++;return {data:[],error:null}}}));assert.equal(calls,1);
 let active=0,max=0;const result=await workedIdReadBatches(Array.from({length:23},(_,i)=>i),2,async b=>{active++;max=Math.max(max,active);await new Promise(r=>setTimeout(r,1));active--;return b;});
 assert.equal(max,4);assert.deepEqual(result.flat(),Array.from({length:23},(_,i)=>i));
});
