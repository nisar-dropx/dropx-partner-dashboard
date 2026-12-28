import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canRaiseRegularization,
  isOvernightRegularizationPair,
  missingPunchReason,
  recordedClocksForReason,
  regularizationClock,
  regularizationTimeInput,
  regularizationWorkHoursLabel,
  regularizationWorkMinutes
} from './regularization-input.ts';

const base = { reason: 'other', currentIn: '', currentOut: '', requestedIn: '', requestedOut: '' };

test('absent-day Other gives actionable guidance, never null requested times', () => {
  assert.throws(() => regularizationTimeInput(base), /Select Missed both punches/);
  assert.throws(() => regularizationTimeInput({ ...base, currentIn: '09:00' }), /Select Missed OUT punch/);
  assert.throws(() => regularizationTimeInput({ ...base, currentOut: '18:00' }), /Select Missed IN punch/);
});
test('default missing reason follows recorded punches, including placeholders', () => {
  assert.equal(missingPunchReason('', '—'), 'missed_both');
  assert.equal(missingPunchReason('09:00', ''), 'missed_out');
  assert.equal(missingPunchReason('', '18:00'), 'missed_in');
  assert.equal(missingPunchReason('9:00:00', '18:00:00'), '');
});
test('Other preserves complete recorded times, not client-requested replacements', () => {
  assert.deepEqual(regularizationTimeInput({ ...base, currentIn: '09:15:00', currentOut: '18:10:00', requestedIn: '08:00', requestedOut: '22:00' }), {
    inTime: '09:15',
    outTime: '18:10',
    inTimeRpc: '09:15:00',
    outTimeRpc: '18:10:00',
    overnight: false
  });
});
test('both missing punches require actual times; blank, invalid and identical times fail', () => {
  for (const requestedIn of ['', '99:99', '09:62', '09:00 suffix']) {
    assert.throws(() => regularizationTimeInput({ ...base, reason: 'missed_both', requestedIn, requestedOut: '18:00' }), /IN time/);
  }
  assert.throws(() => regularizationTimeInput({ ...base, reason: 'missed_both', requestedIn: '09:00' }), /OUT time/);
  assert.throws(() => regularizationTimeInput({ ...base, reason: 'missed_both', requestedIn: '09:00', requestedOut: '09:00' }), /cannot be the same/);
  assert.throws(() => regularizationTimeInput({ ...base, reason: 'missed_both', requestedIn: '21:54', requestedOut: '21:54' }), /cannot be the same/);
  assert.deepEqual(regularizationTimeInput({ ...base, reason: 'missed_both', requestedIn: '09:00', requestedOut: '18:00' }), {
    inTime: '09:00',
    outTime: '18:00',
    inTimeRpc: '09:00:00',
    outTimeRpc: '18:00:00',
    overnight: false
  });
});
test('overnight night-shift OUT before IN on the clock is accepted (HARIHARAN, 04 Oct)', () => {
  // IN 04/10 21:54, OUT 05/10 08:20 — regularize against the shift start date.
  assert.deepEqual(regularizationTimeInput({
    ...base,
    reason: 'missed_both',
    requestedIn: '21:54',
    requestedOut: '08:20'
  }), { inTime: '21:54', outTime: '08:20', inTimeRpc: '21:54:00', outTimeRpc: '08:20:00', overnight: true });
  assert.equal(isOvernightRegularizationPair('21:54', '08:20'), true);
  assert.equal(isOvernightRegularizationPair('09:00', '18:00'), false);
  assert.equal(isOvernightRegularizationPair('09:00', '09:00'), false);

  // Missed OUT only: keep evening IN, claim morning OUT next day.
  assert.deepEqual(regularizationTimeInput({
    ...base,
    reason: 'missed_out',
    currentIn: '21:54',
    requestedOut: '8:20'
  }), { inTime: '21:54', outTime: '08:20', inTimeRpc: '21:54:00', outTimeRpc: '08:20:00', overnight: true });

  // Incorrect OUT on an overnight shift.
  assert.deepEqual(regularizationTimeInput({
    ...base,
    reason: 'incorrect_out',
    currentIn: '21:54:00',
    currentOut: '07:00',
    requestedOut: '08:20'
  }), { inTime: '21:54', outTime: '08:20', inTimeRpc: '21:54:00', outTimeRpc: '08:20:00', overnight: true });

  // Just after midnight out of a late start.
  assert.deepEqual(regularizationTimeInput({
    ...base,
    reason: 'missed_both',
    requestedIn: '23:59',
    requestedOut: '00:00'
  }), { inTime: '23:59', outTime: '00:00', inTimeRpc: '23:59:00', outTimeRpc: '00:00:00', overnight: true });

  // Near-24h overnight pair stays valid; policy length is applied after approval.
  assert.deepEqual(regularizationTimeInput({
    ...base,
    reason: 'missed_both',
    requestedIn: '09:00',
    requestedOut: '08:59'
  }), { inTime: '09:00', outTime: '08:59', inTimeRpc: '09:00:00', outTimeRpc: '08:59:00', overnight: true });
});
test('single-punch corrections and permissions retain the untouched punch', () => {
  for (const reason of ['missed_in', 'incorrect_in', 'late_in_permission']) {
    // Normal case: existing OUT is present, only IN is corrected.
    assert.deepEqual(regularizationTimeInput({ ...base, reason, currentOut: '18:00', requestedIn: '09:00', requestedOut: '23:00' }), {
      inTime: '09:00',
      outTime: '18:00',
      inTimeRpc: '09:00:00',
      outTimeRpc: '18:00:00',
      overnight: false
    });
    // Edge case: existing OUT is also missing (e.g. shift still open or never punched out).
    // Should succeed — OUT is left as null, not forced to "Missed both punches".
    assert.deepEqual(regularizationTimeInput({ ...base, reason, requestedIn: '09:00' }), {
      inTime: '09:00',
      outTime: '',
      inTimeRpc: '09:00:00',
      outTimeRpc: null,
      overnight: false
    });
  }
  for (const reason of ['missed_out', 'incorrect_out', 'early_out_permission']) {
    // Normal case: existing IN is present, only OUT is corrected.
    assert.deepEqual(regularizationTimeInput({ ...base, reason, currentIn: '09:00', requestedIn: '01:00', requestedOut: '18:00' }), {
      inTime: '09:00',
      outTime: '18:00',
      inTimeRpc: '09:00:00',
      outTimeRpc: '18:00:00',
      overnight: false
    });
    // Missing current IN when correcting OUT must still block submission.
    assert.throws(() => regularizationTimeInput({ ...base, reason, requestedOut: '18:00' }), /Missed both punches/);
  }
  assert.equal(regularizationClock('00:00'), '00:00');
  assert.equal(regularizationClock('24:00'), '');
  assert.equal(regularizationClock('--:--'), '');
  assert.equal(missingPunchReason('--:--', '--:--'), 'missed_both');
});

