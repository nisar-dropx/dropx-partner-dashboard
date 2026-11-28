import { dsrStatusCounts } from '../ops-pulse/dsr-statuses.ts';
export type DsrSourceRow = {total?:number;delivered:number;failed:number;rejected:number;oor:number;other?:number;otherStatuses?:Record<string,number>};
export type EodDsrRow = Record<string,string|number> & {Station:string;Assigned:number;Delivered:number;'Delivery failed':number;Rejected:number;'On road':number;'Source retries':number;'DSR %':string};

/** The entire dated assignment cohort is the denominator, including unresolved records. */
export function dsrSummary(station:string,rows:DsrSourceRow[]):EodDsrRow {
  const result:EodDsrRow={Station:station,Assigned:0,Delivered:0,'Delivery failed':0,Rejected:0,'On road':0,'Source retries':0,'DSR %':'—'};
  const count=(value:number|undefined)=>{if(value===undefined)return 0;if(!Number.isSafeInteger(value)||value<0)throw new Error('Invalid DSR source counts');return value;};
  for(const row of rows){
    const delivered=count(row.delivered),failed=count(row.failed),rejected=count(row.rejected),road=count(row.oor),other=count(row.other);
    const known=delivered+failed+rejected+road;
    const total=row.total===undefined?known+other:count(row.total);
    if(Object.values(row.otherStatuses||{}).reduce((n,v)=>n+count(v),0)>other)throw new Error('DSR state counts do not reconcile');
    if(total<known+other)throw new Error('DSR source totals do not reconcile');
    result.Assigned+=total;result.Delivered+=delivered;result['Delivery failed']+=failed;
    result.Rejected+=rejected;result['On road']+=road;result['Source retries']+=Math.max(0,total-known-other);
  }
  const states=dsrStatusCounts(rows);
  result['Source retries']+=states.SOURCE_PENDING||0;
  for(const [key,n] of Object.entries(states)) if(key!=='SOURCE_PENDING'){
    const label='Amazon: '+key.toLowerCase().replaceAll('_',' ').replace(/^./,c=>c.toUpperCase());result[label]=n;
  }
  result['DSR %']=result.Assigned?`${(100*result.Delivered/result.Assigned).toFixed(2)}%`:'—';
  return result;
}

export function dsrColumns(_rows:EodDsrRow[]):string[] {
  return ['Station','Assigned','Delivered','Attempted','Rejected','On road','DSR %'];
}
/** Report columns describe delivery outcomes. Warehouse states remain drill-down evidence. */
export function dsrReportRow(row:EodDsrRow):Record<string,string|number> {
  return Object.fromEntries(dsrColumns([row]).map(key=>[key,key==='Attempted'?row['Delivery failed']:row[key]??0]));
}
export function dsrReportNote(rows:EodDsrRow[]):string {
  const total=dsrGrandTotal(rows),remaining=total.Assigned-total.Delivered-Number(total['Delivery failed'])-total.Rejected-Number(total['On road']);
  return ['Attempted = unsuccessful delivery attempts.',remaining>0?`${remaining.toLocaleString('en-IN')} assigned shipments have no confirmed delivery attempt; included in assigned.`:'',Number(total['Source retries'])>0?`${total['Source retries']} awaiting source verification.`:''].filter(Boolean).join(' ');
}
export function dsrGrandTotal(rows:EodDsrRow[]):EodDsrRow {
  const total:EodDsrRow={Station:'Grand total',Assigned:0,Delivered:0,'Delivery failed':0,Rejected:0,'On road':0,'Source retries':0,'DSR %':'—'};
  for(const row of rows)for(const [key,value] of Object.entries(row))if(typeof value==='number')total[key]=Number(total[key]||0)+value;
  total['DSR %']=total.Assigned?(100*total.Delivered/total.Assigned).toFixed(2)+'%':'—';return total;
}
