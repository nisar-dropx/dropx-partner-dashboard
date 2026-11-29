// Fix final_approval_role_ids on dark store payment heads (Generator Diesel, etc.)
// to use standard Head Operations roles, same as electricity bill.
import { createClient } from '@supabase/supabase-js';
import { readFileSync } from 'fs';
import { resolve } from 'path';

const env = Object.fromEntries(
  readFileSync(resolve('workers/dark-store-ppi/.env'), 'utf8').split('\n')
    .filter(l => l.includes('=') && !l.startsWith('#'))
    .map(l => { const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; })
);
const db = createClient('https://uimajyffojydenqsegjv.supabase.co', env.SUPABASE_SERVICE_KEY, { auth: { persistSession: false } });

const COMPANY_ID = '43866344-b550-4e8a-9a2d-9d23f3d8a997';

const { data: heads, error } = await db.from('payment_heads')
  .select('id,name,final_approval_role_ids,is_active')
  .eq('company_id', COMPANY_ID);

if (error) { console.error('Error:', error.message); process.exit(1); }
console.log(`Got ${heads?.length} heads`);

console.log('\n=== All payment heads ===');
for (const h of (heads ?? [])) {
  console.log(`  [${h.is_active ? 'active' : 'inactive'}] "${h.name}" [${h.id}]`);
  console.log(`    category=${h.category} final_roles=${JSON.stringify(h.final_approval_role_ids)}`);
}

// Find electricity head to get the correct role IDs
const electricity = (heads ?? []).find(h => h.name?.toLowerCase().includes('electricity'));
console.log('\nElectricity head:', electricity ? `"${electricity.name}" final_roles=${JSON.stringify(electricity.final_approval_role_ids)}` : 'NOT FOUND');

// Find Generator Diesel head
const generatorDiesel = (heads ?? []).find(h => h.name?.toLowerCase().includes('diesel') || h.name?.toLowerCase().includes('generator'));
console.log('Generator Diesel head:', generatorDiesel ? `"${generatorDiesel.name}" final_roles=${JSON.stringify(generatorDiesel.final_approval_role_ids)}` : 'NOT FOUND');

if (electricity?.final_approval_role_ids?.length) {
  const standardRoles = electricity.final_approval_role_ids;
  console.log('\n=== Heads with non-standard final approver roles ===');
  // Only fix heads that have wrong roles (non-empty but different from standard).
  // Empty final_approval_role_ids = people-approved heads (salary advance, reimbursements) — leave them alone.
  const toFix = (heads ?? []).filter(h =>
    h.is_active &&
    h.id !== electricity.id &&
    (h.final_approval_role_ids?.length ?? 0) > 0 &&
    JSON.stringify((h.final_approval_role_ids ?? []).slice().sort()) !== JSON.stringify(standardRoles.slice().sort())
  );
  for (const h of toFix) {
    console.log(`  "${h.name}" [${h.id}] final_roles=${JSON.stringify(h.final_approval_role_ids)}`);
  }

  if (process.argv.includes('--fix')) {
    if (!toFix.length) { console.log('Nothing to fix.'); process.exit(0); }
    console.log('\nApplying fix...');
    for (const h of toFix) {
      const { error: updateError } = await db.from('payment_heads')
        .update({ final_approval_role_ids: standardRoles })
        .eq('id', h.id).eq('company_id', COMPANY_ID);
      if (updateError) {
        console.error(`  FAILED "${h.name}": ${updateError.message}`);
      } else {
        console.log(`  OK "${h.name}" → standard roles`);
      }
    }
    console.log('Done.');
  } else {
    console.log('\nRun with --fix to update these heads to standard final approver roles.');
  }
}
