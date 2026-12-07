import test from 'node:test';
import assert from 'node:assert/strict';
import { payoutDailyCounts } from './payout-daily-counts.ts';

const line = { code: 'DELIVERED', label: 'Deliveries', componentType: 'production', rate: 10, count: 9, amount: 90 };
test('day-wise count isolates field and rate, includes missing days and sorts dates', () => {
  const days = [
    { date: '2026-11-03', lines: [] },
    { date: '2026-11-02', lines: [{ ...line, count: 4 }, { ...line, count: 2 }, { ...line, rate: 20, count: 99 }, { ...line, code: 'PICKUP', count: 99 }] },
    { date: '2026-11-01', lines: [{ ...line, count: 3 }] }
  ];
  assert.deepEqual(payoutDailyCounts(days, line).map(x => [x.date, x.available, x.count]), [['2026-11-01', true, 3], ['2026-11-02', true, 6], ['2026-11-03', false, 0]]);
});
test('threshold reported, excluded and payable reconcile without mixing other thresholds', () => {
  const threshold = { ...line, reportedCount: 12, thresholdDeducted: 3, thresholdPeriod: 'month', thresholdMinimum: 3 };
  const result = payoutDailyCounts([{ date: '2026-11-01', lines: [threshold, { ...threshold, thresholdMinimum: 5, count: 88 }, line] }], threshold);
  assert.deepEqual(result[0], { date: '2026-11-01', available: true, count: 9, reported: 12, excluded: 3 });
});
test('zero count is available and distinct from missing details', () => {
  assert.equal(payoutDailyCounts([{ date: '2026-11-01', lines: [{ ...line, count: 0 }] }], line)[0].available, true);
});
