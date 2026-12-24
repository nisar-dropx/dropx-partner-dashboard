import {ownLossRecoveryEstimate} from "@/lib/own-loss-recovery";
import {assignedBonuses,assignedTerms,bonusActivity,evaluateAssignment,bonusLine} from '../../../../../../src/lib/da-bonus-live';
import { loadRouteDistanceContext } from '../../../../../../src/lib/workforce-route-distance-data';
import { kilometreRate, isKilometreField } from '../../../../../../src/lib/workforce-route-distance';
import { ownRouteFuel } from '@/lib/own-route-fuel';
import {paymentMappingForDay} from "@/lib/workforce-payment-mapping";
import {personalPaymentCard} from '@/lib/personal-payment-card';
import {workforcePaymentMonth} from "@/lib/workforce-payment-period";
import { NextResponse } from "next/server";
import { requireConnectAccount, type ConnectAccount } from "../../../../src/lib/connect-auth";
import { supabaseAdmin } from "../../../../src/lib/supabase-admin";
import {loadOwnAdjustmentLedger} from '@/lib/workforce-own-adjustments';
import {loadOwnAdvanceDeduction} from '@/lib/own-advance-deduction';
import {loadOwnLossDue} from '@/lib/own-loss-due';
import {allocateOwnDailyCards,type DailyCardSource} from '@/lib/workforce-daily-card';
import {ownIncentives,type IncentiveAttendance,type IncentiveSource,type OwnCampaign} from '@/lib/workforce-own-incentives';
import {assertNoProviderDirectOverlap} from '@/lib/direct-workforce-payment';
import {attendanceIdentityFilter,loadDirectPaymentContext,paymentMethodById,resolveCanonicalPaymentWorker} from '@/lib/direct-workforce-payment-data';
import {calculateProviderAttendancePayments,hasProviderAttendanceComponents,type ProviderAttendanceMapping,type ProviderAttendanceRecord} from '@/lib/provider-attendance-payment';
import {
  aggregateShipmentDeliveriesByWorkforceDay,
  shipmentAttendanceRecord,
  workforceAttendanceCaptureSettingForDate
} from '../../../../../../src/lib/workforce-attendance-capture.ts';
import {allocateCombinedProductionThresholds} from '../../../../../../src/lib/workforce-production-threshold.ts';

export const dynamic='force-dynamic';

function db() { if (!supabaseAdmin) throw new Error("Database configuration is unavailable."); return supabaseAdmin; }
function first<T>(value: T | T[] | null | undefined) { return Array.isArray(value) ? value[0] : value ?? null; }
function metricValue(row: Record<string, unknown>, source: string) {
  const number = (key: string) => Number(row[key] ?? 0);
  if (source === "amazon_delivery") return number("amazon_delivery");
  if (source === "swa_delivery") return number("swa_delivery");
  if (source === "total_delivery") return number("total_delivery") || number("amazon_delivery") + number("swa_delivery");
  if (source === "customer_return") return number("c_return");
  if (source === "seller_pickup") return number("mfn");
  if (source === "seller_return") return number("mfn_return");
  return 0;
}
function mappingMethod(mapping: any) { return first(mapping?.payment_methods); }
function componentField(component: any) { return first(component?.payment_fields); }
function productionComponents(mapping: any) {
  const method: any = mappingMethod(mapping);
  return (method?.payment_method_components ?? []).filter((component: any) => {
    const field: any = componentField(component);
    return component.is_active !== false && (component.component_type === "production" || field?.field_type === "production" || field?.calculation_type === "count_x_rate");
  });
}
function productionRulesFor(mapping: any, station: any, allocations: any[]) {
  return productionComponents(mapping).flatMap((component: any, index: number) => {
    const field: any = componentField(component);
    const code = String(component.component_code || field?.code || "").trim();
    if (!code || isKilometreField(code)) return [];
    const matching = allocations.filter((allocation: any) => {
      const allocatedField: any = first(allocation.payment_fields);
      return allocation.provider_id === mapping.provider_id
        && (!allocation.provider_model_id || allocation.provider_model_id === station?.location_model_id)
        && String(allocatedField?.code ?? "").trim().toUpperCase() === code.toUpperCase();
    }).sort((left: any, right: any) => Number(Boolean(right.provider_model_id)) - Number(Boolean(left.provider_model_id)));
    const metric: any = first(matching[0]?.provider_production_metrics);
    const source = String(metric?.source_key ?? field?.calculation_source ?? "").trim();
    if (!source) return [];
    const rate = Number(mapping.payment_values?.[code] ?? Object.entries(mapping.payment_values ?? {}).find(([key]) => key.trim().toUpperCase() === code.toUpperCase())?.[1] ?? 0);
    if (!Number.isFinite(rate) || rate < 0) throw new Error("Your provider production rate is invalid. Contact Workforce.");
    return [{ code, label: String(component.label || field?.label || code), source, rate, order: Number(component.sort_order ?? index) }];
  });
}
function validMonth(value: string | null) {
  const current = workforcePaymentMonth().from.slice(0, 7);
  if (value && !/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) throw new Error("Choose a valid month.");
  if (value && value > current) throw new Error("Choose the current month or an earlier month.");
  return value || current;
}
function todayKolkata() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}
function datesBetween(from:string,to:string){
  const dates:string[]=[];
  for(let cursor=new Date(`${from}T00:00:00Z`);cursor<=new Date(`${to}T00:00:00Z`);cursor.setUTCDate(cursor.getUTCDate()+1))dates.push(cursor.toISOString().slice(0,10));
  return dates;
}

