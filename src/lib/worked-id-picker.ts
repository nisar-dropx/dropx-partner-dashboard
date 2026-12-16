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
