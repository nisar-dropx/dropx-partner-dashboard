import { CalendarDays, ChevronDown, CircleCheck, Clock3, Info, PackageCheck } from 'lucide-react';
import {useState} from 'react';
import { bonusAmount, bonusTarget, type AttendancePlan, type BonusDay, type BonusResult } from '../../../../src/lib/da-attendance-rate-card';
import styles from './da-bonus-progress.module.css';

export const rupees=(v:number)=>'₹'+(v/100).toLocaleString('en-IN',{maximumFractionDigits:2});
export const dayLabel=(v:string)=>new Date(v+'T00:00:00Z').toLocaleDateString('en-GB',{day:'numeric',month:'short',timeZone:'UTC'});
export function hourLabel(t:string) {
  const hour=Number(t.slice(0,2));
  return (hour%12||12)+t.slice(2)+(hour>=12?' PM':' AM');
}
export const rewardUnit=(rules:AttendancePlan['rules'])=>rules.reward==='monthly'?'month':rules.reward==='day'?'attended day':'delivery';
export const baseLabel=(plan:AttendancePlan)=>({
  daily_mg:'Daily MG', monthly_mg:'Monthly MG', fixed_daily:'Daily fixed pay', fixed_monthly:'Monthly fixed pay', delivery:'Base per delivery'
})[plan.payBasis]+(plan.base?' '+rupees(plan.base):'');
export function bonusMessage(b:BonusResult) {
  switch (b.state) {
    case 'off': return 'Attendance bonus is off. Your existing pay terms still apply.';
    case 'unenrolled': return 'Biometric enrolment pending. Your base pay continues. Earlier days will not count against you.';
    case 'inactive': return 'No eligible days yet in this period. Your existing pay terms still apply.';
    case 'review': {
      const dates=b.log.filter(d=>d.status==='Check data'||d.status==='Missing punch').map(d=>dayLabel(d.date));
      return 'Check '+dates.slice(0,3).join(', ')+(dates.length>3?' and '+(dates.length-3)+' more dates':'')+' with your station lead. Your bonus is pending review.';
    }
    case 'no_volume': return 'Attendance target met. No eligible deliveries this month.';
    case 'earned': return 'Both targets met. Your bonus is included in gross earnings.';
    default:
      if (b.late>b.lateLimit) return 'You reported late on '+b.late+' days. The limit is '+b.lateLimit+'. Check the dates below.';
      if (b.short>b.remaining) return 'You need '+b.required+' attendance days. You have '+b.present+' with '+b.remaining+' days left.';
      if (!b.remaining) return 'Targets met so far. Waiting for month-end confirmation.';
      return (b.short?'Attend '+b.short+' of the remaining '+b.remaining+' days.':'Attendance target reached.')+
        (b.lateLimit>b.late?' You have '+(b.lateLimit-b.late)+' late '+(b.lateLimit-b.late===1?'arrival':'arrivals')+' left.':' Be on time for every remaining day.');
  }
}
const monthLabel=(month:string)=>new Date(month+'-01T00:00Z').toLocaleDateString('en-GB',{month:'long',year:'numeric',timeZone:'UTC'});

