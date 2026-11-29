// Remap the pending leave step(s) from Shift Incharge to Store Manager
// for request 0acdcae3-230b-401c-801d-cda9ff4977cd
// Step 1 (Shift Incharge, pending) → skipped
// Step 2 (Store Manager, queued) → pending
import { createClient } from '@supabase/supabase-js';
import { readFileSync } from 'fs';
import { resolve } from 'path';

const env = Object.fromEntries(
  readFileSync(resolve('workers/dark-store-ppi/.env'), 'utf8').split('\n')
    .filter(l => l.includes('=') && !l.startsWith('#'))
    .map(l => { const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; })
);
const db = createClient('https://uimajyffojydenqsegjv.supabase.co', env.SUPABASE_SERVICE_KEY, { auth: { persistSession: false } });

const DRY_RUN = process.argv.includes('--dry-run');

const COMPANY_ID = '43866344-b550-4e8a-9a2d-9d23f3d8a997';

// Find all pending leave steps where step_name contains "Shift Incharge" and step is currently pending
const { data: siSteps, error: siErr } = await db.from('hr_leave_approval_steps')
  .select('id,request_id,step_order,step_name,approver_user_id,status,company_id')
  .eq('company_id', COMPANY_ID)
  .eq('status', 'pending')
  .ilike('step_name', '%shift incharge%');
if (siErr) { console.error('Error:', siErr.message); process.exit(1); }

console.log(`Found ${siSteps?.length ?? 0} pending leave steps routed to Shift Incharge`);
for (const step of siSteps ?? []) {
  console.log(`\nRequest ${step.request_id} — step ${step.step_order} "${step.step_name}" [${step.id}]`);

  // Find the next step (queued) to activate
  const { data: nextSteps } = await db.from('hr_leave_approval_steps')
    .select('id,step_order,step_name,approver_user_id,status')
    .eq('company_id', COMPANY_ID)
    .eq('request_id', step.request_id)
    .eq('status', 'queued')
    .order('step_order')
    .limit(1);
  const nextStep = nextSteps?.[0];
  if (!nextStep) {
    console.log('  WARNING: No queued next step found — skipping this request');
    continue;
  }
  console.log(`  Next step: ${nextStep.step_order} "${nextStep.step_name}" [${nextStep.id}]`);

  if (DRY_RUN) {
    console.log(`  DRY RUN: Would mark step ${step.id} as skipped, activate step ${nextStep.id}`);
    continue;
  }

  // Mark SI step as skipped
  const { error: skipErr } = await db.from('hr_leave_approval_steps')
    .update({ status: 'skipped', decided_at: new Date().toISOString(), decision_note: 'Remapped: Shift Incharge step skipped, routed to Store Manager' })
    .eq('id', step.id).eq('company_id', COMPANY_ID);
  if (skipErr) { console.error('  Error skipping SI step:', skipErr.message); continue; }

  // Activate next step
  const { error: activateErr } = await db.from('hr_leave_approval_steps')
    .update({ status: 'pending' })
    .eq('id', nextStep.id).eq('company_id', COMPANY_ID);
  if (activateErr) { console.error('  Error activating next step:', activateErr.message); continue; }

  console.log(`  ✓ Remapped: SI step skipped, "${nextStep.step_name}" now pending`);
}

console.log('\nDone.');
