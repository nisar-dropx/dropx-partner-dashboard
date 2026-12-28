/**
 * Who gets an IDfy background check (BGV), by designation and location model.
 *
 * Keep this file identical in all three repositories:
 *   Workforce-worker        src/idfy/bgv-policy.ts   (final gate before anything is sent to IDfy)
 *   dropx-hrms              src/lib/idfy-bgv-policy.ts
 *   dropx-partner-dashboard src/lib/idfy-bgv-policy.ts
 *
 * This is an allow-list: a designation that is not listed is not sent. A submission cannot be
 * cancelled at IDfy, so a role we are unsure about is held back rather than sent.
 *
 * Decided 28 Dec 2026:
 * - Flipkart (MDH, ODH): no on-the-road staff (Wish Master, Field Associate, Driver, van/DA roles).
 * - Amazon NOW: nobody below Shift Incharge (Picker, Part Time Picker, Loader, House Keeping).
 *   Quality Controller stays in.
 * - Delivery associates everywhere keep Amazon's own check.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

export type IdfyBgvProfileType = 'employee' | 'contractor' | 'workforce';

export type IdfyBgvDecision =
  | { required: true }
  | { required: false; reason: 'da_amazon_bgc' | 'bgv_not_required' | 'profile_not_found'; detail: string };

type Rule = { code: string; name: string; models: 'any' | readonly string[] };

const HO = 'DROPX_HO';

const RULES: readonly Rule[] = [
  // Amazon NOW stores: Shift Incharge and above, plus Quality Controller.
  { code: 'SIC', name: 'Shift Incharge', models: ['NOW'] },
  { code: 'QC', name: 'Quality Controller', models: ['NOW'] },
  { code: 'SM', name: 'Store Manager', models: ['NOW'] },
  { code: 'SI', name: 'Store Incharge', models: ['NOW'] },
  { code: 'PE', name: 'Process Expert', models: ['NOW'] },
  { code: 'SRSM', name: 'Senior Store Manager', models: ['NOW', HO] },

  // Stations and hubs.
  { code: 'SSA', name: 'Station Support Associate', models: ['EDSP', 'XPT', 'AMXL', 'MDH'] },
  { code: 'PTSSA', name: 'Part Time Station Support Associate', models: ['EDSP', 'XPT'] },
  { code: 'STM', name: 'Station Manager', models: ['EDSP', HO] },
  { code: 'AOM', name: 'Area Operations Manager', models: ['EDSP', HO] },
  { code: 'TL', name: 'Team Lead', models: ['EDSP', 'XPT', 'AMXL', 'MDH', 'ODH', 'FM', 'NOW'] },
  { code: 'ATL', name: 'Asst. Team Lead', models: ['EDSP', 'XPT', 'AMXL', 'MDH', 'ODH', 'FM', HO] },
  { code: 'RCR', name: 'Recruiter', models: ['EDSP', 'XPT', 'AMXL', 'MDH', 'ODH', 'NOW', HO] },
  { code: 'SRTR', name: 'Sorter', models: ['EDSP', 'XPT', 'AMXL', 'MDH', 'ODH', 'FM'] },
  { code: 'DR', name: 'Driver', models: ['EDSP', 'XPT', 'AMXL'] },
  { code: 'HK', name: 'House Keeping', models: ['EDSP', 'XPT', 'AMXL', 'MDH', 'ODH', 'FM', HO] },
  { code: 'HK_P', name: 'House Keeping', models: ['EDSP', 'XPT', 'AMXL', 'MDH', 'ODH', 'FM', HO] },

  // Head office and management roles: checked wherever the person is posted.
  { code: 'PGM', name: 'Program Manager', models: 'any' },
  { code: 'ACE', name: 'Accounts Executive', models: 'any' },
  { code: 'BH', name: 'Business Head', models: 'any' },
  { code: 'CM', name: 'City Manager', models: 'any' },
  { code: 'CLM', name: 'Cluster Manager', models: 'any' },
  { code: 'CT', name: 'Control Tower', models: 'any' },
  { code: 'CONTROL_TOWER_ASSOCIATE', name: 'Control Tower Associate', models: 'any' },
  { code: 'FLTM', name: 'Fleet Manager', models: 'any' },
  { code: 'FSD', name: 'Full Stack Developer', models: 'any' },
  { code: 'HRE', name: 'HR Executive', models: 'any' },
  { code: 'HRM', name: 'HR Head', models: 'any' },
  { code: 'NH', name: 'National Head', models: 'any' },
  { code: 'RM', name: 'Regional Manager', models: 'any' },
  { code: 'SLPM', name: 'SLP Manager', models: 'any' },
  { code: 'TC', name: 'Telecaller', models: 'any' },
  { code: 'FINMGR', name: 'Finance Manager', models: 'any' },
  { code: 'HLM', name: 'Head Operations - Last Mile', models: 'any' },
  { code: 'MANAGING_PARTNER', name: 'Managing Partner', models: 'any' },
  { code: 'OE', name: 'Operations Executive', models: 'any' },
  { code: 'SLPE', name: 'Security Loss & Prevention Executive', models: 'any' },
];

function normalizeCode(value: string | null | undefined): string {
  return String(value ?? '').trim().toUpperCase();
}

function normalizeName(value: string | null | undefined): string {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const BY_CODE = new Map(RULES.map((rule) => [rule.code, rule]));
const BY_NAME = new Map(RULES.map((rule) => [normalizeName(rule.name), rule]));

function isAmazonDaRole(code: string | null | undefined, name: string | null | undefined): boolean {
  return /\bDA\b|DELIVERY\s*ASSOCIATE/.test(`${code ?? ''} ${name ?? ''}`.toUpperCase());
}

/** Contractors store only the designation name, and older rows may store the code as text. */
function findRule(code: string | null | undefined, name: string | null | undefined): Rule | undefined {
  return BY_CODE.get(normalizeCode(code)) ?? BY_NAME.get(normalizeName(name)) ?? BY_CODE.get(normalizeCode(name));
}

