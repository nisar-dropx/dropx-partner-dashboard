import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { biometricEnrolmentIdCandidates } from '../../../../src/lib/biometric/enrolment-resolution.ts';
import { isManualRegularizationDay, regularizedPunchCount } from '../../../../src/lib/biometric/manual-regularization-day.ts';

/** Run the real private rebuild from each file against a small table fake. */
function rebuildFrom(file, days) {
  const source = fs.readFileSync(new URL(file, import.meta.url), 'utf8');
  const start = source.indexOf('async function rebuildAttendanceDay(');
  const end = source.indexOf('\n}', start) + 2;
  assert.ok(start > 0 && end > start);
  const js = ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const writes = [];
  const punches = [{ punch_time: '2026-12-18T12:45:00Z' }];
  const supabaseAdmin = { from(table) {
    const q = {
      select: () => q, eq: () => q, order: () => q,
      in(_key, values) { q.ids = values; return q; },
      async upsert(row) { writes.push(row); return { error: null }; },
      then(resolve) {
        const rows = table === 'attendance_daily' ? days.filter(d => q.ids.includes(d.enrolment_id)) : punches;
        return Promise.resolve({ data: rows, error: null }).then(resolve);
      }
    };
    return q;
  } };
  const rebuild = new Function('supabaseAdmin', 'biometricEnrolmentIdCandidates', 'isManualRegularizationDay', `${js}; return rebuildAttendanceDay;`)(supabaseAdmin, biometricEnrolmentIdCandidates, isManualRegularizationDay);
  return { writes, run: () => rebuild('company', '500805', '2026-12-18') };
}

for (const file of ['./connect-app-gps-punch.ts', './connect-biometric-punch-location.ts']) {
  test(`${file}: an approved regularization is never overwritten by raw punches`, async () => {
    for (const enrolment_id of ['500805', '00500805']) {
      const f = rebuildFrom(file, [{ enrolment_id, in_source: 'manual_regularization' }]);
      await f.run(); assert.equal(f.writes.length, 0);
    }
    const ordinary = rebuildFrom(file, [{ enrolment_id: '500805', in_source: null }]);
    await ordinary.run(); assert.equal(ordinary.writes.length, 1); assert.equal(ordinary.writes[0].punch_count, 1);
  });
}

test('an approved day counts as a pair only with both times', () => {
  assert.equal(regularizedPunchCount(2, 'in', null), 1);
  assert.equal(regularizedPunchCount(1, 'in', 'out'), 2);
  assert.equal(regularizedPunchCount(5, 'in', 'out'), 5);
  assert.equal(regularizedPunchCount(0, null, null), 0);
});
