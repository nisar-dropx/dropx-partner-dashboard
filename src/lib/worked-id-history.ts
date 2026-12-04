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
  // Final updates is a shared, month-filtered history. A later punch, import or
  // transfer must not hide a decision or turn it into a new review elsewhere.
  if (r.version > 0) return true;
  const fixed = r.hasFixedPay ?? r.hasPaySetup;
  if (deliveryGap) return fixed && r.ownDeliveries > 0 && r.punches === 0;
  if (lowDelivery) return fixed && r.ownDeliveries > 0 && r.ownDeliveries < 15;
  return r.version > 0 || (fixed && r.ownDeliveries === 0);
}

/** Resolve once per associate/date, independent of which station/tab displays it. */
export function workedIdReviewByDay(reviews: any[]) {
  const result = new Map<string, any>();
  for (const review of reviews) {
    const key = `${review.workforce_id}|${review.work_date}`;
    const previous = result.get(key);
    if (previous && previous.id !== review.id) throw Error('Conflicting saved decisions were found for one day. Contact support before updating.');
    result.set(key, review);
  }
  return result;
}

export function workedIdPending(r: any) {
  return (!r.resolvedByAllocation && ['pending', 'reopened'].includes(r.decision)) ||
    r.training?.status === 'pending' || Boolean(r.ownerAbsenceNeedsReview);
}

export function workedIdDailyNeedsReview(r: any) {
  return !r.lockReason && !r.ownerExcluded && workedIdPending(r) && r.hasStationDeliveryData &&
    ((r.punches > 0 && !r.ownDeliveries) || (!r.punches && r.ownDeliveries > 0));
}

export function workedIdAllocationState(own: any[], assigned: Map<string, number>, absentOwners: Set<string>) {
  const total = own.reduce((n, s) => n + Number(s.total_delivery || 0), 0);
  const allocatedDeliveries = own.reduce((n, s) => n + (assigned.get(s.id) || 0), 0);
  // Check each source, not only the summed total: an invalid over-allocation
  // on one ID must never hide an unassigned second ID.
  const remainingDeliveries = own.reduce((n, s) => n + Math.max(0, Number(s.total_delivery || 0) - (assigned.get(s.id) || 0)), 0);
  return { allocatedDeliveries, remainingDeliveries,
    resolvedByAllocation: total > 0 && remainingDeliveries === 0 && own.some(s => absentOwners.has(s.id)) };
}
