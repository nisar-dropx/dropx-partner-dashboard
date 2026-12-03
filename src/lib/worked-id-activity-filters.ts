export function activityDeliveryBand(row: any) {
  return row.deliveries === null ? 'missing' : row.deliveries === 0 ? 'zero' : row.deliveries < 15 ? 'low' : 'regular';
}
export function activityBiometricStatus(row:any) {
  return !row.attendance?.length ? 'unmapped' : row.attendance.some((a:any)=>a.count>0) ? 'present' : 'missing';
}
export function filterWorkedIdActivity(rows:any[], filters:{dates:string[];stations:string[];biometric:string[];delivery:string[];query:string}) {
  const q=filters.query.trim().toLowerCase();
  return rows.filter(r=>(!filters.dates.length||filters.dates.includes(r.date))
    &&(!filters.stations.length||r.stationBreakdown.some((s:any)=>filters.stations.includes(s.station)))
    &&(!filters.biometric.length||filters.biometric.includes(activityBiometricStatus(r)))
    &&(!filters.delivery.length||filters.delivery.includes(activityDeliveryBand(r)))
    &&(!q||[r.date,...r.plans.flatMap((p:any)=>[p.name,p.dropxId,p.method]),...r.stationBreakdown.map((s:any)=>s.station)].join(' ').toLowerCase().includes(q)));
}
