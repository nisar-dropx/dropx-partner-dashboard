'use server';
import {revalidatePath} from 'next/cache';
import {hasPermission,requirePagePermission,type AuthorizationContext} from '@/lib/authorization';
import {requireCompanyId} from '@/lib/company-scope';
import {currentProviderMappingPageCode} from '@/lib/provider-mapping-access';
import {supabaseAdmin as db} from '@/lib/supabase-admin';
import {bonusRuleError,type BonusRules} from '@/lib/da-attendance-rate-card';
import {istToday,nextMonth} from '@/lib/da-bonus-live';

function allowed(auth:AuthorizationContext,id:string){
  return auth.hasAllLocationAccess || auth.isMasterOwner || auth.roleCode==='OWNER'||auth.locationScopeIds.includes(id);
}
function refresh(){
  revalidatePath('/provider-id-mapping');
  revalidatePath('/master/payment-methods/incentives');
  revalidatePath('/payments/workforce-payouts');
  return '';
}
function invalid(r:BonusRules){
  return !r || typeof r.cutoff!=='string'||bonusRuleError(r);
}
export async function saveStationBonus(station:string,rules:BonusRules,version:string,enabled:boolean,cycle:string){
  const auth=await requirePagePermission('payment_methods',version?'edit':'add');
  const company_id=requireCompanyId(auth);
  if(cycle!==nextMonth(istToday()))return 'The bonus month has changed. Refresh before saving.';
  if(!db||!allowed(auth,station)||invalid(rules)||typeof enabled!=='boolean')return 'Check station access and all rules.';
  const [s,d]=await Promise.all([
    db.from('stations').select('id,provider_id,location_model_id').eq('id',station).eq('company_id',company_id).eq('is_active',true).single(),
    db.from('designations').select('id').eq('code','DA').eq('is_active',true).eq('company_id',company_id).single()
  ]);
  if(!s.data||!d.data)return 'Active DA designation and station required.';
  if(enabled){
    const legacy=await db.from('workforce_incentive_campaigns').select('station_id,location_model_id')
      .eq('company_id',company_id).eq('designation_id',d.data.id).eq('provider_id',s.data.provider_id)
      .eq('incentive_type','attendance').eq('status','active').gte('effective_to',nextMonth(istToday()));
    if(legacy.error||legacy.data.some(c=>(!c.station_id||c.station_id===station)&&(!c.location_model_id||c.location_model_id===s.data.location_model_id)))
      return 'Check overlapping attendance incentives before enabling this plan.';
  }
  const values={company_id,station_id:station,designation_id:d.data.id,starts_on:cycle,rules,enabled,updated_at:new Date().toISOString(),updated_by:String(auth.userId)};
  const query=version?db.from('da_bonus_plans').update(values).eq('company_id',company_id).eq('station_id',station)
    .eq('updated_at',version):db.from('da_bonus_plans').insert(values);
  const result=await query.select('id').single();
  if(result.error)return 'Plan changed or could not be saved. Refresh and check the station.';
  return refresh();
}

export async function saveMemberBonus(input:{mapping:string;station:string;worker:string;method:string;version:string;planVersion:string;cycle:string;mode:'off'|'station'|'custom';custom:BonusRules|null}){
  const auth=await requirePagePermission(currentProviderMappingPageCode(),'edit');
  const company_id=requireCompanyId(auth);
  const {mapping,station,worker,method,version,planVersion,mode,custom}=input;
  if(!db||!allowed(auth,station)||!['station','custom','off'].includes(mode)||mode==='custom'&&(!custom||invalid(custom)))return 'Check assignment and rules.';
  if(mode==='custom' && !hasPermission(auth,'payment_methods','edit'))return 'Payment master edit access required for custom rates.';
  const [p,m,w]=await Promise.all([
    db.from('da_bonus_plans').select('*').eq('company_id',company_id).eq('station_id',station).eq('enabled',true).eq('updated_at',planVersion).single(),
    db.from('field_executive_provider_mappings').select('*,payment_methods!inner(code,is_active)').eq('id',mapping).eq('company_id',company_id).eq('station_id',station)
      .eq('workforce_id',worker).eq('status','active').eq('payment_method_id',method).single(),
    db.from('workforce').select('designation_id,location_id').eq('id',worker).eq('company_id',company_id).eq('is_active',true).is('deleted_at',null).single()
  ]);
  const plan=p.data, row=m.data, pm=Array.isArray(row?.payment_methods)?row.payment_methods[0]:row?.payment_methods;
  if(!plan||!row||!w.data||!allowed(auth,w.data.location_id)||w.data.designation_id!==plan.designation_id||!pm?.is_active||
      !/^(PER_PACKET($|_)|MG_PER_(DAY|MONTH)$|FIXED_?PAY_PER_(DAY|MONTH))/.test(pm.code))return 'Check active DA, payment method and station. Refresh after saving the mapping.';
  const starts_on=nextMonth(istToday());
  if(starts_on!==input.cycle||starts_on<plan.starts_on)return 'The bonus month has changed. Refresh before saving.';
  if(row.effective_to && row.effective_to<starts_on || row.effective_from>starts_on)return 'Mapping must cover the first day of the next cycle.';
  if(!version&&mode==='off')return 'No assignment to remove.';
  const values={company_id,station_id:station,starts_on,plan_id:plan.id,workforce_id:worker,mapping_id:mapping,payment_method_id:method,
    provider_id:row.provider_id,provider_member_id:row.provider_member_id,custom_rules:mode==='custom'?custom:null,
    enabled:mode!=='off',updated_at:new Date().toISOString(),updated_by:String(auth.userId)};
  const query=version?db.from('da_bonus_assignments').update(values).eq('company_id',company_id).eq('mapping_id',mapping)
    .eq('workforce_id',worker).eq('payment_method_id',method).eq('updated_at',version):db.from('da_bonus_assignments').insert(values);
  const result=await query.select('id').single();
  if(result.error)return 'Already assigned elsewhere, changed or unable to save. Refresh and check the current assignment.';
  return refresh();
}
