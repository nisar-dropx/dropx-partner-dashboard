// Diagnose TCC3 roster review issues for HARIHARAN K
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

// Find TCC3 pending plan
const { data: tcc3 } = await db.from('stations').select('id,station_code').eq('company_id', COMPANY_ID).eq('station_code', 'TCC3').maybeSingle();
console.log('TCC3:', JSON.stringify(tcc3));

const { data: plans } = await db.from('hr_roster_plans')
  .select('id,name,period_start,period_end,effective_from,status,supersedes_plan_id,revision_no')
  .eq('company_id', COMPANY_ID).eq('location_id', tcc3?.id ?? '')
  .in('status', ['pending_approval', 'pending'])
  .order('created_at', { ascending: false }).limit(3);
console.log('\nPending TCC3 plans:', JSON.stringify(plans, null, 2));

if (!plans?.length) { console.log('No pending plan'); process.exit(0); }

const plan = plans[0];
const baselinePlanId = plan.supersedes_plan_id;
console.log('\nPlan:', plan.id, 'period:', plan.period_start, '–', plan.period_end, 'baseline:', baselinePlanId);

// Get all entries for new plan
const { data: entries } = await db.from('hr_roster_entries')
  .select('worker_type,worker_id,roster_date,day_type,shift_id,hr_shifts!hr_roster_entries_shift_id_fkey(code,start_time,end_time)')
  .eq('company_id', COMPANY_ID).eq('plan_id', plan.id)
  .order('roster_date');
console.log('\nNew plan entries count:', entries?.length);

// Find HARIHARAN K - search by name in contractors
const { data: contractors } = await db.from('contractors')
  .select('id,full_name,dropx_id').eq('company_id', COMPANY_ID).ilike('full_name', '%haran%').limit(5);
console.log('\nMatching contractors (haran):', JSON.stringify(contractors?.map(c => ({ id: c.id, name: c.full_name, code: c.dropx_id }))));

// HARIHARAN K's entries in new plan
const hariharan = contractors?.find(c => c.full_name?.toUpperCase().includes('HARIHARAN'));
if (hariharan) {
  const hariEntries = entries?.filter(e => e.worker_type === 'contractor' && e.worker_id === hariharan.id);
  console.log(`\nHARIHARAN K (${hariharan.id}) entries in new plan:`);
  for (const e of hariEntries ?? []) {
    const shift = Array.isArray(e.hr_shifts) ? e.hr_shifts[0] : e.hr_shifts;
    const isoDay = new Date(`${e.roster_date}T12:00:00Z`).getUTCDay() || 7;
    console.log(`  ${e.roster_date} (weekday ${isoDay}) type=${e.day_type} shift=${shift?.code ?? 'none'} ${shift?.start_time ?? ''}–${shift?.end_time ?? ''}`);
  }
}

// Check baseline plan entries for HARIHARAN
if (baselinePlanId && hariharan) {
  const { data: baseEntries } = await db.from('hr_roster_entries')
    .select('worker_type,worker_id,roster_date,day_type,shift_id,hr_shifts!hr_roster_entries_shift_id_fkey(code,start_time,end_time)')
    .eq('company_id', COMPANY_ID).eq('plan_id', baselinePlanId)
    .eq('worker_type', 'contractor').eq('worker_id', hariharan.id);
  console.log(`\nHARIHARAN K entries in baseline plan (${baselinePlanId}):`);
  for (const e of baseEntries ?? []) {
    const shift = Array.isArray(e.hr_shifts) ? e.hr_shifts[0] : e.hr_shifts;
    const isoDay = new Date(`${e.roster_date}T12:00:00Z`).getUTCDay() || 7;
    console.log(`  ${e.roster_date} (weekday ${isoDay}) type=${e.day_type} shift=${shift?.code ?? 'none'} ${shift?.start_time ?? ''}–${shift?.end_time ?? ''}`);
  }
}

// Unique workers in new plan vs baseline
const newWorkers = new Set(entries?.map(e => `${e.worker_type}:${e.worker_id}`));
let baselineWorkers = new Set();
if (baselinePlanId) {
  const { data: baseEntries } = await db.from('hr_roster_entries')
    .select('worker_type,worker_id').eq('company_id', COMPANY_ID).eq('plan_id', baselinePlanId);
  baselineWorkers = new Set(baseEntries?.map(e => `${e.worker_type}:${e.worker_id}`));
}
console.log('\nNew plan workers:', newWorkers.size, '  Baseline workers:', baselineWorkers.size);
const onlyInBaseline = [...baselineWorkers].filter(k => !newWorkers.has(k));
const onlyInNew = [...newWorkers].filter(k => !baselineWorkers.has(k));
console.log('Only in baseline (would show as Not Rostered):', onlyInBaseline.length);
console.log('Only in new plan (new additions):', onlyInNew.length);
