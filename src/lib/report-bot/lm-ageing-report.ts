import type {AgeingDigest} from './lm-dispatch-data';
import type {CellStyle} from './lm-report-image';

export function ageingBucketLabel(bucket:string) {
  return bucket==='1'?'1 day':bucket==='14+'?'15+ days':`${bucket} days`;
}
const money=(amount:number)=>amount.toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2});
/** The photo and message share the same complete bucket totals as the workbook. */
export function ageingReportTable(digest:Pick<AgeingDigest,'dayBuckets'|'byStation'>) {
  const stations=digest.byStation.map(station=>{
    const counts=digest.dayBuckets.map(bucket=>station.byDay[bucket]?.count||0);
    const cents=digest.dayBuckets.reduce((sum,bucket)=>sum+Math.round((station.byDay[bucket]?.amount||0)*100),0);
    return {station:station.stationCode,counts,total:counts.reduce((sum,n)=>sum+n,0),cents};
  }).sort((a,b)=>b.cents-a.cents||a.station.localeCompare(b.station));
  const total={station:'Grand total',counts:digest.dayBuckets.map((_,i)=>stations.reduce((sum,row)=>sum+row.counts[i],0)),total:stations.reduce((sum,row)=>sum+row.total,0),cents:stations.reduce((sum,row)=>sum+row.cents,0)};
  const entries=[...stations,total];
  return {
    columns:['Station',...digest.dayBuckets.map(ageingBucketLabel),'Total TIDs','Total value ₹'],
    rows:entries.map(row=>[row.station,...row.counts,row.total,money(row.cents/100)]),
    lines:entries.map(row=>`${row.station}: ${digest.dayBuckets.map((bucket,i)=>`${ageingBucketLabel(bucket)} ${row.counts[i]}`).join(' · ')} | Total ${row.total} TIDs · ₹${money(row.cents/100)}`),
  };
}
export function ageingReportCellStyle(column:string,value:string|number):CellStyle {
  if(!(Number(value)>0))return null;
  const shades:Record<string,CellStyle>={
    '1 day':{background:'#eff6ff',color:'#1e40af'},
    '2-3 days':{background:'#fef3c7',color:'#92400e'},
    '4-7 days':{background:'#ffedd5',color:'#9a3412'},
    '8-14 days':{background:'#fee2e2',color:'#991b1b'},
    '15+ days':{background:'#fecaca',color:'#7f1d1d'},
  };
  return shades[column]||null;
}
