// Diagnose time-off routing to shift incharges vs store managers for dark store workers
import { createClient } from '@supabase/supabase-js';
import { readFileSync } from 'fs';
import { resolve } from 'path';

const env = Object.fromEntries(
  readFileSync(resolve('workers/dark-store-ppi/.env'), 'utf8').split('\n')
    .filter(l => l.includes('=') && !l.startsWith('#'))
    .map(l => { const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; })
);
const db = createClient('https://uimajyffojydenqsegjv.supabase.co', env.SUPABASE_SERVICE_KEY, { auth: { persistSession: false } });

// 1. Find pending leave approval steps where the approver has a "shift incharge" or TL designation
const { data: pendingSteps, error: pendingErr } = await db
  .from('hr_leave_approval_steps')
  .select('id,request_id,step_order,step_name,approver_user_id,status')
  .eq('status', 'pending')
  .order('created_at', { ascending: false })
  .limit(200);
if (pendingErr) { console.error('Error:', pendingErr.message); process.exit(1); }

console.log(`\n=== Pending leave steps: ${pendingSteps?.length ?? 0} ===`);

// Get approver user IDs
const approverIds = [...new Set((pendingSteps ?? []).map(s => s.approver_user_id).filter(Boolean))];
const { data: profiles } = await db.from('profiles').select('id,full_name').in('id', approverIds);
const profileMap = new Map((profiles ?? []).map(p => [p.id, p.full_name]));

// Get the person links for approvers to find their designations
const { data: personLinks } = await db.from('hr_user_person_links')
  .select('user_id,person_id,status')
  .in('user_id', approverIds)
  .eq('status', 'active');
const personByUser = new Map((personLinks ?? []).map(l => [l.user_id, l.person_id]));
const personIds = [...new Set((personLinks ?? []).map(l => l.person_id))];

const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
let designationByPerson = new Map();
if (personIds.length) {
  const { data: engagements } = await db.from('hr_engagements')
    .select('person_id,id').eq('status', 'active').in('person_id', personIds);
  const engIdToPersonId = new Map((engagements ?? []).map(e => [e.id, e.person_id]));
  const { data: assignments } = await db.from('hr_work_assignments')
    .select('engagement_id,position_title,designation_id,designations(id,name,code)')
    .in('engagement_id', [...engIdToPersonId.keys()]).eq('is_primary', true)
    .lte('effective_from', today).or(`effective_to.is.null,effective_to.gte.${today}`);
  for (const a of assignments ?? []) {
    const personId = engIdToPersonId.get(a.engagement_id);
    if (personId) {
      const desig = Array.isArray(a.designations) ? a.designations[0] : a.designations;
      designationByPerson.set(personId, { title: a.position_title, code: desig?.code, name: desig?.name });
    }
  }
}

// Identify steps going to TL/shift incharge type roles
const TL_CODES = new Set(['TL', 'ATL', 'TEAM_LEAD', 'ASST_TEAM_LEAD', 'ASSISTANT_TEAM_LEAD', 'SI', 'SHIFT_INCHARGE', 'SHIFT_IC', 'SHIFT_IC1', 'SHIFT_IC2']);
const tlSteps = [];
for (const step of pendingSteps ?? []) {
  const personId = personByUser.get(step.approver_user_id);
  const desig = personId ? designationByPerson.get(personId) : null;
  const code = String(desig?.code ?? '').toUpperCase().replace(/[\s-]+/g, '_');
  const name = String(desig?.name ?? '').toLowerCase();
  const isTL = TL_CODES.has(code) || name.includes('team lead') || name.includes('shift incharge') || name.includes('team-lead');
  if (isTL) {
    tlSteps.push({ step, approverName: profileMap.get(step.approver_user_id) ?? step.approver_user_id, designation: desig });
  }
}

console.log(`\n=== Pending leave steps routed to TL/Shift Incharge: ${tlSteps.length} ===`);
for (const { step, approverName, designation } of tlSteps) {
  console.log(`  request=${step.request_id} step=${step.step_order} approver="${approverName}" designation="${designation?.name ?? '?'}" (${designation?.code ?? '?'})`);
}

// 2. Find dark store pending leave requests and their approvers
// Dark store = business_line or location type — check via stations
const { data: darkStores } = await db.from('stations')
  .select('id,station_code,station_name')
  .eq('is_active', true)
  .ilike('station_name', '%dark%');
console.log(`\n=== Dark stores found: ${darkStores?.length ?? 0} ===`);
for (const s of darkStores ?? []) console.log(`  ${s.station_code} — ${s.station_name} (${s.id})`);

// Also check business_line = 'dark_store' or similar
const { data: darkStoreBiz } = await db.from('hr_work_assignments')
  .select('location_id,business_line').eq('business_line', 'dark_store').limit(5);
console.log(`\n=== Assignments with business_line=dark_store: ${darkStoreBiz?.length ?? 0} ===`);

console.log('\nDone.');
