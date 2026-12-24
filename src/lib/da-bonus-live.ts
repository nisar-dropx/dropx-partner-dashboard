import {previewAttendanceBonus,attendancePlan,upcomingAttendancePlan,type BonusRules,type BonusMember,type BonusResult,type BonusDay,type AttendancePlan} from './da-attendance-rate-card.ts';
import type {WorkforceIncentivePlanResult} from './workforce-incentive-calculation.ts';

export type Assignment = {
  id:string; mapping_id:string; workforce_id:string; station_id:string; station_code:string;
  starts_on:string; ends_on:string|null; enrolled_on:string|null; method:string;
  payment_values:Record<string,number>; rules:BonusRules; custom_rules:BonusRules|null;
};
export const istToday=()=>new Date(Date.now()+19800000).toISOString().slice(0,10);
export const nextMonth=(today:string)=>new Date(Date.UTC(+today.slice(0,4),+today.slice(5,7),1)).toISOString().slice(0,10);

export async function assignedBonuses(db:any,company:string,scope:{worker:string}|{stations:string[],from:string,to:string}):Promise<Assignment[]> {
  if ('worker' in scope?!scope.worker:!scope.stations.length) return [];
  let query=db.from('da_bonus_active').select('*').eq('company_id',company);
  if ('worker' in scope) query=query.eq('workforce_id',scope.worker);
  else query=query.in('station_id',scope.stations).lte('starts_on',scope.to).or('ends_on.is.null,ends_on.gte.'+scope.from);
  const rows:Assignment[]=[];
  query=query.order('id').order('starts_on');
  for(let offset=0;offset<50000;offset+=500){
    const {data,error}=await query.range(offset,offset+499);
    if(error||!data)throw new Error('Could not verify attendance bonuses. Retry before confirming payment.');
    rows.push(...data);
    if(data.length<500)return rows;
  }
  throw new Error('Choose a smaller station group to verify attendance bonuses.');
}
function configuration(a:Assignment) {
  const payBasis:BonusMember['payBasis']=a.method.startsWith('PER_PACKET')?'delivery':a.method==='MG_PER_DAY'?'daily_mg':
    a.method==='MG_PER_MONTH'?'monthly_mg':a.method.includes('PER_DAY')?'fixed_daily':'fixed_monthly';
  const rate=payBasis==='delivery'?a.payment_values.DELIVERY:0;
  const member:BonusMember={stationId:a.station_id,workerId:a.workforce_id,from:a.starts_on,to:a.ends_on||'',
    enrolledOn:a.enrolled_on||'',base:Math.round(Number(rate??0)*100),payBasis,mode:'station'};
  const policy={stationId:a.station_id,start:a.starts_on,end:a.ends_on||'',enabled:true,rules:a.rules};
  return {policy,member};
}
export function assignedTerms(a:Assignment,today:string):AttendancePlan|undefined {
  const config=configuration(a);
  return upcomingAttendancePlan(config.policy,config.member,today)??attendancePlan(previewAttendanceBonus({
    ...config,month:today.slice(0,7),asOf:today,closed:false,days:[]
  }));
}
type Punch={date:string;outTime?:string|null;time?:string|null;source?:string|null;manual?:unknown;location?:string|null};
export function bonusActivity(a:Assignment,month:string,today:string,punches:Punch[],production:{date:string;units:number;resolvedBase?:number}[]) {
  const exits=new Map<string,number>();
  const days=new Map<string,BonusDay>();
  for(let i=1;i<=31;i++){
    const date=month+'-'+String(i).padStart(2,'0');
    if(date>today||date>=nextMonth(month+'-01')||new Date(date).toISOString().slice(0,10)!==date)break;
    days.set(date,{date,punch:null,deliveries:0,resolvedBase:0});
  }
  for(const p of punches){
    const row=days.get(p.date);
    if(!row||!p.time)continue;
    const time=Date.parse(p.time);
    if(!Number.isFinite(time)||p.manual||p.source?.startsWith('manual')||p.location&&p.location!==a.station_id){
      row.needsReview=true;continue;
    }
    const local=new Date(time+19800000).toISOString();
    if(local.slice(0,10)!==p.date){row.needsReview=true;continue;}
    const clock=local.slice(11,16);
    if(!row.punch||clock<row.punch)row.punch=clock;
    // The last verified exit is informational only. Keep the work date for overnight shifts.
    const out=Date.parse(p.outTime??'');
    if(out>=time && out-time<=86400000 && out>(exits.get(p.date)??0)){
      exits.set(p.date,out);
      const end=new Date(out+19800000).toISOString();
      row.punchOut=end.slice(11,16)+(end.slice(0,10)>p.date?' +1':'');
    }
  }
  for(const item of production){
    const row=days.get(item.date);
    if(!row)continue;
    if(!Number.isSafeInteger(item.units)||item.units<0){row.needsReview=true;continue;}
    row.deliveries+=item.units;
    row.resolvedBase=(row.resolvedBase??0)+(item.resolvedBase??0);
  }
  return [...days.values()];
}
export function evaluateAssignment(a:Assignment,month:string,today:string,punches:Punch[],production:{date:string;units:number;resolvedBase?:number}[]) {
  return previewAttendanceBonus({...configuration(a),month,asOf:today,closed:today.slice(0,7)>month,days:bonusActivity(a,month,today,punches,production)});
}
export function bonusLine(a:Assignment,b:BonusResult):WorkforceIncentivePlanResult {
  const amount=b.earned/100;
  return {id:a.id,code:'DA_ATTENDANCE',name:'Attendance bonus · '+a.station_code+' · '+
    (b.state==='unenrolled'?'Enrolment pending':b.state==='review'?'Check punches':b.state==='missed'?'Target missed':b.present+'/'+b.required+' days, '+b.late+' late'),
    amount,cycles:[{amount,cycleStart:b.start,cycleEnd:b.end,cycleKey:b.month,cycleLabel:b.month,
      denominator:b.scheduledDays,numerator:b.present,metricValue:b.present,presentDays:b.present,
      lateDays:b.late,minimumPresentDays:b.required,allowedLateDays:b.lateLimit,reportingTime:b.rules.cutoff,
      attendanceRequired:true,reportingTimeRequired:true,rewardType:b.rules.reward==='delivery'?'per_shipment':'flat',
      expectedDays:b.scheduledDays,shipmentCount:b.units,status:amount?'earned':b.state==='missed'?'not_qualified':'in_progress'}]};
}
