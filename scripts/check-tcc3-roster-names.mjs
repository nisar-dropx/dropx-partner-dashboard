// Check if any workers in TCC3 roster would show wrong/missing names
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

const PLAN_ID = '06b75b94-160a-44ab-8540-66860a04f6c5';
const BASELINE_ID = '66b6b893-4739-4ae0-8c41-737ae42bf07e';

const { data: entries } = await db.from('hr_roster_entries')
  .select('worker_type,worker_id,roster_date,day_type,shift_id')
  .eq('company_id', COMPANY_ID).in('plan_id', [PLAN_ID, BASELINE_ID]);

const contractorIds = [...new Set(entries?.filter(e => e.worker_type === 'contractor').map(e => e.worker_id) ?? [])];
const employeeIds = [...new Set(entries?.filter(e => e.worker_type === 'employee').map(e => e.worker_id) ?? [])];
console.log('Contractors in roster:', contractorIds.length, '  Employees:', employeeIds.length);

// Check all contractors exist in DB
const { data: contractors } = await db.from('contractors')
  .select('id,full_name,dropx_id').eq('company_id', COMPANY_ID).in('id', contractorIds);
console.log('Found contractors in DB:', contractors?.length);

// Find missing
const foundContractorIds = new Set(contractors?.map(c => c.id));
const missingContractors = contractorIds.filter(id => !foundContractorIds.has(id));
console.log('Missing contractors (would show wrong name):', missingContractors.length, missingContractors);

// Also check all workers' current station to see which baseline-only ones are still at TCC3
const TCC3_ID = 'afdc82eb-0e9b-44a1-96a5-a577b7ae99cb';
const newPlanWorkers = new Set(entries?.filter(e => e.plan_id === PLAN_ID).map(e => `${e.worker_type}:${e.worker_id}`) ?? []);
const baselineWorkers = [...new Set(entries?.filter(e => e.plan_id === BASELINE_ID).map(e => `${e.worker_type}:${e.worker_id}`) ?? [])];
const baselineOnlyContractorIds = baselineWorkers.filter(k => !newPlanWorkers.has(k) && k.startsWith('contractor:')).map(k => k.slice('contractor:'.length));
console.log('\nBaseline-only contractors (would show as Not Rostered):', baselineOnlyContractorIds.length);

const today = '2026-11-29';
for (const cid of baselineOnlyContractorIds) {
  const { data: eng } = await db.from('hr_engagements').select('id').eq('company_id', COMPANY_ID).eq('worker_type', 'contractor').eq('contractor_id', cid).eq('status', 'active').maybeSingle();
  if (!eng) { console.log(`  ${cid}: no active engagement`); continue; }
  const { data: asgn } = await db.from('hr_work_assignments')
    .select('location_id,stations(station_code)').eq('company_id', COMPANY_ID).eq('engagement_id', eng.id).eq('is_primary', true)
    .lte('effective_from', today).or(`effective_to.is.null,effective_to.gte.${today}`)
    .order('effective_from', { ascending: false }).limit(1).maybeSingle();
  const station = Array.isArray(asgn?.stations) ? asgn?.stations[0] : asgn?.stations;
  const name = contractors?.find(c => c.id === cid)?.full_name ?? '?';
  const isTCC3 = asgn?.location_id === TCC3_ID;
  console.log(`  ${name} [${cid}] → current station: ${station?.station_code ?? 'unknown'} ${isTCC3 ? '← STILL AT TCC3 (would show)' : '(transferred, should be hidden)'}`);
}