function MonthView({plan,result,activity}:{plan:AttendancePlan;result?:BonusResult;activity?:BonusDay[]}) {
  const [history,setHistory]=useState(false);
  const [selected,select]=useState('');
  const past=history && activity?.length ? activity : undefined;
  const month=past?past[0].date.slice(0,7):plan.start.slice(0,7);
  const first=new Date(month+'-01T00:00Z');
  const days=new Date(Date.UTC(first.getUTCFullYear(),first.getUTCMonth()+1,0)).getUTCDate();
  const focus=selected.startsWith(month)?selected:past?.at(-1)?.date??result?.log.at(-1)?.date??plan.start;
  const entries=Array.from({length:days},(_,i)=>{
    const date=month+'-'+String(i+1).padStart(2,'0');
    const log=result?.log.find(d=>d.date===date);
    const row:BonusDay|undefined=past?past.find(d=>d.date===date):log;
    const status=past?(!row?'—':row.needsReview?'Check data':row.punch?'Recorded':'No punch')
      :date<plan.start||date>plan.end?'Outside plan':log?.status??(plan.scheduled||date>(result?.asOf??'')?'Upcoming':'Enrolment pending');
    const tone=status==='On time'||status==='Recorded'?'ok':status==='Late'?'late':
      ['Missing punch','Check data','Absent'].includes(status)?'review':'neutral';
    return {date,row,status,tone};
  });
  const current=entries.find(d=>d.date===focus)??entries[0];
  const {row,status}=current;
  const out=row?.punchOut;
  const estimated=result?.state==='tracking'||result?.state==='review';
  const daily=!row||past?'—':plan.rules.reward==='monthly'?'Monthly':
    ['Missing punch','Check data','Awaiting punch'].includes(status)?'Pending':
    rupees(result && (result.state==='earned'||estimated && (result.state==='review'||result.late<=result.lateLimit && result.short<=result.remaining))
      ?bonusAmount(plan.rules,row.deliveries,Number(Boolean(row.punch))):0);
  return <div className={styles.calendar}>
    {activity?.length && activity[0].date.slice(0,7)!==plan.start.slice(0,7)?<div className={styles.switcher}>
      <button type="button" aria-pressed={!past} onClick={()=>setHistory(false)}>{monthLabel(plan.start.slice(0,7)).split(' ')[0]} preview</button>
      <button type="button" aria-pressed={!!past} onClick={()=>setHistory(true)}>{monthLabel(activity[0].date.slice(0,7)).split(' ')[0]} activity</button>
    </div>:null}
    <div className={styles.row}><strong>{monthLabel(month)}</strong><small>Tap a day · IST</small></div>
    {past && <div className={styles.rule}>Before the scheme · These days don’t count towards the bonus.</div>}
    <div className={styles.grid}>
      {['Mo','Tu','We','Th','Fr','Sa','Su'].map(day=><span key={day}>{day}</span>)}
      {entries.map(({date,status,tone},i)=><button type="button" key={date} style={!i?{gridColumnStart:1+(first.getUTCDay()+6)%7}:undefined}
        aria-label={dayLabel(date)+' · '+status} aria-pressed={current.date===date} data-tone={tone} onClick={()=>select(date)}>{i+1}</button>)}
    </div>
    {result?.eligible && <div className={styles.legend}><span>On time {result.present-result.late}</span><span>Late {result.late}</span><span>Absent {result.absent}{result.review?' · Review '+result.review:''}</span></div>}
    <div className={styles.detail} aria-live="polite">
      <div className={styles.row}><b>{dayLabel(current.date)}</b><span className={current.tone==='review'||current.tone==='late'?styles.warn:current.tone==='ok'?styles.badge:styles.rule}>{status==='—'?'No record':status}</span></div>
      <div className={styles.fields}>
        <div>Punch in<b>{row?.punch?hourLabel(row.punch):'—'}</b></div>
        <div>Punch out<b>{out?hourLabel(out.slice(0,5))+(out.endsWith('+1')?' (+1 day)':''):'—'}</b></div>
        <div>Deliveries<b>{row?.deliveries??'—'}</b></div>
        <div>{estimated?'Potential':'Bonus'}<b>{daily}</b></div>
      </div>
    </div>
  </div>
}

export function DaBonusProgress({data:b,station}:{data:BonusResult;station:string}) {
  if (!b.mapped) return null;
  const good=b.state==='earned', blocked=b.state==='missed'||b.state==='review'||b.late>b.lateLimit||b.short>b.remaining;
  const heading=good?'Bonus earned':b.state==='review'?'Under review':b.state==='missed'?'Not earned':
    b.state==='tracking'?blocked?'Target missed':'In progress':b.state==='unenrolled'?'Enrolment pending':b.state==='off'?'Off':b.state==='inactive'?'Inactive':'No deliveries';
  const forecast=b.state==='review'||b.state==='tracking'&&!blocked;
  return <section className={styles.card} aria-label="Attendance bonus">
    <div className={styles.row}><strong>Attendance bonus</strong><span className={blocked?styles.warn:styles.badge}>{heading}</span></div>
    <>
      <div className={styles.amount}>{rupees(forecast?b.potential:b.earned)} <small>{forecast?'potential bonus':good?'in gross pay':'bonus'}</small></div>
      <div className={styles.line}><PackageCheck size={15}/>{b.rules.reward==='monthly'?'Flat monthly bonus':(b.rules.reward==='day'?b.present+' attended days':b.units.toLocaleString('en-IN')+' deliveries')+' × '+rupees(b.rules.bonus)}</div>
      <div className={styles.metrics}>
        <div><span><CalendarDays size={14}/>Attendance</span><b>{b.present} <small>/ {b.required} days</small></b><progress value={b.present} max={Math.max(1,b.required)}/></div>
        <div><span><Clock3 size={14}/>Late arrivals</span><b>{b.late} <small>/ {b.lateLimit} allowed</small></b><progress value={b.late} max={Math.max(1,b.lateLimit,b.late)}/></div>
      </div>
    </>
    <div className={blocked?styles.attention:styles.hint}>{good?<CircleCheck size={16}/>:<Info size={16}/>}<span>{bonusMessage(b)}</span></div>
    <div className={styles.rule}><b>{station}</b> · {baseLabel(b)} · +{rupees(b.rules.bonus)} / {rewardUnit(b.rules)} if eligible</div>
    <MonthView key={b.month} plan={b} result={b}/>
    <>
      <details className={styles.log}><summary>Rules &amp; bonus calculator <ChevronDown size={16}/></summary>
        <DaBonusTerms plan={b} units={b.units}/>
      </details>
    </>
  </section>;
}