test('Missed IN keeps the last punch as OUT; a lone punch becomes the OUT', () => {
  assert.deepEqual(recordedClocksForReason('missed_in', '13:35', '20:25'), { currentIn: '', currentOut: '20:25' });
  assert.deepEqual(recordedClocksForReason('missed_in', '18:15', '--:--'), { currentIn: '', currentOut: '18:15' });
  assert.deepEqual(recordedClocksForReason('incorrect_in', '12:07', '--:--'), { currentIn: '12:07', currentOut: '--:--' });
});

test('an approved day can be raised again only while its OUT is missing', () => {
  assert.equal(canRaiseRegularization(null, '', ''), true);
  assert.equal(canRaiseRegularization('approved', '09:00', '--:--'), true);
  assert.equal(canRaiseRegularization('approved', '09:00', '18:15'), false);
  assert.equal(canRaiseRegularization('approved', '--:--', '--:--'), false);
  for (const status of ['pending', 'pending_manager', 'pending_hr']) assert.equal(canRaiseRegularization(status, '09:00', ''), false);
  for (const status of ['Returned', 'rejected', 'cancelled']) assert.equal(canRaiseRegularization(status, '09:00', '18:00'), true);
});

test('work hours label shows the span people will be scored on', () => {
  assert.equal(regularizationWorkMinutes('07:05', '07:16'), 11);
  assert.equal(regularizationWorkHoursLabel('07:05', '07:16'), '00:11');
  assert.equal(regularizationWorkHoursLabel('07:00', '16:00'), '09:00');
  assert.equal(regularizationWorkHoursLabel('21:54', '08:20'), '10:26');
  assert.equal(regularizationWorkHoursLabel('09:00', '--:--'), '—');
  assert.equal(regularizationWorkHoursLabel('09:00', '09:00'), '—');
});
