// Diagnose why payment approvals are failing platform-wide
// Checks: role_page_permissions, company_product_memberships, profiles for final approver roles
import { createClient } from '@supabase/supabase-js';
import { readFileSync } from 'fs';
import { resolve } from 'path';

const envPath = resolve('workers/dark-store-ppi/.env');
const env = Object.fromEntries(
  readFileSync(envPath, 'utf8').split('\n')
    .filter(l => l.includes('=') && !l.startsWith('#'))
    .map(l => { const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; })
);

const SUPABASE_URL = 'https://uimajyffojydenqsegjv.supabase.co';
const SUPABASE_KEY = env.SUPABASE_SERVICE_KEY;
if (!SUPABASE_KEY) { console.error('No SUPABASE_SERVICE_KEY found in workers/dark-store-ppi/.env'); process.exit(1); }

const db = createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: false } });

// 1. Find payment heads with their configured final approver role IDs
const { data: heads, error: headsErr } = await db
  .from('payment_heads')
  .select('id, name, final_approval_role_ids, final_approval_role_id, initial_approval_role_ids, initial_approval_role_id')
  .eq('is_active', true);
if (headsErr) { console.error('payment_heads error:', headsErr.message); process.exit(1); }

console.log('\n=== Payment Heads ===');
const allRoleIds = new Set();
for (const h of heads ?? []) {
  const finalIds = Array.isArray(h.final_approval_role_ids) ? h.final_approval_role_ids : (h.final_approval_role_id ? [h.final_approval_role_id] : []);
  const initIds = Array.isArray(h.initial_approval_role_ids) ? h.initial_approval_role_ids : (h.initial_approval_role_id ? [h.initial_approval_role_id] : []);
  for (const id of finalIds) allRoleIds.add(id);
  for (const id of initIds) allRoleIds.add(id);
  console.log(`  ${h.name}: final=[${finalIds.join(', ')}] initial=[${initIds.join(', ')}]`);
}

// 2. Look up the payment_approvals page id (via app_pages)
let { data: pageRow } = await db.from('app_pages').select('id, code').eq('code', 'payment_approvals').maybeSingle();
if (!pageRow) {
  // try without company_id filter (global page)
  ({ data: pageRow } = await db.from('app_pages').select('id, code').eq('code', 'payment_approvals').limit(1).maybeSingle());
}
console.log(`\n=== app_pages (payment_approvals) ===`);
console.log(`  page id: ${pageRow?.id ?? 'NOT FOUND'}`);

// Also get role names
const { data: roleRows } = await db.from('user_roles').select('id, name, code').in('id', [...allRoleIds]);
const roleName = id => roleRows?.find(r => r.id === id)?.name ?? id;

let editableRoles = new Set(allRoleIds); // fallback: treat all as editable if page not found
if (pageRow?.id) {
  const { data: rolePerms, error: rolePermsErr } = await db
    .from('role_page_permissions')
    .select('role_id, can_edit')
    .eq('page_id', pageRow.id)
    .in('role_id', [...allRoleIds]);
  if (rolePermsErr) { console.error('role_page_permissions error:', rolePermsErr.message); process.exit(1); }

  console.log('\n=== role_page_permissions for payment_approvals ===');
  editableRoles = new Set();
  for (const roleId of allRoleIds) {
    const perm = rolePerms?.find(r => r.role_id === roleId);
    if (perm?.can_edit) editableRoles.add(roleId);
    console.log(`  ${roleName(roleId)}: ${perm ? (perm.can_edit ? 'CAN EDIT ✓' : 'NO edit access ✗') : 'NOT IN TABLE ✗'}`);
  }
}

// 3. Check active memberships for these roles
const { data: memberships, error: membErr } = await db
  .from('company_product_memberships')
  .select('user_id, role_id, is_active, has_all_location_access, location_scope_ids')
  .in('role_id', [...allRoleIds]);
if (membErr) { console.error('memberships error:', membErr.message); process.exit(1); }

console.log('\n=== Memberships per role ===');
for (const roleId of allRoleIds) {
  const all = memberships?.filter(m => m.role_id === roleId) ?? [];
  const active = all.filter(m => m.is_active);
  const editable = editableRoles.has(roleId) ? '✓' : '✗ no edit';
  console.log(`  ${roleName(roleId)} [${editable}]: ${all.length} total, ${active.length} active`);
  for (const m of active) {
    console.log(`    user_id=${m.user_id} all_access=${m.has_all_location_access} scopes=${JSON.stringify(m.location_scope_ids)}`);
  }
}

// 3b. Check position approvers (org_positions + position_assignments)
const { data: positions } = await db
  .from('org_positions')
  .select('id, role_id, location_id')
  .in('role_id', [...allRoleIds]);
console.log(`\n=== org_positions for approver roles ===`);
console.log(`  ${positions?.length ?? 0} position(s) found`);
if (positions?.length) {
  const { data: assignments } = await db
    .from('position_assignments')
    .select('position_id, user_id, is_active')
    .in('position_id', positions.map(p => p.id));
  for (const pos of positions) {
    const assigns = assignments?.filter(a => a.position_id === pos.id) ?? [];
    const activeAssigns = assigns.filter(a => a.is_active);
    console.log(`  position ${pos.id} role=${roleName(pos.role_id)} location=${pos.location_id}: ${assigns.length} assignments, ${activeAssigns.length} active`);
  }
}

