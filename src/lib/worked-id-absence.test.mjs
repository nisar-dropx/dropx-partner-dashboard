import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {workedIdAbsenceDays,workedIdAbsentBreakdown} from './worked-id-absence.ts';
test('reviewed absences are person/date scoped and contain no payable earnings',()=>{
 const days=new Map(workedIdAbsenceDays([{workforce_id:'a',work_date:'2026-11-30'}]));
 assert.ok(days.has('a|2026-11-30'));assert.equal(days.has('b|2026-11-30'),false);assert.equal(days.has('a|2026-11-29'),false);
 const row=workedIdAbsentBreakdown('2026-11-30');assert.equal(row.baseAmount,0);assert.equal(row.workDayUnits,0);assert.equal(row.lines.reduce((n,l)=>n+l.amount,0),0);
 assert.match(row.attendanceSource,/Worked ID review/);assert.ok(!row.attendanceSource.includes('replacement'));
});
test('both payout sources exclude reviewed absence before route fuel or direct pay; bulk settlement skips absence',()=>{
 const code=readFileSync('src/lib/workforce-payout-loader.ts','utf8');
 assert.ok(code.indexOf('if (replacement) return absentBreakdown')<code.indexOf('const routeFuel ='));
 assert.match(code,/if \(replacement\) return \{ \.\.\.absentBreakdown[\s\S]*?const calculation = directPayForDay/);
 assert.match(code,/const settlementDate = periodDates.findLast\([\s\S]*?!absentDay\(period.workforce_id, date\)/);
 assert.match(code,/reviewAbsenceResult.error\) return/);
});
