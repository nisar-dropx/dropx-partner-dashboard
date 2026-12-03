import {getAuthorization,hasPermission} from '@/lib/authorization';
import {currentProviderMappingPageCode} from '@/lib/provider-mapping-access';
import {supabaseAdmin} from '@/lib/supabase-admin';
import {loadWorkedIdReview} from '@/lib/worked-id-review-data';
import {providerMappingStationFamily} from '@/lib/provider-first-mapping-view';
import {workedIdMonth,hasWorkedIdFixedSalary,workedIdErrorMessage} from '@/lib/worked-id-review';
import {readAllRows} from '@/lib/supabase-pagination';
import {workedIdReadBatches} from '@/lib/worked-id-read';
export const dynamic='force-dynamic';export const maxDuration=300;
const headers={'Cache-Control':'private, no-store'};
export async function POST(req:Request){try{
 if(req.headers.get('origin')!==new URL(req.url).origin)throw Error('Origin check failed.');
 const a=await getAuthorization();if(!a?.companyId||!hasPermission(a,currentProviderMappingPageCode(),'access'))throw Error('Location access denied.');
 if(!supabaseAdmin)throw Error('Database unavailable.');
 const p=await req.json(),period=workedIdMonth(p.month);
 if(!Array.isArray(p.rows)||!p.rows.length||p.rows.length>5000)throw Error('Select 1–5,000 cases to download.');
 const all=a.hasAllLocationAccess||a.isMasterOwner||a.roleCode==='OWNER';
 const stationIds=[...new Set<string>(p.rows.map((r:any)=>String(r.stationId)))];
 if(stationIds.some(id=>!all&&!a.locationScopeIds.includes(id)))throw Error('Location access denied.');
 if(p.rows.some((r:any)=>!/^\d{4}-\d{2}-\d{2}$/.test(r.date)||r.date<period.from||r.date>period.to))throw Error('Select dates within the selected month.');
 const topology=await supabaseAdmin.from('stations').select('id,station_code,parent_station_id,provider_id,location_models(code)').eq('company_id',a.companyId);
 if(topology.error)throw Error('Station relationships could not be checked.');
 const nodes=topology.data.map(s=>({...s,modelCode:(Array.isArray(s.location_models)?s.location_models[0]:s.location_models)?.code||''}));
 const families=new Map(stationIds.map(id=>[id,providerMappingStationFamily(id,nodes).filter(x=>all||a.locationScopeIds.includes(x))]));
 const scope=[...new Set([...families.values()].flat())];
 const data=await loadWorkedIdReview(a.companyId,scope,period.from,period.to,a.userId,undefined,true,false,false,true);
 const assigned=await readAllRows(supabaseAdmin.from('workforce_worked_id_shares').select('id,source_shipment_id,quantities,workforce_worked_id_reviews!inner(decision,work_date)').eq('company_id',a.companyId).eq('workforce_worked_id_reviews.decision','worked').gte('workforce_worked_id_reviews.work_date',period.from).lte('workforce_worked_id_reviews.work_date',period.to).order('id'));
 if(assigned.error)throw Error('Existing allocations could not be checked.');
 const used=new Map<string,number>();for(const s of assigned.data||[])used.set(s.source_shipment_id,(used.get(s.source_shipment_id)||0)+Number(s.quantities?.total_delivery||0));
 const workerIds=[...new Set<string>(p.rows.map((r:any)=>String(r.workerId)))];
 const people=(await workedIdReadBatches(workerIds,100,async ids=>{const r=await supabaseAdmin!.from('workforce').select('id,source_profile_id').eq('company_id',a.companyId!).in('id',ids);if(r.error)throw Error('Associate identity could not be checked.');return r.data;})).flat();
 const identities=new Map<string,string>();for(const w of people)for(const id of [w.id,w.source_profile_id].filter(Boolean))identities.set(id,w.id);
 const punches=(await workedIdReadBatches([...identities.keys()],40,async ids=>{const r=await readAllRows(supabaseAdmin!.from('attendance_punches').select('id,account_id,employee_id,contractor_id,field_executive_id,location_id,punch_date,punch_time').eq('company_id',a.companyId!).eq('source','biometric').gte('punch_date',period.from).lte('punch_date',period.to).or(['account_id','employee_id','contractor_id','field_executive_id'].map(k=>`${k}.in.(${ids.join(',')})`).join(',')).order('id'));if(r.error)throw Error('Biometric evidence could not be checked.');return r.data||[];})).flat();
 const punchesByDay=new Map<string,Map<string,any>>();for(const p of punches){const w=identities.get(p.account_id||p.field_executive_id||p.contractor_id||p.employee_id);if(!w)continue;const key=w+'|'+p.punch_date,events=punchesByDay.get(key)||new Map();events.set(p.id,p);punchesByDay.set(key,events);}
 const index=new Map(data.rows.map(r=>[r.stationId+'|'+r.workerId+'|'+r.date,r]));
 const rows=p.rows.map((ref:any)=>{
  const r=index.get(ref.stationId+'|'+ref.workerId+'|'+ref.date);if(!r)throw Error('A selected day changed. Refresh before downloading.');
  const candidates=data.rows.filter(c=>c.date===r.date&&families.get(r.stationId)!.includes(c.stationId)&&!c.lockReason&&!c.reviewElsewhere&&c.decision!=='not_worked'&&!['pending','approved'].includes(c.training?.status)&&c.canAllocate&&c.payPlans.some((plan:any)=>hasWorkedIdFixedSalary(plan.components,plan.values)))
   .map(c=>({workerId:c.workerId,stationId:c.stationId,version:c.version,label:`${c.dropxId} · ${c.name} · ${c.stationCode}`}));
  if(!candidates.some(c=>c.workerId===r.workerId))candidates.unshift({workerId:r.workerId,stationId:r.stationId,version:r.version,label:`${r.dropxId} · ${r.name} · ${r.stationCode}`});
  const sources=data.sources.filter(s=>s.ownerId===r.workerId&&s.stationId===r.stationId&&s.work_date===r.date&&!s.mappingIssue).map(s=>({id:s.id,counts:s.counts,remaining:Math.max(0,s.counts.total_delivery-(used.get(s.id)||0))}));
  const events=[...(punchesByDay.get(r.workerId+'|'+r.date)?.values()||[])];
  return {workerId:r.workerId,stationId:r.stationId,date:r.date,version:r.version,name:r.name,dropxId:r.dropxId,stationCode:r.stationCode,providerIds:r.providerIds,providerNames:r.providerNames,deliveries:r.ownDeliveries,punches:events.length,punchTimes:events.filter(p=>all||a.locationScopeIds.includes(p.location_id)).map(p=>p.punch_time).sort(),payMethod:r.payMethod,payTerms:r.payPlans.map((p:any)=>`${p.name}: ${Object.entries(p.values||{}).map(([k,v])=>`${k}=${v}`).join('; ')}`).join(' / '),decision:r.decision,reason:r.reason,updatedBy:r.updatedBy,updatedAt:r.updatedAt,lockReason:r.lockReason,candidates,sources,cReturn:sources.reduce((n,s)=>n+s.counts.c_return,0),mfn:sources.reduce((n,s)=>n+s.counts.mfn,0)};
 });
 return Response.json({rows,validated:true},{headers});
}catch(e){return Response.json({error:workedIdErrorMessage(e,'Could not prepare the bulk review.')},{status:400,headers});}}