// 4. Check if those users' profiles are active AND have matching company_id
// Get the company_id from the memberships table
const { data: sampleMembership } = await db.from('company_product_memberships').select('company_id').limit(1).maybeSingle();
const companyId = sampleMembership?.company_id;
console.log(`\ncompany_id in use: ${companyId}`);

const activeUserIds = [...new Set(memberships?.filter(m => m.is_active).map(m => m.user_id).filter(Boolean) ?? [])];
if (activeUserIds.length) {
  const { data: profiles, error: profErr } = await db
    .from('profiles')
    .select('id, full_name, is_active, role_id, company_id')
    .in('id', activeUserIds);
  if (profErr) { console.error('profiles error:', profErr.message); process.exit(1); }

  console.log('\n=== Profiles for active members ===');
  for (const p of profiles ?? []) {
    const companyMatch = p.company_id === companyId ? '✓' : `✗ WRONG company_id=${p.company_id}`;
    console.log(`  ${p.full_name ?? p.id}: is_active=${p.is_active} company=${companyMatch} role_id=${p.role_id}`);
  }
  const wrongCompany = (profiles ?? []).filter(p => p.company_id !== companyId);
  if (wrongCompany.length) console.log(`\n!!! ${wrongCompany.length} profile(s) have wrong company_id — payment code filters by company_id and will miss them!`);
  const inactiveProfiles = (profiles ?? []).filter(p => !p.is_active);
  if (inactiveProfiles.length) {
    console.log(`\n!!! ${inactiveProfiles.length} profile(s) are is_active=false despite active membership:`);
    for (const p of inactiveProfiles) console.log(`  ${p.full_name ?? p.id}`);
  } else {
    console.log('\nAll profiles are active.');
  }
} else {
  console.log('\n!!! No active memberships found for any approver role!');
}

// 5. Find stations NOT covered by any active final approver
// Final role IDs used by most payment heads: 0a1e5edb, 2271ea22, d3fa37d9
const finalRoleIds = ['0a1e5edb-5e55-4777-b1bc-254b82caba1c', '2271ea22-862b-424c-8d11-21c45d271fe8', 'd3fa37d9-8c99-40f4-86cd-2aa147d2b8e7'];
const { data: finalMemberships } = await db
  .from('company_product_memberships')
  .select('user_id, role_id, has_all_location_access, location_scope_ids, is_active')
  .in('role_id', finalRoleIds)
  .eq('is_active', true);

const coveredStationIds = new Set();
for (const m of finalMemberships ?? []) {
  if (m.has_all_location_access) { console.log('\nFinal approver has all-location access — coverage is universal.'); break; }
  for (const id of m.location_scope_ids ?? []) coveredStationIds.add(id);
}

const { data: allStations } = await db.from('stations').select('id, station_code, station_name').eq('is_active', true);
const uncovered = (allStations ?? []).filter(s => !coveredStationIds.has(s.id));
console.log(`\n=== Stations NOT covered by any active final approver (${uncovered.length} of ${allStations?.length}) ===`);
for (const s of uncovered) console.log(`  ${s.station_code} — ${s.station_name} (${s.id})`);

// 6. Check payment_approver_exclusions
const { data: exclusions, error: exclErr } = await db
  .from('payment_approver_exclusions')
  .select('profile_id, location_id, effective_from, effective_until, is_active, workflow_code')
  .eq('is_active', true);
if (exclErr) {
  console.log(`\n=== payment_approver_exclusions ===`);
  console.log(`  Error or table missing: ${exclErr.message}`);
} else {
  console.log(`\n=== payment_approver_exclusions (active) ===`);
  if (!exclusions?.length) {
    console.log('  None.');
  } else {
    for (const e of exclusions) {
      console.log(`  profile_id=${e.profile_id} location=${e.location_id ?? 'ALL'} from=${e.effective_from} until=${e.effective_until ?? 'indefinite'} workflow=${e.workflow_code}`);
    }
  }
}

// 7. Check payment_head_approval_steps for key heads
const keyHeadNames = ['Van Fuel', 'Adhoc DA / WM', 'Adhoc Driver', 'Vehicle Repair / Tyre'];
const keyHeads = (heads ?? []).filter(h => keyHeadNames.includes(h.name));
if (keyHeads.length) {
  const { data: steps, error: stepsErr } = await db
    .from('payment_head_approval_steps')
    .select('payment_head_id, step_order, candidates, is_required')
    .in('payment_head_id', keyHeads.map(h => h.id))
    .order('step_order');
  console.log(`\n=== payment_head_approval_steps for key heads ===`);
  if (stepsErr) { console.log(`  Error: ${stepsErr.message}`); }
  else if (!steps?.length) { console.log('  NONE — these heads use legacy flat approval path'); }
  else {
    for (const s of steps) {
      const head = keyHeads.find(h => h.id === s.payment_head_id);
      console.log(`  ${head?.name ?? s.payment_head_id} step=${s.step_order} required=${s.is_required} candidates=${JSON.stringify(s.candidates)}`);
    }
  }
}

