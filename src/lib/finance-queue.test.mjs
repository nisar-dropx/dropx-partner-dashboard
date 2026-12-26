import {test} from "node:test";
import assert from "node:assert/strict";
import {financeQueue,selectedForApproval} from "./finance-queue.ts";
const row={id:"a",can_bank_export:true,review:{token:"1",approved:false,block:null,canApprove:true,teamLeadMatch:true}};
test("only current eligible approvals go into my queue, including TL warnings",()=>{
 assert.equal(financeQueue(row,"approved",true),"mine");
 for (const alt of [{review:undefined},{can_bank_export:false},{review:{...row.review,canApprove:false}},{review:{...row.review,block:"DA"}}])
   assert.equal(financeQueue({...row,...alt},"approved",true),"other");
 assert.equal(financeQueue(row,"approved",false),"other");
 assert.equal(financeQueue(row,"partial payment",true),"other");
 assert.equal(financeQueue(row,"processing",true),"processing");
 assert.equal(financeQueue(row,"processed",true),"history");
 assert.equal(financeQueue({...row,review:{...row.review,approved:true}},"approved",true),"ready");
});
test("no stale or hidden selection can go into a batch",()=>{
 assert.deepEqual(selectedForApproval([row,{...row,id:"b"}],{a:"1",b:"old",c:"1"}),[row]);
 assert.deepEqual(selectedForApproval([],{a:"1"}),[]);
});
