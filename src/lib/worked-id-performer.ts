import 'server-only';
import {supabaseAdmin} from './supabase-admin';
import {readAllRows} from './supabase-pagination';
import {workedIdReadBatches} from './worked-id-read';
import {loadWorkedIdReview} from './worked-id-review-data';
import {providerMappingStationFamily} from './provider-first-mapping-view';
import {hasWorkedIdFixedSalary,workedIdCounts} from './worked-id-review';

export async function loadWorkedIdPerformers(company:string,station:string,worker:string,date:string,viewer:string,allowed:string[]|null,requestedDates?:string[]) {
 const db=supabaseAdmin!;
 const topology=await db.from('stations').select('id,station_code,parent_station_id,provider_id,location_models(code)').eq('company_id',company);
 if(topology.error)throw Error('Station relationships could not be checked. Please retry.');
 const family=providerMappingStationFamily(station,topology.data.map(s=>({...s,modelCode:(Array.isArray(s.location_models)?s.location_models[0]:s.location_models)?.code||''})))
  .filter(id=>!allowed||allowed.includes(id));
 if(!family.includes(station))throw Error('Location access denied.');
 const dates=[...new Set(requestedDates||[date])].sort();
 const data=await loadWorkedIdReview(company,family,dates[0],dates[dates.length-1],viewer,undefined,true,false,false,true);
 const sources=data.sources.filter(s=>s.ownerId===worker && s.stationId===station && dates.includes(s.work_date) && !s.mappingIssue);
 // Include allocations made outside this visible family in remaining counts.
 if(sources.length){
  const pages=await workedIdReadBatches(sources.map(s=>s.id),100,async ids=>readAllRows(db.from('workforce_worked_id_shares')
   .select('id,source_shipment_id,quantities,workforce_worked_id_reviews!inner(decision)')
   .eq('company_id',company).eq('workforce_worked_id_reviews.decision','worked').in('source_shipment_id',ids).order('id')));
  if(pages.some(p=>p.error))throw Error('Existing delivery allocation could not be verified.');
  const assigned=pages.flatMap(p=>p.data||[]);
  for(const s of sources){s.allocated=workedIdCounts({});for(const a of assigned)if(a.source_shipment_id===s.id)for(const k of Object.keys(s.allocated) as (keyof typeof s.allocated)[])s.allocated[k]+=Number(a.quantities?.[k]||0);}
 }
 const days=dates.map(date=>{
 const owner=data.rows.find(r=>r.workerId===worker && r.stationId===station && r.date===date);
 if(!owner)throw Error(`The dated ID mapping for ${date} is no longer available. Refresh the review.`);
 const candidates=data.rows.filter(r=>r.date===date && r.hasPaySetup && !r.lockReason && !r.reviewElsewhere)
  .filter(r=>r.workerId===worker||!r.training||!['pending','approved'].includes(r.training.status))
  .map(r=>({workerId:r.workerId,stationId:r.stationId,stationCode:r.stationCode,name:r.name,dropxId:r.dropxId,version:r.version,
   punches:r.punches,deliveries:r.ownDeliveries,decision:r.decision,method:r.payMethod,providerIds:r.providerIds}));
 // daily rows intentionally support variable pay elsewhere; restrict this flow
 // to candidates with dated fixed terms, independently of the UI selection.
 const fixedIds=new Set(data.rows.filter(r=>r.date===date&&r.canAllocate&&r.payPlans.some((p:any)=>hasWorkedIdFixedSalary(p.components,p.values))).map(r=>r.workerId+'|'+r.stationId));
 return {sources:sources.filter(s=>s.work_date===date).map(s=>({id:s.id,providerId:s.provider_employee_id,name:s.provider_employee_name,counts:s.counts,remaining:Math.max(0,s.counts.total_delivery-s.allocated.total_delivery)})),
  candidates:candidates.filter(r=>fixedIds.has(r.workerId+'|'+r.stationId)||(r.workerId===worker&&owner.hasPaySetup)),ownerId:worker,stationId:station,date};
 });
 return requestedDates?{days}:days[0];
}