export function UpcomingBonus({plan,station,activity}:{plan:AttendancePlan;station:string;activity?:BonusDay[]}){
  if(!plan.scheduled || !plan.mapped)return null;
  return <section className={styles.card} aria-label="Upcoming scheme">
    <div className={styles.row}><strong>Attendance bonus</strong><span className={styles.badge}>From {dayLabel(plan.start)} {plan.start.slice(0,4)}</span></div>
    <div className={styles.rule}>{station} · +{rupees(plan.rules.bonus)} / {rewardUnit(plan.rules)} · {plan.required} of {plan.scheduledDays} days · By {hourLabel(plan.rules.cutoff)} IST</div>
    <div className={styles.metrics}>
      <div><span>Bonus so far</span><b>₹0 <small>· upcoming</small></b></div>
      <div><span>Late days allowed</span><b>{plan.lateLimit} <small>per month</small></b></div>
    </div>
    <div className={plan.eligible?styles.hint:styles.attention}>{plan.eligible?'Enrolled. Tracking starts '+dayLabel(plan.start)+'. Bonus confirmed at month end.':'Biometric enrolment pending. Check with your station lead. Earlier days won’t count against you.'}</div>
    <MonthView plan={plan} activity={activity}/>
    <details className={styles.log}><summary>See upcoming rules &amp; calculator <ChevronDown size={16}/></summary>
      <DaBonusTerms plan={plan}/>
    </details>
  </section>
}
export function DaBonusTerms({plan,units=1000}:{plan:AttendancePlan;units?:number}) {
  const [count,setCount]=useState(String(units));
  const [days,setDays]=useState(String(plan.required));
  const [late,setLate]=useState('0');
  if (!plan.mapped) return null;
  const {rules,base,required,lateLimit,scheduledDays,eligible}=plan;
  const packet=plan.payBasis==='delivery';
  const needsCount=packet || rewardUnit(rules)==='delivery';
  const valid=(!needsCount || /^\d{1,6}$/.test(count)) && days!=='' && late!=='' && Number(days)<=scheduledDays && Number(late)<=Number(days);
  const reason=Number(days)<required?'Attendance below target':Number(late)>lateLimit?'Too many late days':'';
  const bonus=reason?0:bonusAmount(rules,Number(count),Number(days));
  return <section className={styles.terms} aria-label="My attendance rules">
    <div className={styles.row}><strong>Attendance bonus</strong><span className={styles.badge}>+{rupees(rules.bonus)} / {rewardUnit(rules)}</span></div>
    {plan.scheduled && <div className={styles.hint}>Starts {dayLabel(plan.start)} {plan.start.slice(0,4)}. Earlier punches and deliveries won’t affect this bonus.</div>}
    <div className={styles.rule}>{dayLabel(plan.start)} – {dayLabel(plan.end)} · {!plan.scheduled && eligible?'Monthly target':'Planned target'}</div>
    {!eligible && <div className={styles.attention}>Biometric enrolment pending. Base pay continues. Days before enrolment won’t count against you.</div>}
    <ul>
      <li>Attend at least <b>{required} of {scheduledDays} days</b> {rules.attendancePct>0? "("+rules.attendancePct+"% minimum)":""}. You can miss up to {scheduledDays-required}.</li>
      <li>Punch in by <b>{hourLabel(rules.cutoff)} IST</b>. Up to <b>{lateLimit} late days</b> allowed. A late punch counts as attendance.</li>
      <li>{packet && rewardUnit(rules)==='delivery'?<>Meet both targets to earn <b>{rupees(base+rules.bonus)}</b> per successful delivery including {rupees(base)} base.</>:<><b>{baseLabel(plan)}</b> follows your existing pay rules. The bonus is extra if you qualify.</>} Confirmed at month end.</li>
    </ul>
    <div className={styles.rule}>Full months · {bonusTarget(rules,30,30)} of 30 days · {bonusTarget(rules,31,31)} of 31 days</div>
    <div className={styles.calc}>
      {needsCount && <label>Try a delivery count<input inputMode="numeric" maxLength={6} value={count} onChange={event=>setCount(event.target.value.replace(/\D/g,''))}/></label>}
      <label>Days attended<input inputMode="numeric" maxLength={2} value={days} onChange={event=>setDays(event.target.value.replace(/\D/g,''))}/></label>
      <label>Of those, late days<input inputMode="numeric" maxLength={2} value={late} onChange={event=>setLate(event.target.value.replace(/\D/g,''))}/></label>
      <output aria-live="polite">{valid?<><strong>{reason||'Targets met'}</strong><br/>{packet?<>{rupees(base*Number(count))} base + <b>{rupees(bonus)} bonus</b> = {rupees(base*Number(count)+bonus)}</>:<>Existing pay + <b>{rupees(bonus)} bonus</b></>}</>:'Check the counts. Late days cannot exceed days attended.'}</output>
      <small>Example only · before deductions</small>
    </div>
  </section>;
}
