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
