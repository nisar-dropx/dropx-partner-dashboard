import assert from 'node:assert/strict';
import test from 'node:test';
import {mergeDisputeChange,liveDisputeCount,disputeFilterHref} from './dispute-live-state.ts';

test('rejection removes one active item and updates closed count exactly once',()=>{
 let updates=new Map();
 const rejected={id:'one',fromStatus:'open',status:'rejected',version:2,removed:true};
 updates=mergeDisputeChange(updates,rejected);updates=mergeDisputeChange(updates,rejected);
 assert.equal(liveDisputeCount(25,['open'],updates.values()),24);
 assert.equal(liveDisputeCount(109,['resolved','rejected'],updates.values()),110);
 assert.equal(updates.size,1);
});
test('successive ticket saves keep the original counter basis and reject stale responses',()=>{
 let updates=mergeDisputeChange(new Map(),{id:'one',fromStatus:'open',status:'pending_final_approval',version:2});
 updates=mergeDisputeChange(updates,{id:'one',fromStatus:'pending_final_approval',status:'open',version:3});
 assert.equal(liveDisputeCount(25,['open'],updates.values()),25);
 assert.equal(liveDisputeCount(0,['in_review','pending_final_approval'],updates.values()),0);
 const current=updates;updates=mergeDisputeChange(updates,{id:'one',fromStatus:'open',status:'pending_final_approval',version:2});
 assert.equal(updates,current);assert.equal(updates.get('one').version,3);
});

test('direct approval removes pending work and increases closed and approved counts once',()=>{
 const saved={id:'one',fromStatus:'open',status:'approved',version:2,removed:true};
 const updates=mergeDisputeChange(mergeDisputeChange(new Map(),saved),saved);
 assert.equal(liveDisputeCount(1,['open'],updates.values()),0);
 assert.equal(liveDisputeCount(3,['approved'],updates.values()),4);
 assert.equal(liveDisputeCount(5,['resolved','rejected','approved'],updates.values()),6);
});
test('automatic filters retain multiple selections and queue scope while resetting pagination',()=>{
 const selected={status:['initial','final'],station:['A','B'],category:['counts','loss'],month:['2026-10','2026-11']};
 const href=disputeFilterHref('/payments/disputes',selected,'  worker  ','team','run-id',50);
 const params=new URL(href,'https://example.test').searchParams;
 for(const key of Object.keys(selected))assert.deepEqual(params.getAll(key),selected[key]);
 assert.equal(params.get('view'),'team');assert.equal(params.get('run'),'run-id');assert.equal(params.get('size'),'50');
 assert.equal(params.get('q'),'worker');assert.equal(params.has('page'),false);
});
