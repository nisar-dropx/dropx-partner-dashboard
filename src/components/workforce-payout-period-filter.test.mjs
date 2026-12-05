import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
const source=p=>readFileSync(new URL(p,import.meta.url),'utf8');
test('shared Workforce and Helper date picker blocks a cross-month selection',()=>{
 const s=source('./workforce-payout-period-filter.tsx');
 assert.match(s,/audience\?: "workforce" \| "helpers"/);assert.match(s,/max=\{payoutSelectionMonthEnd\(selectedFrom\)\}/);
 assert.match(s,/min=\{selectedFrom \|\| undefined\}/);assert.match(s,/disabled=\{pending \|\| invalidRange\}/);
 assert.match(s,/validPayoutSelectionPeriod\(query.get\("from"\)/);
});
test('page and mutation endpoints enforce the same month check while history stays readable',()=>{
 const page=source('../app/payments/workforce-payouts/page.tsx');
 assert.match(page,/if \(!validPayoutSelectionPeriod\(period.fromDate, period.toDate\)\) return/);
 for(const path of ['bank-file','send-review','bulk-upload']) assert.match(source(`../app/api/payments/workforce-payouts/${path}/route.ts`),/validPayoutSelectionPeriod/);
 const bulk=source('../app/api/payments/workforce-payouts/bulk-upload/route.ts');assert.ok(bulk.indexOf('if (!validPayoutSelectionPeriod')<bulk.indexOf('if (audience === "helpers")'));
 for(const path of ['payment-history','payment-status','bank-file/re-download']) assert.match(source(`../app/api/payments/workforce-payouts/${path}/route.ts`),/validPayoutPublicationPeriod/);
});
