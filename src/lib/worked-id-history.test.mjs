import { test } from 'node:test';
import assert from 'node:assert/strict';
import { missingWorkedIdHistoryDays, workedIdRowVisible } from './worked-id-history.ts';

test('saved days survive removed punches without inventing attendance', () => {
  const reviews = [{ station_id:'s', workforce_id:'w', work_date:'2026-11-03' }];
  const workers = new Map([['w',{ id:'w' }],['legacy',{ id:'w' }]]);
  const missing = missingWorkedIdHistoryDays(reviews, [], workers);
  assert.equal(missing.length,1);
  assert.equal(missing[0].synthetic,true);
  assert.equal(missing[0].punch_time,null);
  assert.equal(missingWorkedIdHistoryDays(reviews,[{account_id:'legacy',location_id:'s',punch_date:'2026-11-03'}],workers).length,0);
});
test('low volume is 1–14 across the whole day, not one station fragment',()=>{
 for(const [count,expected] of [[0,false],[1,true],[14,true],[15,false],[40,false]])assert.equal(workedIdRowVisible({hasPaySetup:true,ownDeliveries:count,punches:2},false,false,true),expected);
 assert.equal(workedIdRowVisible({hasPaySetup:true,ownDeliveries:10,punches:0},false,false,true),true);
 assert.equal(workedIdRowVisible({hasPaySetup:false,ownDeliveries:10},false,false,true),false);
});

test('final and reopened history survives changed pay setup and later delivery imports', () => {
  const row = {version:2,hasPaySetup:false,ownDeliveries:50,punches:0};
  assert.equal(workedIdRowVisible(row,false,false),true);
  assert.equal(workedIdRowVisible({...row,version:0},false,false),false);
  assert.equal(workedIdRowVisible(row,false,true),false,'Historical records do not bypass the visibility-only eligibility rule');
});
