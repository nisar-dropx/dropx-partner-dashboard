import test from 'node:test';
import assert from 'node:assert/strict';
import { redisputeRows, initialFilters, statusResults, statusSummary } from '../src/lib/ops-pulse/loss-redispute-status.ts';

const item = (state, props={}) => ({
  month:'2026-10', case_key:'A', details:{tid:'000101'}, amount:100, station_code:'KLZH',
  redispute:{workflow_status:state, enabled:!['won','lost','closed'].includes(state), tt_reference:'TT-1'}, ...props,
});
const line = {month:'2026-10',case_key:'A',employee_ref:'a',deducted:30,waived:0,in_payroll:70};
test('workflow decisions stay independent of amounts collected', () => {
  const states=['approved','filed','with_vendor','awaiting_station','awaiting_review','lost','won'];
  const rows=redisputeRows(states.map((s,i)=>item(s,{case_key:String(i)})),[]);
  assert.deepEqual(rows.map(r=>r.status), ['Ready to raise TT','Awaiting Amazon response','Awaiting Amazon response',
    'Awaiting station evidence','Awaiting review','Rejected','Approved · non-recoverable']);
  assert.equal(rows[5].recovery,'Allocation required');
  assert.equal(rows[6].outstanding,0);
  assert.equal(rows[6].recovered,0);
  assert.equal(statusSummary(rows)[0].awaiting,2);
  assert.equal(statusSummary(rows)[0].recovered,0);
});
test('one case per loss month, one entry per person, no unscoped ledger rows or identifiers', () => {
  const a=item('lost',{recovery:{allocations:[{designation:'DA'},{designation:'TL'},{designation:'DA'}]}});
  const rows=redisputeRows([a,a,item('lost',{month:'2026-11',report:'slp'}),item('lost',{case_key:'C',redispute:null})],
    [line,line,{...line,employee_ref:'b',deducted:70,full_name:'Private'},{...line,case_key:'B',deducted:987}]);
  assert.equal(rows.length,2);
  assert.equal(rows[0].tid,'000101');
  assert.equal(rows[0].recovery,'Recovered');
  assert.deepEqual(rows[0].roles,['DA','TL']);
  assert.equal(rows[0].recovered,100);
  assert.equal(rows[1].recovered,0);
  assert.doesNotMatch(JSON.stringify(rows),/Private|employee_ref|987/);
  assert.equal(statusSummary(rows)[1].collected,10000);
});
test('draft deductions, waivers and unapproved receipts are not cash recovered', () => {
  const get = (entry,props={})=>redisputeRows([item('lost',props)],[entry])[0];
  assert.equal(get(line).recovery,'Partially recovered');
  assert.equal(get(line).outstanding,70);
  assert.equal(get({...line,deducted:0,in_payroll:100}).recovered,0);
  assert.equal(get({...line,waived:70}).recovery,'Written off');
  const plan={outcome_code:'already_recovered',source_amount:100,recovery_details:{received_amount:'100'}};
  assert.equal(get(line,{recovery:{...plan,approval_status:'proposed'}}).recovered,30);
  assert.equal(get(line,{recovery:{...plan,approval_status:'approved'}}).recovered,100);
  assert.equal(redisputeRows([item('won')],[line])[0].recovery,'Review earlier deductions');
});
test('full dataset facets retain unavailable selections and respect search, OR and AND', () => {
  const rows=redisputeRows(Array.from({length:40},(_,i)=>item(i===39?'filed':'lost',{
    case_key:String(i),station_code:i===39?'AP':'KL', recovery:{allocations:[{designation:i===39?'TL':'DA'}]}
  })),[]);
  const filters={...initialFilters(['2026-10']),roles:['DA','TL'],status:['Awaiting Amazon response']};
  const found=statusResults(rows,'tt-1',filters);
  assert.equal(found.matches.length,1);
  assert.deepEqual([...found.facets.station],['AP']);
  assert.equal(found.facets.status.has('Rejected'),true);
  const empty=statusResults(rows,'AP',{...filters,roles:['DA']});
  assert.equal(empty.matches.length,0);
  assert.deepEqual([...empty.facets.roles],['DA','TL']);
  assert.equal(statusResults(rows,'none',filters).matches.length,0);
});
