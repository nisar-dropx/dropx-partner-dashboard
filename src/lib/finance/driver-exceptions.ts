export type ReviewDecision = 'awaiting'|'retain'|'revoke'|'reopen';
export type ReviewEvent = {event?:string;decision?:ReviewDecision;reason:string;confirmed_by:string|null;at:string;actor_id:string};
export type DriverException = {
 id:string;request_no:string;station_id:string;station:string;work_date:string;worker_id:string;name:string;dropx_id:string;home_station_id:string;home_station:string;
 remarks:string|null;replacement_amount:number|null;bank_status:string|null;request_status:string;active:boolean;station_eligible:boolean;pay_locked:boolean;
 fingerprint:string;review:ReviewEvent|null;history:ReviewEvent[];attendance_units:number|null;
 mappings:{station_id:string;station:string;pay_type:string;status:string;from:string;to:string|null;member_id:string|null}[];
 allocations:{station_id:string;status:string;from:string;to:string|null}[];
 attendance:{station:string;status:string;in:string|null;out:string|null;punches:number;minutes:number}[];
 production:{station:string;provider_id:string;activity:number;deliveries:number}[];
 affected_station_ids:string[];region:string;clusters:string[];can_resolve:boolean;
};
export const reasonLabels:Record<string,string>={station:'Station assignment mismatch',attendance:'Attendance conflicts with absence',work:'Delivery activity on absence date',name:'Name in remarks needs checking'};
const normalized=(s:string)=>s.toLowerCase().replace(/[^a-z\s]/g,' ').replace(/\s+/g,' ').trim();
// Only explicit named absence statements are candidates. Free-text alone never changes pay.
export function remarkedPerson(remarks:string|null):string|null {
 const text=(remarks||'').replace(/\s+/g,' ');
 const patterns=[/(?:regular\s+)?(?:odcd\s+|dcd\s+|jeeto\s+)?driver(?:s)?\s*[:,]?\s+([a-z][a-z .]{1,65}?)\s+(?:is\s+|was\s+)?on\s+leave/i,/(?:regular\s+)?DA\s*[:,]\s*([a-z][a-z .]{1,65}?)\s*[, ]+(?:being\s+|is\s+)?on\s+leave/i];
 for(const pattern of patterns){const m=text.match(pattern);if(m){const name=normalized(m[1]).replace(/^(name\s+)/,'');if(name&&name.split(' ').length<=4&&!/\b(is|was|will|be|as|our|the|a|regular|currently|staff|using|who|odcd|dcd|jeeto|vehicle|name)\b/.test(name))return name;}}
 return null;
}
export function exceptionReasons(r:DriverException):string[]{
 const reasons:string[]=[];
 if(!r.station_eligible)reasons.push('station');
 if((r.attendance_units??0)>0||r.attendance.some(a=>a.in||a.out||a.punches>0||a.minutes>0||['P','PRESENT','HD'].includes(a.status?.toUpperCase())))reasons.push('attendance');
 if(r.production.length)reasons.push('work');
 const other=remarkedPerson(r.remarks);const own=normalized(r.name).split(' ').filter(x=>x.length>2);
 if(other&&!other.split(' ').some(x=>own.includes(x))&&!normalized(r.name).replaceAll(' ','').includes(other.replaceAll(' ','')))reasons.push('name');
 return reasons;
}
export function exceptionStatus(r:DriverException):'open'|'awaiting'|'resolved'{
 if(!r.active||r.review?.decision==='retain')return 'resolved';
 return r.review?.decision==='awaiting'?'awaiting':'open';
}
export function isException(r:DriverException){return !r.active||!!r.review||r.history.length>0||exceptionReasons(r).length>0;}
export type FilterKey='region'|'cluster'|'station'|'month'|'person'|'reason';
export type ExceptionFilters=Record<FilterKey,string[]>;
export const emptyFilters=():ExceptionFilters=>({region:[],cluster:[],station:[],month:[],person:[],reason:[]});
export function dimensions(r:DriverException):Record<FilterKey,string[]>{return {region:[r.region||'Unmapped'],cluster:r.clusters.length?r.clusters:['Unmapped'],station:[r.station],month:[r.work_date.slice(0,7)],person:[`${r.name} · ${r.dropx_id}`],reason:exceptionReasons(r).map(x=>reasonLabels[x])};}
export function filterExceptions(rows:DriverException[],filters:ExceptionFilters,query:string,status:string,except?:FilterKey){
 const needle=query.trim().toLowerCase();
 return rows.filter(r=>(status==='all'||exceptionStatus(r)===status)&&(!needle||[r.request_no,r.station,r.name,r.dropx_id,r.home_station,r.remarks].join(' ').toLowerCase().includes(needle))&&(Object.keys(filters) as FilterKey[]).every(k=>k===except||!filters[k].length||dimensions(r)[k].some(v=>filters[k].includes(v))));
}
export function filterOptions(rows:DriverException[],filters:ExceptionFilters,query:string,status:string,key:FilterKey){
 return [...new Set([...filters[key],...filterExceptions(rows,filters,query,status,key).flatMap(r=>dimensions(r)[key])])].sort().map(value=>({value,label:value}));
}
export function withinResolutionScope(ids:string[],auth:{hasAllLocationAccess:boolean;locationScopeIds:string[]},access:{allowed:boolean;all:boolean;stations:string[]}){
 return access.allowed&&ids.length>0&&ids.every(id=>(auth.hasAllLocationAccess||auth.locationScopeIds.includes(id))&&(access.all||access.stations.includes(id)));
}