export async function GET(request: Request) {
  try {
    const url = new URL(request.url); const accountId = String(url.searchParams.get("accountId") ?? "").trim(); const profileType = String(url.searchParams.get("profileType") ?? "").trim() as ConnectAccount["profileType"];
    if (!accountId || !profileType) throw new Error("Select your workforce account.");
    const account = await requireConnectAccount(profileType, accountId);
    if (account.workspace !== "workforce" || !account.pageAccess.includes("earnings")) throw new Error("My Earnings is not enabled for this account.");
    const month = validMonth(url.searchParams.get("month")); const from = `${month}-01`; const end = new Date(`${from}T00:00:00Z`); end.setUTCMonth(end.getUTCMonth() + 1); end.setUTCDate(0); const monthEnd = end.toISOString().slice(0, 10); const to = month === workforcePaymentMonth().from.slice(0, 7) ? [todayKolkata(), monthEnd].sort()[0] : monthEnd;
    const workforce = await resolveCanonicalPaymentWorker(account);
    const columns:Record<string,string>={contractor:"contractor_id",employee:"employee_id",field_executive:"field_executive_id"};
    const filters=account.profileType==="workforce" ? [`workforce_id.eq.${account.id}`] : columns[account.profileType] ? [`and(workforce_id.is.null,${columns[account.profileType]}.eq.${account.id})`] : [];
    if(account.profileType==="workforce"&&workforce?.source_profile_id&&workforce.source_profile_type&&columns[workforce.source_profile_type])filters.push(`and(workforce_id.is.null,${columns[workforce.source_profile_type]}.eq.${workforce.source_profile_id})`);
    // Only the server-resolved workforce record for this exact company and source identity.
    if(account.profileType!=='workforce' && columns[account.profileType] && workforce?.id &&
      workforce.source_profile_type===account.profileType && workforce.source_profile_id===account.id)filters.push(`workforce_id.eq.${workforce.id}`);
    const identityFilter=filters.length ? filters.join(","):"id.eq.00000000-0000-0000-0000-000000000000";
    const mappingResult = await db().from("field_executive_provider_mappings").select("id,provider_member_id,station_id,provider_id,workforce_id,contractor_id,employee_id,field_executive_id,payment_method_id,payment_values,production_threshold_config,pay_type,effective_from,effective_to,status,providers(name,code),stations(station_code),payment_methods(id,name,production_threshold_config,payment_method_components(component_code,component_type,label,pay_schedule,sort_order,is_active,payment_fields(code,label,field_type,pay_schedule,calculation_type,calculation_source)))").eq("company_id", account.companyId).neq("status", "cancelled").lte("effective_from",to).or(`effective_to.is.null,effective_to.gte.${from}`).or(identityFilter);
    if (mappingResult.error) throw new Error(mappingResult.error.message);
    const mappings = mappingResult.data ?? []; const stationIds = [...new Set(mappings.map((row) => row.station_id).filter(Boolean))]; const memberIds = [...new Set(mappings.map((row) => row.provider_member_id).filter(Boolean))];
    const direct = await loadDirectPaymentContext({companyId:account.companyId,workforceId:workforce?.id??null,from,to,employmentFrom:workforce?.date_of_join,employmentTo:workforce?.last_working_date,sourceProfileId:workforce?.source_profile_id,sourceProfileType:workforce?.source_profile_type});
    assertNoProviderDirectOverlap({allocations:direct.allocations,mappings,from,to});
    const [stationsResult, metricsResult, allocationsResult, rateCardsResult, adjustments, campaignResult, attendanceResult] = await Promise.all([
      stationIds.length ? db().from("stations").select("id,station_code,location_model_id").eq("company_id", account.companyId).in("id", stationIds) : Promise.resolve({ data: [], error: null }),
      memberIds.length ? db().from("workforce_payout_shipment_facts").select("id,provider_employee_id,work_date,station_code,client,total_activity,amazon_delivery,swa_delivery,total_delivery,c_return,mfn,mfn_return,delivery_assigned_count").eq("company_id", account.companyId).in("provider_employee_id", memberIds).gte("work_date", from).lte("work_date", to) : Promise.resolve({ data: [], error: null }),
      db().from("payment_field_provider_metrics").select("provider_id,provider_model_id,provider_production_metrics(source_key),payment_fields(code,label,field_type)").eq("company_id", account.companyId),
      db().from("workforce_rate_cards").select("id,provider_id,station_id,designation_id,pay_type,effective_from,effective_to,delivery_rate,return_rate,mfn_rate,mfn_return_rate,fuel_rate,fixed_amount,guarantee_amount,status,approved_at").eq("company_id", account.companyId).neq("status", "draft").lte("effective_from", to).or(`effective_to.is.null,effective_to.gte.${from}`),
      loadOwnAdjustmentLedger(db(),account,from,to),
      db().from('workforce_incentive_campaigns').select('id,company_id,code,name,provider_id,location_model_id,station_id,designation_id,incentive_type,cycle_type,metric,calculation_type,threshold_value,rate_value,flat_amount,maximum_amount,minimum_activity,reporting_time,minimum_present_days,allowed_late_days,attendance_required,reporting_time_required,attendance_threshold_type,maximum_absent_days,attendance_reward_type,tiers,effective_from,effective_to,status,approved_at').eq('company_id',account.companyId).neq('status','draft').lte('effective_from',to).gte('effective_to',from),
      workforce?.id && mappings.length ? db().from("workforce_payout_attendance_facts").select('id,workforce_id,in_source,manual_in_request_id,punch_in_location_id,location_id,station_code,punch_date,status,in_time,out_time,manual_out_request_id,out_source,punch_out_location_id,work_minutes').eq('company_id',account.companyId).or(attendanceIdentityFilter(workforce)).gte('punch_date',from).lte('punch_date',to).order('punch_date') : Promise.resolve({data:[],error:null})
    ]);
    const error = stationsResult.error?.message || metricsResult.error?.message || allocationsResult.error?.message || rateCardsResult.error?.message || attendanceResult.error?.message; if (error) throw new Error(error);
    if(campaignResult.error)throw new Error('Your incentive estimate could not be verified. Refresh before relying on earnings.');
    if((attendanceResult.data??[]).length>=1000)throw new Error('Too many attendance records to reconcile safely. Contact Workforce.');
    const stationById = new Map((stationsResult.data ?? []).map((row) => [row.id, row])); const dailyByMember = new Map<string, Array<Record<string, unknown>>>();
    (metricsResult.data ?? []).forEach((row) => dailyByMember.set(String(row.provider_employee_id), [...(dailyByMember.get(String(row.provider_employee_id)) ?? []), row as Record<string, unknown>]));
    if(mappings.length>=1000 || (metricsResult.data ?? []).length>=1000 || (allocationsResult.data ?? []).length>=1000 || (rateCardsResult.data ?? []).length>=1000 || (campaignResult.data??[]).length>=1000) throw new Error("Too many earning records to reconcile safely. Please contact Workforce.");
    const attendanceIncentiveRows=(attendanceResult.data??[]).flatMap((record:any):IncentiveAttendance[]=>{
      const date=String(record.punch_date??'');
      const stationCode=String(record.station_code??'').trim().toUpperCase();
      const matching=mappings.filter((mapping:any)=>String(mapping.effective_from??'')<=date&&(!mapping.effective_to||String(mapping.effective_to)>=date))
        .filter((mapping:any)=>record.location_id?String(mapping.station_id)===String(record.location_id):stationCode?String(stationById.get(mapping.station_id)?.station_code??'').trim().toUpperCase()===stationCode:true);
      if(matching.length!==1)return [];
      const mapping:any=matching[0],station:any=stationById.get(mapping.station_id);
      return [{id:String(record.id),work_date:date,provider_id:String(mapping.provider_id),station_id:String(mapping.station_id),location_model_id:station?.location_model_id??null,in_time:record.in_time?String(record.in_time):null}];
    });
    for(const mapping of mappings as any[]){
      const activeFrom=[from,String(mapping.effective_from??from)].sort().at(-1)!;
      const activeTo=[to,String(mapping.effective_to??to)].sort().at(0)!;
      const station:any=stationById.get(mapping.station_id);
      if(activeFrom>activeTo||!station)continue;
      for(const date of datesBetween(activeFrom,activeTo))attendanceIncentiveRows.push({id:`mapping:${mapping.id}:${date}`,work_date:date,provider_id:String(mapping.provider_id),station_id:String(mapping.station_id),location_model_id:station.location_model_id??null,in_time:null});
    }
    const incentives=ownIncentives({companyId:account.companyId,canonical:Boolean(workforce?.id),designationId:workforce?.designation_id??null,from,to,campaigns:(campaignResult.data??[]) as OwnCampaign[],attendance:attendanceIncentiveRows,sources:(metricsResult.data??[]).flatMap(row=>{
      const mapping=paymentMappingForDay(mappings,row);
      const station=stationById.get(mapping?.station_id);
      return mapping?[{...row,provider_id:mapping.provider_id,station_id:mapping.station_id,location_model_id:station?.location_model_id??null} as IncentiveSource]:[];
    })});
    const cards = (rateCardsResult.data ?? []).filter(card=>card.status==="active" || (["paused","closed"].includes(card.status) && card.approved_at && card.effective_to));
    const cardFor = (mapping: any, workDate: string) => personalPaymentCard(mapping) ?? cards
      .filter((card: any) => card.provider_id === mapping.provider_id && (!card.station_id || card.station_id === mapping.station_id) && (!card.designation_id || card.designation_id === workforce?.designation_id) && String(card.effective_from) <= workDate && (!card.effective_to || String(card.effective_to) >= workDate))
      .sort((left: any, right: any) => ((right.station_id ? 2 : 0) + (right.designation_id ? 1 : 0)) - ((left.station_id ? 2 : 0) + (left.designation_id ? 1 : 0)) || String(right.effective_from).localeCompare(String(left.effective_from)))[0] ?? null;
    const dailyCardAmounts=allocateOwnDailyCards((metricsResult.data??[]).flatMap(row=>{
      const mapping=paymentMappingForDay(mappings,row),card=mapping?cardFor(mapping,String(row.work_date)):null;
      return card?[{row:row as DailyCardSource,card}]:[];
    }));
    const productionMetaById=new Map<string,{mappingId:string;sourceId:string;label:string}>();
    const productionInputs=(metricsResult.data??[]).flatMap((row:any)=>{
      const mapping:any=paymentMappingForDay(mappings,row);
      if(!mapping)return [];
      const station:any=stationById.get(mapping.station_id);
      const method:any=mappingMethod(mapping);
      return productionRulesFor(mapping,station,allocationsResult.data??[]).map((rule:any,index:number)=>{
        const id=`${mapping.id}:${row.id}:${rule.code}:${index}`;
        productionMetaById.set(id,{mappingId:String(mapping.id),sourceId:String(row.id),label:rule.label});
        return {
          id,
          workforceId:String(workforce?.id??account.id),
          mappingId:String(mapping.id),
          date:String(row.work_date),
          effectiveFrom:String(mapping.effective_from??from),
          effectiveTo:mapping.effective_to?String(mapping.effective_to):null,
          componentCode:rule.code,
          componentOrder:rule.order,
          reportedUnits:metricValue(row as Record<string,unknown>,rule.source),
          rate:rule.rate,
          thresholdConfig:mapping.production_threshold_config,
          methodThresholdConfig:method?.production_threshold_config
        };
      });
    });
    const allocatedProductionBySource=new Map<string,Array<{label:string;unit?:string;count:number;reportedCount:number;rate:number;amount:number;thresholdApplied:boolean;thresholdDeducted:number;thresholdPeriod:"day"|"month"|null;thresholdMinimum:number|null;thresholdConfigurationMissing:boolean}>>();
    for(const allocated of allocateCombinedProductionThresholds(productionInputs)){
      const meta=productionMetaById.get(allocated.id);
      if(!meta)throw new Error("Your provider production could not be reconciled. Contact Workforce.");
      const key=`${meta.mappingId}:${meta.sourceId}`;
      const line={label:meta.label,unit:"packages",count:allocated.payableUnits,reportedCount:allocated.reportedUnits,rate:allocated.rate,amount:allocated.amount,thresholdApplied:allocated.thresholdApplied,thresholdDeducted:allocated.thresholdDeducted,thresholdPeriod:allocated.thresholdPeriod,thresholdMinimum:allocated.thresholdMinimum,thresholdConfigurationMissing:allocated.thresholdConfigurationMissing};
      allocatedProductionBySource.set(key,[...(allocatedProductionBySource.get(key)??[]),line]);
    }
    const shipmentAttendanceByDay=aggregateShipmentDeliveriesByWorkforceDay((metricsResult.data??[]).flatMap(row=>{
      const date=String(row.work_date??'');
      return workforce?.id && paymentMappingForDay(mappings,row)
        ? [{workforce_id:workforce.id,work_date:date,total_delivery:Number(row.total_delivery??0)}]
        : [];
    }));
    const providerAttendance:ProviderAttendanceRecord[]=[...(attendanceResult.data??[]).filter(row=>
      workforceAttendanceCaptureSettingForDate(direct.attendanceCaptureHistory,String(row.punch_date)).capture_method==='biometric'
    )];
    if(workforce?.id) for(const [workerDate,totalDeliveries] of shipmentAttendanceByDay) {
      const date=workerDate.slice(workforce.id.length+1);
      const capture=workforceAttendanceCaptureSettingForDate(direct.attendanceCaptureHistory,date);
      if(capture.capture_method==='shipment_data') providerAttendance.push({id:`shipment:${workforce.id}:${date}`,...shipmentAttendanceRecord(date,totalDeliveries,capture)});
    }
    const providerAttendanceDays=calculateProviderAttendancePayments({mappings:mappings as unknown as ProviderAttendanceMapping[],attendance:providerAttendance,policyHistory:direct.policyHistory,attendanceCaptureHistory:direct.attendanceCaptureHistory,from,to});
    const providerAttendanceByMapping=new Map<string,typeof providerAttendanceDays>();
    for(const day of providerAttendanceDays)providerAttendanceByMapping.set(day.mappingId,[...(providerAttendanceByMapping.get(day.mappingId)??[]),day]);
    const providerEarnings = mappings.map((mapping: any) => {
      const station: any = stationById.get(mapping.station_id); const daily = (dailyByMember.get(String(mapping.provider_member_id)) ?? []).filter((row) => paymentMappingForDay(mappings,row as {work_date:string;provider_employee_id:string;station_code:string;client:string})?.id === mapping.id);
      const productionConfigured=productionComponents(mapping).length>0;
      const attendanceDays=providerAttendanceByMapping.get(String(mapping.id))??[];
      const remainingAttendance=new Map(attendanceDays.map(day=>[day.date,day]));
      const attendanceConfigured=hasProviderAttendanceComponents(mapping as ProviderAttendanceMapping);
      const dailyEarnings = daily.map((row) => {
        const date=String(row.work_date),attendanceDay=remainingAttendance.get(date);remainingAttendance.delete(date);
        const production=allocatedProductionBySource.get(`${mapping.id}:${String(row.id)}`)??[];
        const attendanceLines=(attendanceDay?.lines??[]).map(line=>({label:line.label,count:line.count,rate:line.rate,amount:line.amount,unit:line.schedule==='per_month'?'monthly':line.schedule==='per_hour'?'hours':'days'}));
        const card = cardFor(mapping,date);
        const productionAmount=Math.round(production.reduce((sum:number,line:any)=>sum+line.amount,0)*100)/100;
        const baseAmount=attendanceConfigured?Math.round((productionAmount+(attendanceDay?.amount??0))*100)/100:productionConfigured?productionAmount:card?dailyCardAmounts.get(String(row.id))!:productionAmount;
        const incentiveAmount=incentives.bySource.get(String(row.id))??0;
        return { id:String(row.id),date,production:[...production,...attendanceLines],baseAmount,incentiveAmount,amount:Math.round((baseAmount+incentiveAmount)*100)/100,deliveries:metricValue(row,'total_delivery'),calculationSource:attendanceConfigured?'provider_attendance':productionConfigured?'provider_mapping':card?'workforce_rate_card':'provider_mapping',payType:attendanceConfigured?'attendance_eligibility':productionConfigured?'provider_mapping':card?.pay_type??'provider_mapping' };
      });
      for(const attendanceDay of remainingAttendance.values())dailyEarnings.push({id:attendanceDay.id,date:attendanceDay.date,production:attendanceDay.lines.map(line=>({label:line.label,count:line.count,rate:line.rate,amount:line.amount,unit:line.schedule==='per_month'?'monthly':line.schedule==='per_hour'?'hours':'days'})),baseAmount:attendanceDay.amount,incentiveAmount:0,amount:attendanceDay.amount,deliveries:0,calculationSource:'provider_attendance',payType:'attendance_eligibility'});
      dailyEarnings.sort((left,right)=>right.date.localeCompare(left.date)||left.id.localeCompare(right.id));
      const attendanceProduction=new Map<string,{label:string;count:number;rate:number;amount:number}>();
      for(const day of attendanceDays)for(const line of day.lines){const key=`${line.code}:${line.rate}`,current=attendanceProduction.get(key)??{label:line.label,count:0,rate:line.rate,amount:0};current.count+=line.count;current.amount=Math.round((current.amount+line.amount)*100)/100;attendanceProduction.set(key,current);}
      const productionByKey=new Map<string,{label:string;count:number;rate:number;amount:number}>();
      for(const row of daily)for(const line of allocatedProductionBySource.get(`${mapping.id}:${String(row.id)}`)??[]){const key=`${line.label}:${line.rate}`,current=productionByKey.get(key)??{label:line.label,count:0,rate:line.rate,amount:0};current.count+=line.count;current.amount=Math.round((current.amount+line.amount)*100)/100;productionByKey.set(key,current);}
      const baseAmount = Math.round(dailyEarnings.reduce((sum: number, line) => sum + line.baseAmount, 0)*100)/100; const additions = Math.round(dailyEarnings.reduce((sum,line)=>sum+line.incentiveAmount,0)*100)/100;
      return { id: mapping.id, location: station?.station_code ?? "-", provider: first(mapping.providers)?.name ?? "-", model: station?.location_model_id ? "Mapped model" : "All models", paymentMethod: first(mapping.payment_methods)?.name ?? "-", workDays: new Set(dailyEarnings.map((row) => row.date)).size, production:[...productionByKey.values(),...attendanceProduction.values()], daily: dailyEarnings, baseAmount, additions, grossAmount: baseAmount + additions };
    });
    const routeContext = workforce?.id && mappings.some(m=>kilometreRate(m)!==null)
      ? await loadRouteDistanceContext(db(),account.companyId,[workforce.id],from,to)
      : {enabledFrom:null,rows:[],manual:[],rateOverrides:[]};
    const routeFuel = ownRouteFuel(routeContext,String(workforce?.id??''),mappings,[...(metricsResult.data??[]).flatMap(row=>{const m=paymentMappingForDay(mappings,row);return m&&Number(row.total_activity??row.total_delivery??0)>0?[{mappingId:m.id,date:String(row.work_date)}]:[];}),...providerAttendanceDays.filter(day=>day.amount>0).map(day=>({mappingId:day.mappingId,date:day.date}))]);
    for(const fuel of routeFuel){
      const earning=providerEarnings.find(e=>e.id===fuel.mappingId);if(!earning)continue;
      const amount=fuel.amount??0;
      const line={unit:'km',label:fuel.source==='manual'?'Fuel allowance · uploaded km':'Fuel allowance · calculated route km',count:fuel.km??0,rate:fuel.rate,amount};
      const day=earning.daily.find(d=>d.date===fuel.date);
      if(day){day.production.push(line);day.baseAmount=Math.round((day.baseAmount+amount)*100)/100;day.amount=Math.round((day.amount+amount)*100)/100;}
      else earning.daily.push({id:`route-km:${fuel.mappingId}:${fuel.date}`,date:fuel.date,production:[line],baseAmount:amount,incentiveAmount:0,amount,deliveries:0,calculationSource:'provider_mapping',payType:'provider_mapping'});
      earning.production.push(line);earning.workDays=new Set(earning.daily.map(d=>d.date)).size;
      earning.baseAmount=Math.round((earning.baseAmount+amount)*100)/100;earning.grossAmount=Math.round((earning.grossAmount+amount)*100)/100;
    }
    const directMethods=paymentMethodById(direct.methods);
    const directEarnings=direct.allocations.flatMap(allocation=>{
      const days=direct.days.filter(day=>day.allocationId===allocation.id);
      if(!days.length)return [];
      const productionByKey=new Map<string,{label:string;count:number;rate:number;amount:number}>();
      for(const day of days)for(const line of day.lines){const key=`${line.code}:${line.rate}`;const current=productionByKey.get(key)??{label:line.label,count:0,rate:line.rate,amount:0};current.count+=line.count;current.amount=Math.round((current.amount+line.amount)*100)/100;productionByKey.set(key,current);}
      const daily=days.map(day=>({id:day.id,date:day.date,production:day.lines.map(line=>({label:line.label,count:line.count,rate:line.rate,amount:line.amount,unit:line.schedule==='per_month'?'monthly':line.schedule==='per_hour'?'hours':'days'})),baseAmount:day.amount,incentiveAmount:0,amount:day.amount,deliveries:0,calculationSource:'direct_allocation' as const,payType:'direct_allocation'}));
      const baseAmount=Math.round(days.reduce((sum,day)=>sum+day.amount,0)*100)/100;
      return [{id:allocation.id,location:allocation.station_code_snapshot??'-',provider:'Direct workforce',model:allocation.designation_name_snapshot??allocation.designation_code_snapshot??'-',paymentMethod:directMethods.get(allocation.payment_method_id)?.name??'-',workDays:days.filter(day=>day.workDayUnits>0).reduce((sum,day)=>sum+day.workDayUnits,0),production:[...productionByKey.values()],daily,baseAmount,additions:0,grossAmount:baseAmount}];
    });
    const attendanceBonuses=[], upcomingBonuses=[];
    const today=todayKolkata();
    if(workforce?.id && providerEarnings.length){
      for(const a of await assignedBonuses(db(),account.companyId,{worker:workforce.id})){
        const e=providerEarnings.find(x=>x.id===a.mapping_id && x.location===a.station_code);
        if(!e)continue;
        const identity={mappingId:e.id,station:e.location};
        const punches=(attendanceResult.data??[]).filter(r=>r.workforce_id===a.workforce_id &&
          (r.location_id?r.location_id===a.station_id:r.station_code===a.station_code))
          .map(r=>({date:r.punch_date,time:r.in_time,
            outTime:r.manual_out_request_id||r.out_source?.startsWith('manual')||(r.punch_out_location_id && r.punch_out_location_id!==a.station_id)?null:r.out_time,
            location:r.punch_in_location_id,manual:r.manual_in_request_id,source:r.in_source}));
        const production=e.daily.map(d=>({date:d.date,units:d.deliveries}));
        if(a.starts_on>today && month===today.slice(0,7)){
          const plan=assignedTerms(a,today);
          if(plan?.scheduled){
            const mapping=mappings.find(m=>m.id===a.mapping_id);
            const activity=bonusActivity(a,month,today,punches,production)
              .filter(d=>mapping && (!mapping.effective_from||d.date>=mapping.effective_from) && (!mapping.effective_to||d.date<=mapping.effective_to))
              .map(({date,punch,punchOut,deliveries,needsReview})=>({date,punch,punchOut,deliveries,needsReview}));
            upcomingBonuses.push({...identity,plan,activity});
          }
          continue;
        }
        if(a.starts_on>to || a.ends_on && a.ends_on<from)continue;
        const data=evaluateAssignment(a,month,today,punches,production);
        if(!data.mapped)continue;
        attendanceBonuses.push({...identity,data});
        if(!data.earned)continue;
        const plan=bonusLine(a,data);
        // Assign each rupee once. Flat awards appear on the final attendance day.
        const present=data.log.filter(d=>d.punch);
        for(const day of present){
          const amount=(data.rules.reward==='monthly'?Number(day===present.at(-1)):data.rules.reward==='day'?1:day.deliveries)*data.rules.bonus/100;
          if(!amount)continue;
          let line=e.daily.find(d=>d.date===day.date);
          if(!line){
            line={id:'bonus:'+a.id+':'+day.date,date:day.date,production:[],baseAmount:0,incentiveAmount:0,amount:0,deliveries:0,calculationSource:'provider_mapping',payType:'provider_mapping'};
            e.daily.push(line);
          }
          line.incentiveAmount=Math.round((line.incentiveAmount+amount)*100)/100;
          line.amount=Math.round((line.amount+amount)*100)/100;
        }
        e.additions+=plan.amount;e.grossAmount+=plan.amount;
        incentives.summary.amount=Math.round((incentives.summary.amount+plan.amount)*100)/100;
        incentives.summary.campaigns.push({id:plan.id,name:plan.name,amount:plan.amount,workDays:data.present,cycles:plan.cycles});
      }
    }
    const earnings=[...providerEarnings,...directEarnings];
    const summary = earnings.reduce((total, row) => ({ workDays: total.workDays + row.workDays, baseAmount: total.baseAmount + row.baseAmount, additions: total.additions + row.additions, grossAmount: total.grossAmount + row.grossAmount }), { workDays: 0, baseAmount: 0, additions: 0, grossAmount: 0 });
    summary.workDays=new Set(providerEarnings.flatMap(row=>row.daily.map(day=>day.date))).size
      + directEarnings.reduce((total,row)=>total+row.workDays,0);
    summary.baseAmount=Math.round(summary.baseAmount*100)/100;
    // Posted adjustments remain part of this period's estimate exactly once. Statements are
    // a separate historical record, never added again and never treated as outstanding dues.
    summary.additions=adjustments.summary.additions;
    summary.grossAmount=Math.round((summary.baseAmount+incentives.summary.amount+summary.additions)*100)/100;
    const due = workforce?.id ? await loadOwnLossDue(db(),account.companyId,workforce.id,month) : [];
    let {deductionAmount,netAmount,lossRecoveryAmount,lossRecoveryDeferred}=ownLossRecoveryEstimate(String(workforce?.id||""),summary.grossAmount,adjustments.summary.deductions,due);
    let advanceRecoveryAmount=0;
    if(workforce?.id) {
      advanceRecoveryAmount=await loadOwnAdvanceDeduction(account.companyId,workforce.id,month);
      deductionAmount=Math.round((deductionAmount+advanceRecoveryAmount)*100)/100;
      netAmount=Math.round((netAmount-advanceRecoveryAmount)*100)/100;
    }
    return NextResponse.json({ month, earnings, attendanceBonuses, upcomingBonuses, routeFuel, adjustments, incentives:incentives.summary,summary:{...summary,incentiveAmount:incentives.summary.amount,deductionAmount,netAmount,lossRecoveryAmount,lossRecoveryDeferred,advanceRecoveryAmount} }, { headers: { "Cache-Control": "private, no-store", "Vary":"Cookie" } });
  } catch (error) { return NextResponse.json({ error: error instanceof Error ? error.message : "Unable to load earnings." }, { status: 400,headers:{"Cache-Control":"private, no-store","Vary":"Cookie"} }); }
}
