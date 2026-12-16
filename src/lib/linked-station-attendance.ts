// A station family is not a blanket authorization to share attendance.
// Only an active XPT and its own same-provider EDSP can corroborate a date.
export function stationAttendanceLinks(stations: any[]) {
  const byId = new Map(stations.map(s => [s.id, s]));
  const links = new Map<string, Set<string>>();
  const model = (s: any) => s.modelCode || (Array.isArray(s.location_models) ? s.location_models[0] : s.location_models)?.code;
  for (const child of stations) {
    const parent = byId.get(child.parent_station_id);
    if (!parent?.is_active || !child.is_active || !parent.provider_id || parent.provider_id !== child.provider_id ||
        model(child) !== 'XPT' || model(parent) !== 'EDSP') continue;
    for (const [from,to] of [[child.id,parent.id],[parent.id,child.id]]) {
      if (!links.has(from)) links.set(from, new Set());
      links.get(from)!.add(to);
    }
  }
  return links;
}

// Reviewed attendance facts, manual regularizations and non-onsite work keep
// their explicit payroll location. A physical punch is indexed in one place.
export function biometricAttendanceStation(row:any,deliveryRole:boolean) {
  if (!deliveryRole || !row.in_time || !(row.punch_count>0) || row.status==="A" ||
      row.manual_in_request_id || row.manual_out_request_id ||
      (row.in_source && row.in_source!=="biometric") || row.work_mode!=="onsite") return row.location_id;
  return row.punch_in_location_id || row.location_id;
}
