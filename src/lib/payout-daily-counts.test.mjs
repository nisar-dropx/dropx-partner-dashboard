import test from 'node:test';
import assert from 'node:assert/strict';
import { payoutDailyCounts, payoutDailyAttendance } from './payout-daily-counts.ts';

test('attendance details isolate the payment rate and schedule while retaining attendance and exclusions', () => {
  const fixed={code:'FIXED',label:'Fixed pay',componentType:'amount',schedule:'per_day',rate:800,count:1,amount:800};
  const days=[
    {date:'2026-11-02',workDayUnits:0,attendanceSource:'Biometric',lines:[],exclusion:{reason:'Replacement driver paid'}},
    {date:'2026-11-01',workDayUnits:1,attendanceSource:'Bulk upload',lines:[fixed,{...fixed,rate:900,count:5},{...fixed,schedule:'per_hour',count:8}]}
  ];
  const before=JSON.stringify(days),result=payoutDailyAttendance(days,fixed);
  assert.deepEqual(result.map(day=>[day.date,day.attendance,day.available,day.count]),[['2026-11-01',1,true,1],['2026-11-02',0,false,0]]);
  assert.equal(result[1].exclusion,'Replacement driver paid');
  assert.equal(JSON.stringify(days),before);
});

test('attendance range totals retain their dates and basis instead of inventing daily presence', () => {
  const fixed={code:'FIXED',label:'Fixed pay',componentType:'amount',schedule:'per_day',rate:800,count:24,amount:19200};
  const range={basis:'days',quantity:24,effectiveFrom:'2026-11-01',effectiveTo:'2026-11-30'};
  const [result]=payoutDailyAttendance([{date:'2026-11-30',workDayUnits:24,attendanceSource:'Bulk upload range',attendanceRange:range,lines:[fixed]}],fixed);
  assert.deepEqual(result.range,range);
  assert.equal(result.count,24);
});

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
  const {sourceDay,sourceLine,minimumCount,...counts}=result[0];
  assert.deepEqual(counts, { date: '2026-11-01', available: true, count: 9, reported: 12, excluded: 3 });
  assert.equal(sourceLine,threshold);
  assert.equal(minimumCount,9);
});
test('zero count is available and distinct from missing details', () => {
  assert.equal(payoutDailyCounts([{ date: '2026-11-01', lines: [{ ...line, count: 0 }] }], line)[0].available, true);
});
test('paid ad hoc exclusion retains source units and reference without adding payable units', () => {
  const days = [{ date: '2026-11-02', lines: [{ code: 'ADHOC_PAID_DAY', componentType: 'amount', count: 0, rate: 0 }], exclusion: {
    reason: 'Already paid ad hoc', reference: '6OKN8LPCDW', paymentStatus: 'processed',
    production: [{ code: 'DELIVERED', count: 75, rate: 10 }, { code: 'PICKUP', count: 99, rate: 10 }]
  } }];
  const before = JSON.stringify(days);
  const [result] = payoutDailyCounts(days, line);
  assert.equal(result.count, 0);
  assert.equal(result.available, false);
  assert.deepEqual(result.exclusion, { reason: 'Already paid ad hoc', reference: '6OKN8LPCDW', paymentStatus: 'processed', sourceCount: 75 });
  assert.equal(JSON.stringify(days), before);
});
test('exclusion does not invent a source count for a different rate or unavailable source', () => {
  for (const production of [[{ code: 'DELIVERED', count: 75, rate: 20 }], [{ code: 'DELIVERED', count: null, rate: 10 }], []]) {
    const [result] = payoutDailyCounts([{ date: '2026-11-28', lines: [], exclusion: { reason: 'Excluded', production } }], line);
    assert.equal(result.exclusion.sourceCount, null);
    assert.equal(result.count, 0);
  }
});