// 8. Find stations whose location_model_id is not covered by any step-3 final approver candidate
const coveredModelIds = new Set([
  'e21de8c9-e726-44a9-ac60-66eb5589d9fd','f7bc4129-cf4b-431f-b610-827c448cf379',
  'cf144453-2536-4865-9c7f-bbe78d86fc99','9e9d4230-c750-4bde-ba9f-5ef58b2e6546',
  '2b1c3bc3-06a1-487f-9a14-6b354f810f7c', // role 0a1e5edb
  'a362afbf-51c8-4f6a-8d53-a2ab658330f6', // role 2271ea22
  'ca744a94-252b-4a4e-82eb-d310d25b8a90','80a3552a-8f98-41a8-8447-4a7611abe7d9', // role d3fa37d9
]);

const { data: stationsWithModel } = await db.from('stations').select('id, station_code, station_name, location_model_id').eq('is_active', true);
const { data: locationModels } = await db.from('location_models').select('id, name').then(r => r, () => ({ data: null }));
const modelName = id => locationModels?.find(m => m.id === id)?.name ?? id;

console.log('\n=== Stations with uncovered location_model_id (step-3 final approver gap) ===');
const uncoveredByModel = (stationsWithModel ?? []).filter(s => s.location_model_id && !coveredModelIds.has(s.location_model_id));
const nullModel = (stationsWithModel ?? []).filter(s => !s.location_model_id);
if (!uncoveredByModel.length && !nullModel.length) {
  console.log('  All stations covered.');
} else {
  for (const s of uncoveredByModel) console.log(`  ${s.station_code} — model=${modelName(s.location_model_id)} (${s.location_model_id})`);
  if (nullModel.length) console.log(`  ${nullModel.length} station(s) have NO location_model_id: ${nullModel.map(s=>s.station_code).join(', ')}`);
}

// 9. Simulate approval routing for specific stations across all payment heads with steps
const testStationCodes = ['TTA5','TTB3','TCD4','TCC3'];
const { data: testStations } = await db.from('stations')
  .select('id, station_code, location_model_id')
  .in('station_code', testStationCodes);

// Get all payment heads that have steps
const { data: allApprovalSteps } = await db.from('payment_head_approval_steps')
  .select('payment_head_id, step_order, candidates, is_required')
  .order('step_order');
const steppedHeadIds = [...new Set((allApprovalSteps ?? []).map(s => s.payment_head_id))];
const { data: steppedHeads } = await db.from('payment_heads').select('id, name').in('id', steppedHeadIds).eq('is_active', true);

// Pre-fetch all memberships for candidate roles
const allCandidateRoleIds = [...new Set((allApprovalSteps ?? []).flatMap(s => s.candidates.map(c => c.role_id)))];
const { data: allMembs } = await db.from('company_product_memberships')
  .select('user_id, role_id, has_all_location_access, location_scope_ids, is_active')
  .in('role_id', allCandidateRoleIds).eq('is_active', true);

// Pre-fetch exclusions
const excludedProfileIds = new Set((exclusions ?? []).map(e => e.profile_id));

for (const station of testStations ?? []) {
  console.log(`\n=== ${station.station_code} (model=${station.location_model_id}) ===`);
  for (const head of steppedHeads ?? []) {
    const steps = (allApprovalSteps ?? []).filter(s => s.payment_head_id === head.id).sort((a,b) => a.step_order - b.step_order);
    let blocked = null;
    for (const step of steps) {
      const applicable = step.candidates.filter(c => {
        const models = c.location_model_ids ?? [];
        return !models.length || models.includes(station.location_model_id);
      });
      let stepHasApprover = false;
      for (const c of applicable) {
        const membs = (allMembs ?? []).filter(m => m.role_id === c.role_id);
        const covered = membs.filter(m => {
          if (excludedProfileIds.has(m.user_id)) return false;
          if (c.scope === 'company') return true;
          return m.has_all_location_access || (m.location_scope_ids ?? []).includes(station.id);
        });
        if (covered.length) { stepHasApprover = true; break; }
      }
      if (stepHasApprover) break;
      if (!step.is_required) continue;
      blocked = step;
      break;
    }
    if (blocked) {
      console.log(`  *** BLOCKED: ${head.name} at step ${blocked.step_order} (required, no approver)`);
      for (const c of blocked.candidates) {
        const models = c.location_model_ids ?? [];
        const modelMatch = !models.length || models.includes(station.location_model_id);
        const membs = (allMembs ?? []).filter(m => m.role_id === c.role_id);
        const covered = membs.filter(m => !excludedProfileIds.has(m.user_id) && (c.scope === 'company' || m.has_all_location_access || (m.location_scope_ids ?? []).includes(station.id)));
        console.log(`    role=${roleName(c.role_id)} scope=${c.scope} modelMatch=${modelMatch} activeMembers=${membs.length} coverStation=${covered.length}`);
      }
    }
  }
}

console.log('\nDone.');
