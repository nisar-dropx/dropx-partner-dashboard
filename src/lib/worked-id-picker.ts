// Keep the payroll identity first; imported Amazon names are supporting evidence.
export function workedIdSourceLabel(source: any) {
  return [source.ownerDropxId, source.ownerName || source.provider_employee_name, source.provider_employee_id].filter(Boolean).join(' · ');
}
export function workedIdWorkerLabel(worker: any) {
  return [worker.dropxId, worker.name, [...new Set<string>(worker.providerIds || [])].join(', ')].filter(Boolean).join(' · ');
}
export function workedIdSourceKey(source: any) {
  return `${source.stationId || source.station_code || ""}|${source.client}|${source.provider_employee_id}|${source.ownerId}`;
}
export function workedIdEmptySources(row: any, sources: any[]) {
  if (!row.hasStationDeliveryData) return 'Delivery report is missing for this station and date. Refresh after import.';
  if (sources.length && sources.every(s => s.lockReason)) return 'All matching IDs are locked for payment. Review the payout lock first.';
  return 'No eligible alternative ID with recorded deliveries in the selected report on this date. Check the dated delivery report or ID mapping.';
}

// An imported ID belongs to its report station on the work date. The
// permanent mapping supplies the owner, never a second copy of this report.
export function workedIdReportSources(sources: any[], row: any, reportStation = row.stationId) {
  return sources.filter(s => s.work_date === row.date && s.stationId === reportStation &&
    s.ownerId !== row.workerId && s.counts.total_delivery > 0)
    .sort((a,b) => workedIdSourceLabel(a).localeCompare(workedIdSourceLabel(b)));
}
export function workedIdSourceBlock(s: any, row: any) {
  if (s.nilMapped) return 'Nill Map · Verify the dated mapping before allocation';
  if (s.mappingIssue || !s.ownerId) return 'Resolve the dated ID mapping first';
  if (s.lockReason) return 'Locked · ' + s.lockReason + ' · Check with Finance';
  const saved = row.shares?.find((a: any) => a.source_shipment_id === s.id);
  if (s.counts.total_delivery - Number(s.allocated?.total_delivery || 0) + Number(saved?.quantities?.total_delivery || 0) <= 0)
    return 'Already allocated · Check Final updates';
  return '';
}
export function workedIdSourceOption(s: any, row: any) {
  const reason = workedIdSourceBlock(s, row);
  const detail = [reason, s.provider_employee_name, s.station_code + ' · ' + s.client,
    s.counts.total_delivery + ' deliveries', s.counts.c_return ? s.counts.c_return + ' C-return' : '',
    s.counts.mfn ? s.counts.mfn + ' MFN' : '', s.mappedStations && 'Mapped ' + s.mappedStations, s.payMethod];
  return { value:s.id, label:workedIdSourceLabel(s), helper:detail.filter(Boolean).join(' · '), disabled:!!reason };
}

// A bulk selection must be unambiguous and usable on every selected day.
// Edits to a partial set must never clear an earlier draft on a missing day.
export function workedIdBulkOptions(days: {row:any; sources:any[]}[]) {
  const matches = new Map<string, {source:any; days:number; reason:string}>();
  for (const {row,sources} of days) {
    const byKey = new Map<string, any>();
    for (const s of sources) {
      const key = workedIdSourceKey(s);
      if (!matches.has(key)) matches.set(key,{source:s,days:0,reason:""});
      byKey.set(key, byKey.has(key) ? null : s);
    }
    for (const [key,s] of byKey) {
      const match=matches.get(key)!;
      const reason=s ? workedIdSourceBlock(s,row) : "Multiple reports for this ID";
      if (reason) match.reason ||= reason;
      else match.days++;
    }
  }
  return [...matches].map(([value,{source,days:count,reason}]) => ({
    value, label: workedIdSourceLabel(source), disabled: count !== days.length,
    helper: [reason, source.provider_employee_name, source.station_code, source.client,
      count + '/' + days.length + ' dates', count !== days.length && 'Choose per day below'].filter(Boolean).join(' · '),
  })).sort((a,b)=>Number(a.disabled)-Number(b.disabled) || a.label.localeCompare(b.label));
}

// The report ID is the unit of allocation. A provider can have several
// independent imports on one day, including reports at neighbouring stations.
export function workedIdDayReports(sources: any[], source: any) {
  const norm = (value: string) => String(value || '').trim().toUpperCase();
  const reports = new Map<string, any>();
  for (const s of sources) {
    if (s.work_date !== source.work_date || !source.ownerId || s.ownerId !== source.ownerId ||
        !norm(source.client) || norm(s.client) !== norm(source.client) ||
        !norm(source.provider_employee_id) || norm(s.provider_employee_id) !== norm(source.provider_employee_id)) continue;
    reports.set(s.id, s);
  }
  const rows = [...reports.values()].sort((a,b) => a.station_code.localeCompare(b.station_code));
  const total = rows.reduce((n,s) => n + Number(s.counts.total_delivery), 0);
  return {rows, total};
}

// Owner absence covers the whole day. Even a locked or Nill Map report can
// leave work outstanding, so use all visible day sources, not picker options.
export function workedIdOwnerRemainder(sources: any[], row: any, shares: any[], ownerId: string): {source: any; remaining: number}[] {
  if (!ownerId || !row.date) return [];
  const deliveries = (items: any[]) => new Map<string, number>(items.map(item => [
    item.source_shipment_id, Number(item.quantities?.total_delivery) || 0,
  ]));
  // Saving replaces only this recipient's shares. Other recipients keep theirs.
  const saved = deliveries(row.shares || []);
  const proposed = deliveries(shares);
  const seen = new Set<string>();
  const outstanding: {source: any; remaining: number}[] = [];
  for (const source of sources) {
    if (source.ownerId !== ownerId || source.work_date !== row.date || seen.has(source.id)) continue;
    seen.add(source.id);
    const others = Math.max(0, Number(source.allocated?.total_delivery || 0) - (saved.get(source.id) || 0));
    const remaining = Number(source.counts.total_delivery) - others - (proposed.get(source.id) || 0);
    if (remaining > 0) outstanding.push({source, remaining});
  }
  return outstanding;
}

export function workedIdShareSelectionError(shares: any[], sources: any[]) {
  if (shares.length > 10) return 'Choose up to 10 reports for one day.';
  const ids = new Set<string>();
  const ownerAnswers = new Map<string, boolean>();
  for (const share of shares) {
    const id = share.source_shipment_id;
    if (ids.has(id)) return 'This report is already selected.';
    ids.add(id);
    const s = sources.find(source => source.id === id);
    if (!s) return 'Source report changed. Reload.';
    if (typeof share.owner_worked !== 'boolean') continue;
    if (ownerAnswers.has(s.ownerId) && ownerAnswers.get(s.ownerId) !== share.owner_worked)
      return 'Use the same attendance answer for this ID owner on every report for the day.';
    ownerAnswers.set(s.ownerId, share.owner_worked);
  }
  return '';
}
