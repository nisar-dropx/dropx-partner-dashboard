import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unpunchedDeliveryDays } from './worked-id-delivery-gap.ts';
const d = { workerId: 'a', date: '2026-11-12', stationCode: 'XPT' };
test('one parent-station punch excludes the whole associate work day', () => {
  assert.deepEqual(unpunchedDeliveryDays([d, { ...d, stationCode: 'PARENT' }], new Set(['a|2026-11-12'])), []);
});
test('a punch on another day or for another person does not conceal a gap', () => {
  assert.deepEqual(unpunchedDeliveryDays([d], new Set(['a|2026-11-13', 'b|2026-11-12'])), [d]);
});
test('multiple ID delivery rows produce only one person/station/day', () => {
  assert.deepEqual(unpunchedDeliveryDays([d, d, { ...d, date: '2026-11-13' }], new Set()), [d, { ...d, date: '2026-11-13' }]);
});
