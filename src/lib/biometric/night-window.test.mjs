import test from "node:test";
import assert from "node:assert/strict";
import {rosterNight, closesOddNight} from "./night-window.ts";
const d="2026-12-12", t=(h,day=13)=>"2026-12-"+day+"T"+h+":00+05:30";
const file=(time,prior=[],max=600)=>rosterNight(d,"23:00","08:00",Date.parse(t(time)),prior.map(p=>Date.parse(p)),max,600);
test("late night start and morning checkout remain on shift date",()=>{
  assert.equal(file("01:36"),true);
  assert.equal(file("08:05",[t("01:36")]),true);
  assert.equal(file("07:53",[t("22:49",12)]),true);
  assert.equal(file("08:21",[t("22:51",12)]),true);
  assert.equal(file("22:56",[t("01:36"),t("08:05")]),false);
});
test("leave unclear and out-of-window scans alone",()=>{
  assert.equal(file("07:53"),false);
  assert.equal(file("08:21",[t("22:51",12)],500),false);
  assert.equal(file("12:05",[t("23:50",12)]),false);
  assert.equal(file("01:36",[],0),false);
  assert.equal(rosterNight(d,"09:00","18:00",Date.parse(t("01:36")),[],600,600),null);
});
test("extra evening scan cannot reopen completed night",()=>{
  const two=[t("22:49",12),t("22:56",12)];
  assert.equal(file("08:13",two),true);
  assert.equal(closesOddNight(d,"23:00","08:00",[...two,t("08:13")]),true);
  assert.equal(closesOddNight(d,"23:00","08:00",[...two,t("02:00")]),false);
  assert.equal(closesOddNight(d,"23:00","08:00",[t("22:49",12),t("07:00"),t("08:00")]),false);
});
import {suspectMorningReversal} from "./night-window.ts";
test("do not open duty on a reversed morning scan",()=>{
 const scan=(h,day,label)=>({punch_time:t(h,day),punch_date:t(h,day).slice(0,10),punch_label:label,calculated:true});
 const row=[scan("07:53",13,"In1"),scan("22:49",12,"Out1"),scan("08:21",12,"In1")];
 assert.equal(suspectMorningReversal(row,600),true);
 assert.equal(suspectMorningReversal(row.slice(0,2),600),false);
 assert.equal(suspectMorningReversal([row[0],row[1],scan("14:00",12,"In1")],600),false);
 assert.equal(suspectMorningReversal([row[0],scan("17:00",12,"Out1"),row[2]],600),false);
 assert.equal(closesOddNight(d,"23:00","08:00",[t("21:15",12),t("22:59",12),t("08:13")]),false);
});
