type NilPeriod = {
  provider_id: string; station_id: string; provider_member_id: string;
  effective_from: string; effective_to: string | null;
};
const key = (station: string, provider: string, member: string) =>
  JSON.stringify([station, provider, member.trim().toUpperCase()]);

/** Index only permission-scoped periods; classify activity by its actual work date. */
export function indexPayoutNilMaps(periods: NilPeriod[]) {
  const indexed = new Map<string, NilPeriod[]>();
  for (const period of periods) {
    const identity = key(period.station_id, period.provider_id, period.provider_member_id);
    indexed.set(identity, [...(indexed.get(identity) ?? []), period]);
  }
  return (station: string, provider: string, member: string, date: string) =>
    (indexed.get(key(station, provider, member)) ?? []).some(period =>
      Boolean(period.effective_from && date) && period.effective_from <= date
      && (!period.effective_to || date <= period.effective_to));
}
