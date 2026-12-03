export function workedIdProviderDays(from: string, to: string, shipments: any[], mappings: any[], people: any[], punches: any[] = [], visibleStations: Map<string,string> = new Map()) {
  const first = (x: any) => Array.isArray(x) ? x[0] : x;
  const workers = new Map<string, any>();
  for (const w of people) for (const id of [w.id, w.source_profile_id].filter(Boolean)) workers.set(id, w);
  const rows = [];
  for (let date = from; date <= to; date = new Date(Date.parse(date + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10)) {
    const source = shipments.filter(s => s.work_date === date);
    const plans = mappings.filter(m => m.effective_from <= date && (!m.effective_to || m.effective_to >= date)).map(m => {
      const w = workers.get(m.workforce_id || m.employee_id || m.contractor_id || m.field_executive_id);
      const method = first(m.payment_methods);
      return { id: m.id, workerId: w?.id || '', name: w?.full_name || 'Unmapped', dropxId: w?.dropx_id || '', client: first(m.providers)?.name || first(m.providers)?.code || '', method: (m.stationCode?m.stationCode+' · ':'')+(method?.name || 'Not configured'),
        rates: (method?.payment_method_components || []).filter((c: any) => c.is_active).map((c: any) => ({ code: c.component_code, label: c.label || c.component_code, schedule: c.pay_schedule, value: m.payment_values?.[c.component_code] ?? null })),
        threshold: Boolean(m.production_threshold_config?.enabled) };
    });
    const attendance = [...new Set(plans.map(p=>p.workerId).filter(Boolean))].map(workerId=>{
      const w=workers.get(workerId);
      const events=[...new Map(punches.filter(p=>p.punch_date===date && workers.get(p.account_id||p.field_executive_id||p.contractor_id||p.employee_id)?.id===workerId).map(p=>[p.id,p])).values()];
      return {workerId,name:w?.full_name||'',dropxId:w?.dropx_id||'',count:events.length,
        events:events.filter(p=>visibleStations.has(p.location_id)).map(p=>({time:p.punch_time,station:visibleStations.get(p.location_id)})).sort((a,b)=>String(a.time).localeCompare(String(b.time))),
        elsewhere:events.filter(p=>!visibleStations.has(p.location_id)).length};
    });
    rows.push({ date, attendance, stationBreakdown:[...new Set(source.map(s=>s.station_code).filter(Boolean))].map(code=>({station:code,deliveries:source.filter(s=>s.station_code===code).reduce((n,s)=>n+Number(s.total_delivery||0),0)})), deliveries: source.length ? source.reduce((n,s) => n + Number(s.total_delivery || 0),0) : null,
      returns: source.length ? source.reduce((n,s) => n + Number(s.c_return || 0),0) : null,
      mfn: source.length ? source.reduce((n,s) => n + Number(s.mfn || 0),0) : null,
      plans, conflict: new Set(plans.map(p => p.workerId).filter(Boolean)).size > 1 });
  }
  return rows.reverse();
}
