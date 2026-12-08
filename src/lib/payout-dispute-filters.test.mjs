import assert from 'node:assert/strict';
import test from 'node:test';
import {disputeSelections,disputeStatuses,matchesDisputeFilters,disputeFilterOptions} from './payout-dispute-filters.ts';
const rows=[
 {status:'open',station:'A',category:'counts',month:'2026-11',search:'Worker One delivery'},
 {status:'pending_final_approval',station:'B',category:'loss',month:'2026-12',search:'Worker Two loss'},
 {status:'rejected',station:'A',category:'loss',month:'2026-11',search:'Worker Three'},
 {status:'resolved',station:'C',category:'counts',month:'2026-10',search:'Worker Four'}
];
const selected={status:['active'],station:[],category:[],month:[]};
test('active queues exclude completed rejections; history requires an explicit status choice',()=>{
 assert.deepEqual(rows.filter(r=>matchesDisputeFilters(r,selected)).map(r=>r.status),['open','pending_final_approval']);
 assert.deepEqual(rows.filter(r=>matchesDisputeFilters(r,{...selected,status:['rejected']})).map(r=>r.status),['rejected']);
 assert.equal(disputeStatuses(['all']),null);
 assert.ok(!disputeStatuses(['invalid']).includes('open'));
});
test('multi-select is OR within a filter and AND across filters; URL serialization survives paging',()=>{
 const filters={status:['initial','final'],station:['A','B'],category:['loss'],month:['2026-11','2026-12']};
 assert.deepEqual(rows.filter(r=>matchesDisputeFilters(r,filters)).map(r=>r.station),['B']);
 assert.deepEqual(disputeSelections(['A,B','B','C']),['A','B','C']);
 for(const key of Object.keys(filters))assert.deepEqual(disputeSelections(filters[key].join(',')),filters[key]);
});

test('direct approvals are terminal and can be viewed separately from rejected disputes',()=>{
 const approved={...rows[0],status:'approved'};
 assert.equal(matchesDisputeFilters(approved,selected),false);
 assert.equal(matchesDisputeFilters(approved,{...selected,status:['approved']}),true);
 assert.equal(matchesDisputeFilters(approved,{...selected,status:['closed']}),true);
 assert.equal(matchesDisputeFilters(approved,{...selected,status:['rejected']}),false);
 assert.ok(disputeFilterOptions([...rows,approved],selected).status.includes('approved'));
});
test('facets use all matching metadata, ignore their own filter and preserve zero-match selections',()=>{
 const filters={...selected,station:['A'],category:['counts','missing']};
 const options=disputeFilterOptions(rows,filters);
 assert.deepEqual(options.station,['A']);
 assert.deepEqual(options.category,['counts','missing']);
 assert.deepEqual(disputeFilterOptions(rows,selected,'Worker Two').month,['2026-12']);
 assert.deepEqual(disputeFilterOptions(rows,{...selected,month:['2026-09']}).month,['2026-09','2026-11','2026-12']);
});
