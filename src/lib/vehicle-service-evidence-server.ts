import { supabaseAdmin } from '@/lib/supabase-admin';
import type { AdhocDriverDetails, VehicleServiceEvidence } from '@/lib/adhoc-driver';

/** Call only after authorizing access to the payment request. */
export async function loadVehicleServiceEvidence(companyId: string, driver: AdhocDriverDetails | null) {
  if (driver?.reason_key !== 'vehicle_service' || !driver.vehicle_id) return null;
  if (!supabaseAdmin) return { evidence: null, error: 'Fleet history is unavailable.' };
  const result = await supabaseAdmin.rpc('payment_vehicle_service_episodes', { p_company: companyId, p_vehicle: driver.vehicle_id })
    .then(result => result, () => ({ data: null, error: { message: 'Fleet history unavailable' } }));
  if (result.error) return { evidence: null, error: 'Unable to refresh Fleet history. Saved request evidence is shown below.' };
  const start = Date.parse(`${driver.work_date}T00:00:00+05:30`);
  const matches = (result.data as { episode_id: string; started_at: string; ended_at: string | null; evidence: VehicleServiceEvidence }[] ?? [])
    .filter(episode => driver.service_episode_id ? episode.episode_id === driver.service_episode_id
      : Date.parse(episode.started_at) < start + 86400000 && (!episode.ended_at || Date.parse(episode.ended_at) > start));
  return matches.length === 1 ? { evidence: matches[0].evidence, error: null }
    : { evidence: null, error: 'No single Fleet episode can be verified for this request. Review the saved evidence.' };
}
