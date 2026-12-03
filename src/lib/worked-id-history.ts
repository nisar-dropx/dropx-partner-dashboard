// Saved decisions must remain visible even after their original evidence changes.
export const workedIdHistoryKey = (station: string, worker: string, date: string) => `${station}|${worker}|${date}`;

export function missingWorkedIdHistoryDays(reviews: any[], evidence: any[], workers: Map<string, any>) {
  const existing = new Set(evidence.map(p => workedIdHistoryKey(p.location_id,
    workers.get(p.account_id || p.field_executive_id || p.contractor_id || p.employee_id)?.id || '', p.punch_date)));
  return reviews.flatMap(r => {
    const key = workedIdHistoryKey(r.station_id, r.workforce_id, r.work_date);
    if (existing.has(key)) return [];
    existing.add(key);
    return [{ account_id: r.workforce_id, location_id: r.station_id, punch_date: r.work_date, punch_time: null, synthetic: true }];
  });
}

export function workedIdRowVisible(r: any, daily: boolean, deliveryGap: boolean, lowDelivery = false) {
  if (daily) return true;
  const fixed = r.hasFixedPay ?? r.hasPaySetup;
  if (deliveryGap) return fixed && r.ownDeliveries > 0 && r.punches === 0;
  if (lowDelivery) return fixed && r.ownDeliveries > 0 && r.ownDeliveries < 15;
  return r.version > 0 || (fixed && r.ownDeliveries === 0);
}
