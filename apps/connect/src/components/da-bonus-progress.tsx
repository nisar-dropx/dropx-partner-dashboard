import { CalendarDays, ChevronDown, CircleCheck, Clock3, Info, PackageCheck } from 'lucide-react';
import {useState} from 'react';
import { bonusAmount, bonusTarget, type AttendancePlan, type BonusResult } from '../../../../src/lib/da-attendance-rate-card';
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
export function DaBonusProgress({data:b,station}:{data:BonusResult;station:string}) {
  if (!b.mapped) return null;
  if (!b.eligible) return <section className={styles.card} aria-label="Attendance bonus"><DaBonusTerms plan={b}/></section>;
  const latest=b.log.at(-1);
  const good=b.state==='earned', blocked=b.state==='missed'||b.state==='review'||b.late>b.lateLimit||b.short>b.remaining;
  const heading=good?'Bonus earned':b.state==='review'?'Under review':b.state==='missed'?'Not earned':
    b.state==='tracking'?blocked?'Target missed':'In progress':b.state==='unenrolled'?'Enrolment pending':b.state==='off'?'Off':b.state==='inactive'?'Inactive':'No deliveries';
  const forecast=b.state==='review'||b.state==='tracking'&&!blocked;
  return <section className={styles.card} aria-label="Attendance bonus">
    <div className={styles.row}><strong>Attendance bonus</strong><span className={blocked?styles.warn:styles.badge}>{heading}</span></div>
    <>
      <div className={styles.amount}>{rupees(forecast?b.potential:b.earned)} <small>{forecast?'potential bonus':good?'in gross pay':'bonus'}</small></div>
      <div className={styles.line}><PackageCheck size={15}/>{b.rules.reward==='monthly'?'Flat monthly bonus':(b.rules.reward==='day'?b.present+' attended days':b.units.toLocaleString('en-IN')+' deliveries')+' × '+rupees(b.rules.bonus)}</div>
      {latest && <div className={styles.punch}>
        <div><small>{dayLabel(latest.date)} · First punch</small><strong>{latest.punch?hourLabel(latest.punch)+' IST':latest.status}</strong></div>
        <div><small>By {hourLabel(b.rules.cutoff)}</small><strong className={latest.status==='On time'?styles.ok:styles.issue}>{latest.punch?latest.status:'—'}</strong></div>
      </div>}
      <div className={styles.metrics}>
        <div><span><CalendarDays size={14}/>Attendance</span><b>{b.present} <small>/ {b.required} days</small></b><progress value={b.present} max={Math.max(1,b.required)}/></div>
        <div><span><Clock3 size={14}/>Late arrivals</span><b>{b.late} <small>/ {b.lateLimit} allowed</small></b><progress value={b.late} max={Math.max(1,b.lateLimit,b.late)}/></div>
      </div>
    </>
    <div className={blocked?styles.attention:styles.hint}>{good?<CircleCheck size={16}/>:<Info size={16}/>}<span>{bonusMessage(b)}</span></div>
    <div className={styles.rule}><b>{station}</b> · {baseLabel(b)} · +{rupees(b.rules.bonus)} / {rewardUnit(b.rules)} if eligible</div>
    <>
      <details className={styles.log}><summary>Rules &amp; bonus calculator <ChevronDown size={16}/></summary>
        <DaBonusTerms plan={b} units={b.units}/>
      </details>
      <details className={styles.log}><summary>Daily punches &amp; deliveries <ChevronDown size={16}/></summary>
        <div>{b.log.slice().reverse().sort((a,c)=>Number(['Check data','Missing punch'].includes(c.status))-Number(['Check data','Missing punch'].includes(a.status))).map(day=><div className={styles.day} key={day.date}>
          <span>{dayLabel(day.date)}</span><span>{day.punch?hourLabel(day.punch):'—'}</span><span>{day.deliveries} del.</span>
          <b className={day.status==='On time'?styles.ok:styles.issue}>{day.status}</b>
        </div>)}</div>
      </details>
    </>
  </section>;
}

export function UpcomingBonus({plan,station}:{plan:AttendancePlan;station:string}){
  if(!plan.scheduled || !plan.mapped)return null;
  return <section className={styles.card} aria-label="Upcoming scheme">
    <div className={styles.row}><strong>Attendance bonus</strong><span className={styles.badge}>From {dayLabel(plan.start)} {plan.start.slice(0,4)}</span></div>
    <div className={styles.rule}>{station} · +{rupees(plan.rules.bonus)} / {rewardUnit(plan.rules)} · {plan.required} of {plan.scheduledDays} days · By {hourLabel(plan.rules.cutoff)} IST</div>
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
