import test from "node:test";
import assert from "node:assert/strict";
import { attendanceDays, dateOffset, validRange } from "./direct-pay-attendance.ts";

const day = "2026-12-05";
const options = {from: day, to: day, joined: null, lastDay: null, personId: "a", allowed: new Set(["s"])};
const row = {punch_date: day, location_id:"s", status:"P", in_time:"2026-12-05T14:30:00Z",
  out_time:"2026-12-06T00:00:00Z", work_minutes: 570, enrolment_id:"000077", workforce_id:"a"};
const helper = {...row, workforce_id:null, worker_type:"individual_contract"};
const owner = {enrolment_id:"77",profile_type:"worker",account_id:"a",effective_from:day,effective_to:day};
const first = (rows, opts={}) => attendanceDays({...options,rows,...opts})[0];

test("range endpoints inclusive, leap dates and last seven calendar days", () => {
  assert.equal(dateOffset("2024-03-01",-6),"2024-02-24");
  assert.ok(validRange("2024-01-01","2024-12-31",day));
  for (const [a,b] of [["2023-02-29",day],[day,"2026-12-06"],[day,"2026-12-01"],["2024-01-01",day],["",day]])
    assert.equal(validRange(a,b,day),false);
});
test("each day is shown newest first and missing days stay distinct from absence", () => {
  const days = attendanceDays({...options,from:"2026-12-01",joined:"2026-12-02",rows:[
    {...row,punch_date:"2026-12-02",status:"A",in_time:null,out_time:null},
    {...row,punch_date:"2026-12-04",out_time:null}, row
  ]});
  assert.deepEqual(days.map(d=>d.status),["Present","Present","No record","Absent","Before joining"]);
  assert.equal(days[0].punchOut,row.out_time);
  assert.equal(days[1].punchOut,null);
  assert.deepEqual(Object.keys(days[0]),["date","status","punchIn","punchOut"]);
});
test("prefer the same daily evidence as direct pay, without joining punches across records", () => {
  assert.equal(first([{...row,work_minutes:20,out_time:null},row]).punchOut,row.out_time);
  assert.equal(first([{...row,status:"HD"}]).status,"Half day");
  assert.equal(first([{...row,status:"A"}]).status,"Review");
});
test("location scope covers base and both punch sites even for a matched identity", () => {
  for (const extra of [{location_id:null},{location_id:"other"},{punch_in_location_id:"other"},{punch_out_location_id:"other"},{workforce_id:"other"}])
    assert.equal(first([{...row,...extra}]).punchIn,null);
});
test("helper uses unique dated owner even with padded IDs and reassignment", () => {
  const other = {...owner,account_id:"b"};
  assert.equal(first([helper],{helperOwners:[owner,{...other,effective_to:"2026-12-04"}]}).punchIn,row.in_time);
  assert.equal(first([helper],{helperOwners:[other]}).status,"No record");
  assert.equal(first([helper],{helperOwners:[owner,other]}).status,"Check ID");
  assert.equal(first([helper],{helperOwners:[owner,other]}).punchIn,null);
  assert.equal(first([row],{helperOwners:[owner]}).punchIn,null);
});