export function decideIdfyBgv(input: {
  designationCode?: string | null;
  designationName?: string | null;
  modelCode?: string | null;
  isDeliveryAssociate?: boolean;
}): IdfyBgvDecision {
  if (input.isDeliveryAssociate || isAmazonDaRole(input.designationCode, input.designationName)) {
    return { required: false, reason: 'da_amazon_bgc', detail: 'IDfy BGV not required: delivery associates use the Amazon check.' };
  }
  const model = normalizeCode(input.modelCode);
  const rule = findRule(input.designationCode, input.designationName);
  if (rule && (rule.models === 'any' || rule.models.includes(model))) return { required: true };
  const role = String(input.designationName || input.designationCode || 'this designation').trim();
  return { required: false, reason: 'bgv_not_required', detail: `IDfy BGV not required for ${role} at ${model || 'an unknown location model'}.` };
}

function first<T>(value: T | T[] | null | undefined): T | null {
  return Array.isArray(value) ? (value[0] ?? null) : (value ?? null);
}

/**
 * Decide from the saved profile, not from what the caller sent, so every portal gets the same answer.
 * Throws when the database cannot be read; callers must not treat that as "required" at submission time.
 */
export async function resolveIdfyBgvForProfile(
  client: SupabaseClient,
  input: {
    companyId: string;
    profileType: IdfyBgvProfileType;
    profileId: string;
    designationCode?: string | null;
    designationName?: string | null;
    isDeliveryAssociate?: boolean;
  },
): Promise<IdfyBgvDecision> {
  const fromCaller = decideIdfyBgv(input);
  if (!fromCaller.required && fromCaller.reason === 'da_amazon_bgc') return fromCaller;

  const [table, columns] =
    input.profileType === 'employee'
      ? ['employees', 'designation_id,location_id']
      : input.profileType === 'contractor'
        ? ['contractors', 'designation,location_id']
        : ['workforce', 'designation,designation_id,location_id'];
  const profileResult = await client
    .from(table)
    .select(columns)
    .eq('company_id', input.companyId)
    .eq('id', input.profileId)
    .maybeSingle();
  if (profileResult.error) throw new Error(`BGV profile lookup failed: ${profileResult.error.message}`);
  const profile = profileResult.data as unknown as {
    designation?: string | null;
    designation_id?: string | null;
    location_id?: string | null;
  } | null;
  if (!profile) return { required: false, reason: 'profile_not_found', detail: 'IDfy BGV not sent: the profile no longer exists.' };

  const [designationResult, stationResult] = await Promise.all([
    profile.designation_id
      ? client.from('designations').select('code,name').eq('id', profile.designation_id).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    profile.location_id
      ? client.from('stations').select('is_ho,location_models(code)').eq('id', profile.location_id).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);
  if (designationResult.error) throw new Error(`BGV designation lookup failed: ${designationResult.error.message}`);
  if (stationResult.error) throw new Error(`BGV location lookup failed: ${stationResult.error.message}`);
  const designation = designationResult.data as { code?: string | null; name?: string | null } | null;
  const station = stationResult.data as unknown as {
    is_ho?: boolean | null;
    location_models?: { code?: string | null } | { code?: string | null }[] | null;
  } | null;

  return decideIdfyBgv({
    designationCode: designation?.code ?? null,
    designationName: designation?.name ?? profile.designation ?? null,
    modelCode: first(station?.location_models)?.code ?? (station?.is_ho ? HO : null),
  });
}
