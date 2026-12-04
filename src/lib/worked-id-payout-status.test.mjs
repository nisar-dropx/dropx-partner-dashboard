import { test } from 'node:test';
import assert from 'node:assert/strict';
import { workedIdPayoutStatus as status } from './worked-id-payout-status.ts';
const review = { station_id: 'one', work_date: '2026-11-12', updated_at: '2026-12-03T07:00:00Z' };
const published = { station_id: 'one', period_start: '2026-11-01', period_end: '2026-11-30', source_calculated_at: '2026-12-03T08:00:00Z', published_at: '2026-12-03T08:01:00Z' };
test('saving a decision does not imply a publication exists', () => {
  assert.equal(status(review, [], []).code, 'unpublished');
  assert.equal(status(review, [], [], false).code, 'unknown');
});
test('only a calculation after the saved decision is current', () => {
  assert.equal(status(review, [published], []).code, 'updated');
  assert.equal(status(review, [{ ...published, source_calculated_at: '2026-12-01T08:00:00Z' }], []).code, 'pending');
  assert.equal(status(review, [{ ...published, source_calculated_at: '' }], []).code, 'pending');
});
test('unfinished refresh and failed refresh cannot appear applied', () => {
  for (const state of ['pending', 'processing', 'failed']) {
    assert.equal(status(review, [published], [{ ...published, status: state, created_at: review.updated_at }]).code, state === 'failed' ? 'failed' : 'pending');
  }
});
test('publication and refresh evidence must match station and period', () => {
  assert.equal(status(review, [{ ...published, station_id: 'other' }], []).code, 'unpublished');
  assert.equal(status(review, [{ ...published, period_start: '2026-12-01' }], []).code, 'unpublished');
  assert.equal(status(review, [published], [{ ...published, station_id: 'other', status: 'failed', created_at: review.updated_at }]).code, 'updated');
});
test('latest publication supersedes older calculation and completed jobs do not block', () => {
  const old = { ...published, source_calculated_at: '2026-12-01T07:00:00Z', published_at: '2026-12-01T08:00:00Z' };
  assert.equal(status(review, [old, published], [{ ...published, status: 'completed', created_at: review.updated_at }]).code, 'updated');
});

test('transferred report uses the saved payroll station and never hides an unfinished job',()=>{
 assert.equal(status({...review,station_id:'report-station',payroll_station_id:'one'},[published],[]).code,'updated');
 assert.equal(status(review,[],[{...published,status:'pending',created_at:review.updated_at}]).code,'pending');
 assert.equal(status(review,[],[{...published,status:'failed',created_at:review.updated_at}]).code,'failed');
});
