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
  return Boolean(fixed && (r.crossStationReview || r.ownDeliveries === 0));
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

// Payment coverage and a manually saved attendance decision are distinct.
export function workedIdAdhocProcessed(r: any) {
  return /^Ad hoc (processed|paid) · /i.test(r.lockReason || '');
}

export function workedIdPending(r: any) {
  if (workedIdAdhocProcessed(r)) return false;
  if (r.crossStationReview) return !!r.crossStationPending;
  return (!r.resolvedByAllocation && ['pending', 'reopened'].includes(r.decision)) ||
    r.training?.status === 'pending' || Boolean(r.ownerAbsenceNeedsReview);
}

export function workedIdDailyNeedsReview(r: any) {
  if (r.lockReason || r.ownerExcluded || !workedIdPending(r)) return false;
  return Boolean(r.crossStationReview || (r.hasStationDeliveryData &&
    ((r.punches > 0 && !r.ownDeliveries) || (!r.punches && r.ownDeliveries > 0))));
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

// Indicators are prompts to review evidence, never a payout decision.
export function workedIdChecks(r:any) {
  const checks:string[] = [];
  if (r.crossStationPunch && !r.multipleFixedStations) checks.push(r.unlocatedPunch ? "Verify punch location" : "Punch and pay station differ");
  if (r.crossStationReport && !r.multipleFixedStations) checks.push("Delivery report and pay station differ");
  if (r.nilReports?.length) checks.push("Nill Map overlaps a dated ID");
  if (r.unlocatedPunch) checks.push("Punch location missing");
  if (r.excludedWithPunch) checks.push("ID owner marked absent despite punch · verify attendance");
  else if ((r.decision === "not_worked" || r.ownerExcluded) && (r.punches || r.linkedPunchStations?.length))
    checks.push("Absence with a biometric punch");
  if (workedIdAdhocProcessed(r) && ["worked","confirmed_work"].includes(r.decision))
    checks.push("Ad hoc payment and confirmed work");
  if (r.linkedPayConflict || r.multipleFixedStations) checks.push("Overlapping fixed pay · verify one station per date");
  else if (r.crossStationReview && !r.crossStationPunch && !r.crossStationReport) checks.push("Check the other fixed-pay mapping");
  return checks;
}

// Keep a cross-station mismatch in one queue and show one count per date.
export function workedIdStationQueue(r:any, crossView:boolean) {
  return crossView ? !!r.crossStationReview : !(r.crossStationDay && workedIdPending(r));
}
export function workedIdDayCount(rows:any[]) {
  return new Set(rows.map(r=>r.workerId+'|'+r.date)).size;
}
// Mapping candidates describe pay options. They do not multiply work evidence.
export function workedIdReviewDays(rows:any[]) {
  const grouped = new Map<string,any[]>();
  for(const row of rows){
    const key=row.workerId+"|"+row.date;
    if(!grouped.has(key))grouped.set(key,[]);
    grouped.get(key)!.push(row);
  }
  return [...grouped.values()];
}

export function workedIdStationMatch(r:any) {
  return r.punchSites?.length===1 && r.punchSites[0]===r.stationCode &&
    r.reportSites?.length===1 && r.workReports?.length===1 &&
    r.workReports[0].stationId===r.stationId && r.workReports[0].deliveries>0 &&
    r.workReports[0].deliveries===r.ownDeliveries && !r.unlocatedPunch;
}

export function workedIdStationHint(r:any) {
  if (r.lockReason) return "Locked · view details";
  if (!r.crossStationPending) return "View decision";
  if (r.nilReports?.length) return "Resolve Nill Map";
  if (r.bulkPeriods?.length) return "Verify imported attendance";
  if (r.training) return "Check training approval";
  if (r.version || r.shares?.length) return "Check existing review";
  if (!r.punchSites?.length || r.unlocatedPunch) return "Verify attendance";
  if (!r.reportSites?.length) return "Check work or missing report";
  if (r.punchSites.length>1 || r.reportSites.length>1) return "Verify split or transfer";
  if (!workedIdStationMatch(r)) return "Verify who worked and where";
  return "Punch and deliveries match";
}

export function workedIdMatchingDates(drafts:any[],stationId?:string) {
  const occupied=new Set(drafts.filter(d=>d.enabled||d.shares.length||d.reason?.trim()||d.decision).map(d=>d.row.workerId+"|"+d.row.date));
  return drafts.map(d=>{
    const r=d.row;
    const key=r.workerId+"|"+r.date;
    if (occupied.has(key) || (stationId && r.stationId!==stationId) ||
      !r.crossStationPending || !r.hasFixedPay || r.lockReason || r.reviewElsewhere ||
      r.nilReports?.length || r.bulkPeriods?.length || r.training || r.version ||
      !workedIdStationMatch(r)) return d;
    occupied.add(key);
    return {...d,enabled:true,decision:"confirmed_work"};
  });
}

// A payment lock is not a decision. Preserve actual final history even if a
// later publication makes it read-only. The originating station owns edits.
export function workedIdReviewStatuses(row: any): string[] {
  const locked = !!(row.lockReason || row.reviewElsewhere);
  const statuses = locked ? ["readonly"] : [];
  if (workedIdPending(row)) {
    if (!locked) statuses.push("pending");
  } else if (row.version || !locked) statuses.push("reviewed");
  return statuses;
}

export function workedIdReviewable(row: any): boolean {
  return !row.lockReason && !row.reviewElsewhere && workedIdPending(row);
}

export function workedIdShowEvidence(row: any, includeMissing: boolean): boolean {
  return includeMissing || !!(row.version || row.crossStationReview || row.hasStationDeliveryData || row.lockReason);
}

// A bulk operation can't choose between two pay stations. Keep both in the
// day review and ask the reviewer to select the correct station there.
export function workedIdBulkDays(days: any[][], allRows?: any[]): any[] {
  const ambiguous = new Set<string>();
  const key = (r:any) => r.workerId + "|" + r.date;
  if (allRows) for (const sites of workedIdReviewDays(allRows)) {
    if (sites.filter(r => !r.lockReason && !r.reviewElsewhere && r.hasPaySetup !== false).length > 1)
      ambiguous.add(key(sites[0]));
  }
  return days.flatMap(sites => {
    if (!sites.length || ambiguous.has(key(sites[0]))) return [];
    const available = sites.filter(r => !r.lockReason && !r.reviewElsewhere);
    return available.length === 1 ? available : [];
  });
}

export function workedIdReportDates(shipments: any[], stations: Map<string,any>, from: string, to: string) {
  const dates = new Map<string,{stationId:string,client:string,latest:string}>();
  for (const s of shipments) {
    const stationId = stations.get(s.station_code)?.id;
    if (!stationId || !s.work_date || s.work_date < from || s.work_date > to) continue;
    const client = String(s.client || "Other").trim();
    const key = stationId + "|" + client;
    if ((dates.get(key)?.latest || "") < s.work_date)
      dates.set(key, {stationId, client, latest:s.work_date});
  }
  return [...dates.values()];
}

export function workedIdLatestReports(dates: ReturnType<typeof workedIdReportDates>, scope: Set<string>) {
  const latest = new Map<string,string>();
  for (const {stationId,client,latest:day} of dates) {
    if (scope.has(stationId) && (latest.get(client) || "") < day) latest.set(client, day);
  }
  return [...latest].sort(([a],[b])=>a.localeCompare(b));
}
