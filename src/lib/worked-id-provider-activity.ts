import 'server-only';
import { supabaseAdmin } from './supabase-admin';
import { readAllRows } from './supabase-pagination';
import { workedIdProviderDays } from './worked-id-provider-days';
import { workedIdReadBatches } from './worked-id-read';

export async function loadWorkedIdProviderActivity(company: string, stationId: string, providerId: string, from: string, to: string, allowedStationIds: string[] | null = [stationId]) {
  if (!supabaseAdmin) throw Error('Database unavailable. Please retry.');
  if (!providerId.trim() || providerId.length > 120) throw Error('Select a valid provider ID.');
  const db = supabaseAdmin;
  const station = await db.from('stations').select('id,station_code').eq('company_id', company).eq('id',stationId).single();
  if (station.error || !station.data) throw Error('Station could not be verified. Please refresh.');
  let locationsQuery=db.from('stations').select('id,station_code').eq('company_id',company);
  if(allowedStationIds)locationsQuery=locationsQuery.in('id',allowedStationIds);
  const locations=await locationsQuery;if(locations.error)throw Error('Permitted locations could not be checked.');
  const visibleIds=new Set(locations.data.map(s=>s.id)),stationNames=new Map(locations.data.map(s=>[s.id,s.station_code]));
  if(!visibleIds.has(stationId))throw Error('Location access denied.');
  const [activity, mapping] = await Promise.all([
    readAllRows(db.from('cps_shipment_daily').select('id,work_date,station_code,provider_employee_name,total_delivery,c_return,mfn')
      .eq('company_id',company).in('station_code',locations.data.map(s=>s.station_code)).eq('provider_employee_id',providerId).gte('work_date',from).lte('work_date',to).order('id')),
    readAllRows(db.from('field_executive_provider_mappings')
      .select('id,station_id,workforce_id,employee_id,contractor_id,field_executive_id,effective_from,effective_to,payment_values,production_threshold_config,providers(code,name),payment_methods(name,payment_method_components(component_code,label,pay_schedule,is_active))')
      .eq('company_id',company).in('station_id',[...visibleIds]).eq('provider_member_id',providerId).in('status',['active','closed'])
      .lte('effective_from',to).or(`effective_to.is.null,effective_to.gte.${from}`).order('id')),
  ]);
  if (activity.error || mapping.error) throw Error('Provider activity or mapping could not be loaded. Please retry.');
  const ids = [...new Set((mapping.data || []).flatMap((m:any) => [m.workforce_id,m.employee_id,m.contractor_id,m.field_executive_id].filter(Boolean)))];
  const people: any[] = [];
  for (let i=0;i<ids.length;i+=40) {
    const batch=ids.slice(i,i+40).join(',');
    const result=await readAllRows(db.from('workforce').select('id,source_profile_id,full_name,dropx_id').eq('company_id',company).or(`id.in.(${batch}),source_profile_id.in.(${batch})`).order('id'));
    if(result.error) throw Error('Mapped associate details could not be verified. Please retry.');
    people.push(...result.data || []);
  }
  const identities=[...new Set(people.flatMap(w=>[w.id,w.source_profile_id].filter(Boolean)))];
  const punchResults=await workedIdReadBatches(identities,40,async batch=>{
    const ids=batch.join(',');
    const result=await readAllRows(db.from('attendance_punches')
      .select('id,account_id,employee_id,contractor_id,field_executive_id,punch_date,punch_time,location_id')
      .eq('company_id',company).eq('source','biometric').gte('punch_date',from).lte('punch_date',to)
      .or(['account_id','employee_id','contractor_id','field_executive_id'].map(k=>`${k}.in.(${ids})`).join(',')).order('id'));
    if(result.error)throw Error('Biometric evidence could not be checked. Please retry.');
    return result.data || [];
  });
  const rows=workedIdProviderDays(from,to,activity.data || [],(mapping.data || []).map(m=>({...m,stationCode:stationNames.get(m.station_id)})),people,punchResults.flat(),stationNames);
  // Direct workforce pay may supplement the provider mapping. Read only this
  // station's effective allocations; no payroll calculations are needed here.
  const workerIds=[...new Set(people.map(w=>w.id))];
  for(let i=0;i<workerIds.length;i+=40){
    const allocations=await readAllRows(db.from('workforce_payment_allocations')
      .select('id,workforce_id,effective_from,effective_to,payment_values,payment_components,payment_methods:payment_methods!workforce_payment_allocations_method_company_fk(name)')
      .eq('company_id',company).eq('station_id',stationId).in('workforce_id',workerIds.slice(i,i+40)).in('status',['active','closed'])
      .lte('effective_from',to).or(`effective_to.is.null,effective_to.gte.${from}`).order('id'));
    if(allocations.error) throw Error('Direct payment structure could not be loaded. Please retry.');
    for(const r of rows){
      const owners=new Set(r.plans.map(p=>p.workerId));
      for(const a of allocations.data || []) if(owners.has(a.workforce_id)&&a.effective_from<=r.date&&(!a.effective_to||a.effective_to>=r.date)){
        const w=people.find(p=>p.id===a.workforce_id);const method=Array.isArray(a.payment_methods)?a.payment_methods[0]:a.payment_methods;
        r.plans.push({id:a.id,workerId:w.id,name:w.full_name,dropxId:w.dropx_id,client:'Direct workforce pay',method:method?.name || 'Direct workforce pay',threshold:false,
          rates:(a.payment_components || []).map((c:any)=>({code:c.code || c.component_code,label:c.label || c.code || c.component_code,schedule:c.schedule || c.pay_schedule,value:a.payment_values?.[c.code || c.component_code] ?? null}))});
      }
    }
  }
  return { providerId, stationCode:station.data.station_code, scope:'Permitted stations', names:[...new Set((activity.data || []).map((s:any)=>s.provider_employee_name).filter(Boolean))], rows };
}
