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
  return 'No eligible alternative ID with recorded deliveries on this date across permitted locations. Check the dated delivery report or ID mapping.';
}
