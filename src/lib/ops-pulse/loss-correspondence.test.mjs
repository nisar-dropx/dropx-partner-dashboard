import test from 'node:test';
import assert from 'node:assert/strict';
import {lossResponseState,lossCorrespondence,uniqueCorrespondence} from './loss-correspondence.ts';
const row=(stage,extra={},request=null)=>({source_status:'Recoverable - Partner miss',details:{case_status:'in_progress',extra:{current_sla_stage:stage,...extra}},request});
test('Amazon pending requires actual filing and does not convert a desk submission into filing',()=>{
 assert.equal(lossResponseState(row('NL2',{dispute_selected:'YES'})),'amazon_pending');
 assert.equal(lossResponseState(row('eDSP1',{}, {status:'submitted',source_stage:'eDSP1'})),'not_filed');
 assert.equal(lossResponseState(row('NL2',{})),'unavailable');
});
test('station response takes priority over a received reply; a reply does not mean final resolution',()=>{
 assert.equal(lossResponseState(row('eDSP2',{nl_remarks:'Provide POD',dispute_selected:'YES'})),'station_pending');
 assert.equal(lossResponseState(row('NL2',{nl_remarks:'Checking POD',dispute_selected:'YES'})),'replied');
 assert.equal(lossResponseState(row('NL2',{nl_remarks:'Old reply',dispute_selected:'YES',nl_remarks_time:'1795100000000',disputed_time:'1795593092407'})),'amazon_pending');
});
test('unknown reply, empty remarks, source timestamps and non-business formatting are handled honestly',()=>{
 assert.equal(lossResponseState(row('Completed',{})),'unavailable');
 const a=lossCorrespondence({revision:'2',partner_remarks:'POD attached',disputed_time:'1795593092407'});
 const b=lossCorrespondence({revision:'2',partner_remarks:'POD attached',disputed_time_ist:'25/11/2026, 13:21:32'});
 const c=lossCorrespondence({revision:'2',partner_remarks:'POD attached',disputed_time_ist:'2026-11-25 13:21:32'});
 assert.equal(b.partnerAt,c.partnerAt);assert.equal(a.partnerAt.slice(0,19),b.partnerAt.slice(0,19));
 assert.equal(uniqueCorrespondence([b,c,lossCorrespondence({})]).length,1);
 assert.equal(lossCorrespondence({nl_res:'Accepted',nl_remarks_by:'Reviewer'}).amazon,'Accepted');
});
