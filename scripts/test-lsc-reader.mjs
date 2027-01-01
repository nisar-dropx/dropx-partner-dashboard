import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import ExcelJS from "exceljs";
import { readShipmentFile, reconcile } from "../src/lib/ops-pulse/lsc-evidence.ts";
const book=new ExcelJS.Workbook();
const s=book.addWorksheet("Sheet1");
s.addRow(["Tracking Id:","Station Code:","Loss Month:","Reason for re-dispute"]);
const ids=["630000000001","630000000002","630000000003"];
ids.forEach((id,i)=>s.addRow([id,"TEST",new Date("2026-10-26"),"Recoverable"]).hidden=i===2);
const rows=await readShipmentFile(Buffer.from(await book.xlsx.writeBuffer()));
assert.equal(rows.length,3);
const mixed="Amazon response\nDec 29, 2026\n"+ids[0]+" - Recoverable – Different design product processed during RTS phase\n"+ids[1]+" - Non-Recoverable\n"+ids[2]+" - Recoverable - no footage\nDSP commented\nDec 27, 2026\n"+ids[1]+" - Recoverable";
const test=(body,list=rows)=>reconcile("TEST",list,body,true).rows;
const result=test(mixed);
assert.equal(result[0].matches[0].outcome,"lost");
assert.match(result[0].matches[0].reason,/Different design/);
assert.deepEqual(result[0].holds,[]);
assert.equal(result[1].matches.length,1);
assert.equal(result[1].matches[0].outcome,"won");
assert.ok(result[2].holds.includes("hidden"));
assert.ok(test(mixed,[...rows,...rows])[0].holds.includes("duplicate"));
assert.ok(test(mixed+"\n"+mixed)[0].holds.includes("multiple-responses"));
for(const body of ["All are recoverable","INR 3,000 recoverable","Please provide CCTV footage",ids[0]+" - Recoverable - if the footage isn't received","Resolved",ids[0]+" - Recoverable - Please provide proof"]){
 assert.ok(test("Amazon response\nDec 31, 2026\n"+body)[0].holds.length);
}
assert.ok(test("DSP commented\nDec 31, 2026\n"+ids[0]+" - Recoverable - no footage")[0].holds.length);
const quoted="Amazon response\nDec 17, 2026\nWe documented it as case number 12345678\n"+ids[0]+" - Non-Recoverable";
assert.equal(test(quoted)[0].matches.length,0);
assert.ok(test(mixed+"\nCase reopened\nDec 30, 2026")[0].holds.includes("refile-or-reopen"));
assert.ok(test(mixed+"\nAmazon replied\nDec 30, 2026\nUnder review")[0].holds.includes("check-comment"));
for(const day of ["29 December 2026","Dec 29, 2026","29 Dec 2026"]){
  const reply=mixed.replace("Dec 29, 2026",day).replaceAll("\n","\r\n\r\n");
  assert.deepEqual(test(reply),result);
  assert.equal(test(reply)[0].matches[0].date,"2026-12-29");
}
for(const day of ["29 February 2026","Feb 29, 2026","31 Apr 2026","00 January 2026","Dec 29, 2026 09:00","???"]){
  const [record]=test(mixed.replace("Dec 29, 2026",day));
  assert.ok(record.holds.includes("check-date"));
  assert.equal(record.matches.length,0);
}
for(const [body,reason] of [["Please raise a separate for the TID","refile-or-reopen"],["CCTV link is inaccessible.","evidence-request"]]){
  const answer="Amazon response\n29 December 2026\n"+body;
  assert.ok(test(answer)[0].holds.includes(reason));
  assert.ok(test(answer+"\n"+mixed)[0].holds.includes(reason));
}
s.getCell("A2").value={text:ids[0],hyperlink:"https://example.org/"+ids[0]};
assert.equal((await readShipmentFile(Buffer.from(await book.xlsx.writeBuffer())))[0].tid,ids[0]);
s.getCell("A2").value={text:ids[0],hyperlink:"https://example.org/"+ids[1]};
await assert.rejects(readShipmentFile(Buffer.from(await book.xlsx.writeBuffer())),/conflicting-link/);
s.getCell("A2").value={formula:"1+1",result:630000000001};
await assert.rejects(readShipmentFile(Buffer.from(await book.xlsx.writeBuffer())));
const db=new PGlite();
await db.exec("create role anon;create role authenticated;create role service_role;");
const sql=readFileSync("supabase/migrations/20261231170231_lsc_redispute_observations.sql","utf8");
await db.exec(sql);await db.exec(sql);
const insert="insert into nl_lsc_runs(company_id,slot,state) values('00000000-0000-0000-0000-000000000001','test','reading')";
await db.exec(insert);await assert.rejects(db.exec(insert));
await db.exec("set role authenticated");
await assert.rejects(db.exec("select * from nl_lsc_observations"));
await db.close();
console.log("Pass: workbooks, mixed decisions, holds, migration replay, access and slot lock");
