import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import * as reads from "./worked-id-read.ts";

function load(name) {
  const mod={exports:{}};
  new Function("exports","require",ts.transpileModule(readFileSync(new URL("./"+name+".ts",import.meta.url),"utf8"),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
  }).outputText)(mod.exports, id=>{assert.equal(id,"./worked-id-read"); return reads;});
  return mod.exports;
}
const {loadWorkedIdCaseHistory:history}=load("worked-id-case-history");
const {directPayChanges}=load("mapping-record-actors");
const x="aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",y="bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const w="cccccccc-cccc-cccc-cccc-cccccccccccc", period={from:"2026-12-01",to:"2026-12-31"};
const date="2026-12-01",time="2026-12-02T00:22:40Z",later="2026-12-03T03:10:00Z";
const state={station_id:x,workforce_id:w,work_date:date,decision:"confirmed_work",version:1,reason:"Checked",sensitive:"raw"};
const change={id:"a",created_at:time,actor_id:"a",after_state:state};
function db(extra={},fail) {
  const tables={stations:[{id:x,station_code:"A"},{id:y,station_code:"B"}],profiles:[{id:"a",full_name:"Reviewer"}],...extra};
  return {from(name) {
    let data=(tables[name]||[]).map(r=>({company_id:"org",...r}));
    const filter=(k,fn)=>{data=data.filter(r=>fn(k.split("->>").reduce((v,p)=>v?.[p],r)));return q;};
    const q={
      select(){return q},order(){return q},eq(k,n){return filter(k,v=>v===n)},in(k,ids){return filter(k,v=>ids.includes(v))},
      gte(k,n){return filter(k,v=>v>=n)},lte(k,n){return filter(k,v=>v<=n)},
      contains(k,needle){return filter(k,v=>v?.shares?.some(s=>s.owner_workforce_id===needle.shares[0].owner_workforce_id))},
      range(a,b){return {data:data.slice(a,b+1),error:name===fail?{message:"private database error"}:null}},
    };return q;
  }};
}
const get=(data,params={dates:date},scope=[x])=>history(data,"org",scope,x,w,period,new URLSearchParams(params));

test("creation and reopening are kept once per event, newest first, with only selected dates and permitted stations",async()=>{
  const {rows}=await get(db({workforce_worked_id_events:[
    change,{...change,id:"b",actor_id:"removed-user",created_at:later,before_state:state,
      after_state:{...state,version:2,decision:"reopened",reason:"Correct the date"}},
    {...change,id:"c",company_id:"other"},{...change,id:"d",after_state:{...state,station_id:y}},
    {...change,id:"e",after_state:{...state,work_date:"2026-12-02"}},
  ]}),{dates:date+","+date+",2026-12-03"});
  assert.equal(rows.length,2);
  assert.equal(rows[0].action,"Reopened for review");
  assert.match(rows[0].actor,/unavailable/);
  assert.deepEqual(rows[0].details,["Previously · Work confirmed"]);
  assert.equal(rows[0].note,"Correct the date");
  assert.equal(rows[1].actor,"Reviewer");
  assert.equal(rows[1].at,time);
  assert.doesNotMatch(JSON.stringify(rows),/raw|actor_id|workforce_id|removed-user/);
});

test("an ID owner can see a split and reversal without the other associate's notes or restricted ID",async()=>{
  const shared={...state,decision:"worked",workforce_id:"other",reason:"private",shares:[
    {owner_workforce_id:w,source_shipment_id:"s",quantities:{total_delivery:15},owner_worked:true},
    {owner_workforce_id:"other",source_shipment_id:"t",quantities:{total_delivery:212}},
  ]};
  const {rows}=await get(db({cps_shipment_daily:[{id:"s",station_code:"B",provider_employee_id:"hidden-id"}],
    workforce_worked_id_events:[{...change,after_state:shared},{...change,id:"b",before_state:shared,created_at:later,
      after_state:{...shared,shares:[],decision:"reopened"}}]}));
  assert.equal(rows.length,2);
  assert.equal(rows[0].action,"ID allocation removed");
  assert.match(rows[1].details.join(),/15 deliveries/);
  assert.doesNotMatch(JSON.stringify(rows),/private|212|hidden-id/);
});

test("period boundaries come from the scoped upload and include dated edits across months", async()=>{
  const data=db({workforce_payout_attendance_values:[{id:y,workforce_id:w,station_id:x,effective_from:"2026-11-29",
    effective_to:date,created_at:time,created_by:"a",updated_at:later,updated_by:null,quantity:2,attendance_basis:"days"}],
    workforce_worked_id_events:[{...change,after_state:{...state,work_date:"2026-11-30",attendance_adjustments:[{delta:1}]}}]});
  const {rows}=await get(data,{periodId:y});
  assert.equal(rows.length,3);
  assert.equal(rows[0].actor,"User not recorded");
  assert.ok(rows.some(r=>r.details.includes("Uploaded attendance · +1 day")));
  await assert.rejects(get(data,{periodId:x}),/changed/);
});

test("training and station moves respect access to both locations",async()=>{
  const data=db({workforce_buddy_training_events:[{...change,action:"approve_training",after_state:{...state,decision_note:"Verified"}}],
    workforce_joining_events:[{...change,workforce_id:w,event_code:"provider_mapping_location_moved",
      details:{previous_station_id:y,new_station_id:x,effective_from:date}}]});
  assert.deepEqual((await get(data)).rows.map(r=>r.action),["Buddy training approved"]);
  assert.equal((await get(data,{dates:date},[x,y])).rows.length,2);
});
test("invalid dates, out-of-scope locations and failures never look like empty history", async()=>{
  for(const dates of ["","2026-12-00","2026-12-32","2026-11-21"]) await assert.rejects(get(db(),{dates}),/dates/);
  await assert.rejects(get(db(),{dates:date},[y]),/Invalid/);
  await assert.rejects(get(db({},"workforce_worked_id_events")),/History could not/);
  assert.deepEqual(await get(db()),{rows:[]});
});
test("direct pay keeps creator and updater attribution separate",()=>{
  const events=directPayChanges({id:x,created_at:time,created_by:"one",updated_at:later,updated_by:"two"},id=>id);
  assert.deepEqual(events.map(e=>e.actor),["two","one"]);
});
