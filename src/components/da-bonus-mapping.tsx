'use client';
import {Pencil} from 'lucide-react';
import styles from './da-bonus-mapping.module.css';
import {useState,type ComponentProps} from 'react';
import {ProviderFirstMappingWorksheet,type ProviderFirstMappingRow} from './provider-first-mapping-worksheet';
import {DaBonusRules} from './da-bonus-rules';
import {saveStationBonus,saveMemberBonus} from '@/app/provider-id-mapping/bonus-actions';
import {bonusRuleError,bonusTarget,type BonusRules} from '@/lib/da-attendance-rate-card';
import {nextMonth} from '@/lib/da-bonus-live';

type Plan={station_id:string;rules:BonusRules;enabled:boolean;starts_on:string;updated_at:string};
type Member={mapping_id:string;workforce_id:string;enabled:boolean;custom_rules:BonusRules|null;starts_on:string;updated_at:string;payment_method_id:string};
const defaults:BonusRules={reward:'delivery',bonus:100,cutoff:'08:00',minimumDays:26,maxLate:4,maxAbsent:4,attendancePct:85};
const fields={display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(120px,1fr))',gap:10,margin:'10px 0'};
function rate(r:BonusRules){
  return '₹'+r.bonus/100+' / '+(r.reward==='day'?'attended day':r.reward==='monthly'?'month':'delivery')+
    ' · '+r.cutoff+' IST';
}
function terms(r:BonusRules){
  return rate(r)+' · '+bonusTarget(r,30,30)+'/30 or '+bonusTarget(r,31,31)+'/31 days · up to '+r.maxLate+' late';
}
function Save({save,disabled,label}:{save:()=>Promise<string>;disabled?:boolean;label:string}){
  const [busy,setBusy]=useState(false),[note,setNote]=useState('');
  return <><button type="button" className="button secondary" disabled={disabled||busy} onClick={async()=>{
    setBusy(true);setNote('');
    try{setNote((await save())||'Saved');}catch{setNote('Could not verify the save. Refresh and check.');}finally{setBusy(false);}
  }}>{busy?'Saving…':label}</button> <span role="status">{note}</span></>;
}
export function StationBonuses({plans,stations,today,add,edit}:{plans:Plan[];stations:{id:string;station_code:string}[];today:string;add:boolean;edit:boolean}){
  const [station,setStation]=useState(plans[0]?.station_id||'');
  const plan=plans.find(p=>p.station_id===station);
  const [rules,setRules]=useState(plan?.rules??defaults);
  const [enabled,setEnabled]=useState(plan?.enabled??true);
  const locked=plan?!edit:!add;
  return <section className={'panel '+styles.master}>
    <h2>DA attendance bonus</h2>
    <p className="subtle">Choose a station, then assign individual DAs in <a href="/provider-id-mapping?mapping=all">ID Mapping</a>. Station rules apply to DAs using the station default. Individual rates stay separate. Switching the station off stops all its bonuses from the date below.</p>
    <div style={fields}><label>Station<select value={station} onChange={e=>{
      const id=e.target.value,p=plans.find(v=>v.station_id===id);
      setStation(id);setRules(p?.rules??defaults);setEnabled(p?.enabled??true);
    }}><option value="">Choose station</option>{stations.map(s=><option key={s.id} value={s.id}>{s.station_code}{plans.find(p=>p.station_id===s.id)?.enabled?' · Enabled':''}</option>)}</select></label>
    {station&&<label>Changes from<input readOnly value={dateLabel(nextMonth(today))}/></label>}
    {station&&<label>Status<select disabled={locked} value={enabled?'on':'off'} onChange={e=>setEnabled(e.target.value==='on')}><option value="on">Enabled</option><option value="off">Off</option></select></label>}</div>
    {station&&<><fieldset disabled={locked} style={{...fields,border:0,padding:0}}><DaBonusRules rules={rules} onChange={setRules}/></fieldset>
    <p>{bonusRuleError(rules)||terms(rules)}</p>
    {locked?<small>Read only · Payment Methods access required.</small>:<Save key={station} label="Save station rules" disabled={!!bonusRuleError(rules)} save={()=>saveStationBonus(station,rules,plan?.updated_at||'',enabled,nextMonth(today))}/>}</>}
  </section>;
}
function dateLabel(date:string){
  return new Date(date+'T00:00Z').toLocaleDateString('en-GB',{timeZone:'UTC',day:'numeric',month:'short',year:'numeric'});
}
type Mode='station'|'off'|'custom';
export function MemberBonus({row,plan,member,today,custom}:{row:ProviderFirstMappingRow;plan:Plan;member?:Member;today:string;custom:boolean}){
  const initial:Mode=member?.enabled?member.custom_rules?'custom':'station':'off';
  const current=member?.enabled?(member.custom_rules??plan.rules):null;
  const [mode,setMode]=useState<Mode>(initial);
  const [rules,setRules]=useState(current??plan.rules);
  const [editing,setEditing]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const cycle=nextMonth(today);
  const date=dateLabel(cycle);
  const problem=mode==='custom'?bonusRuleError(rules):'';
  const changed=mode!==initial||mode==='custom'&&JSON.stringify(rules)!==JSON.stringify(current);
  const selected=mode==='custom'?rules:plan.rules;
  const length=new Date(Date.UTC(+cycle.slice(0,4),+cycle.slice(5,7),0)).getUTCDate();
  function begin(){
    setRules(current??plan.rules);
    setMode(custom?'custom':initial==='off'?'station':initial);
    setEditing(true);setError('');
  }
  async function save(){
    if(busy||problem||!changed||mode==='custom'&&!custom)return;
    setBusy(true);setError('');
    try{
      const message=await saveMemberBonus({mapping:row.mappingId,station:row.stationId,worker:row.workforceId,method:row.paymentMethodId,
        version:member?.updated_at??'',planVersion:plan.updated_at,cycle,mode,custom:mode==='custom'?rules:null});
      if(message)setError(message);
      else setEditing(false);
    }catch{setError('Could not verify the save. Refresh and check this DA before retrying.');}
    finally{setBusy(false);}
  }
  return <section className={styles.box} aria-label={'Attendance bonus for '+row.dropxId}>
    <div className={styles.head}>
      <div><strong>Attendance bonus</strong> <span className={styles.pill}>{initial==='custom'?'Individual':initial==='station'?'Station rules':'Not assigned'}</span>
        <div className={styles.info}>{current?terms(current):'Optional for this DA'} · From {date}</div>
      </div>
      {!editing&&<button type="button" className={styles.edit} onClick={begin}><Pencil size={14}/>{current?'Edit bonus':'Add bonus'}</button>}
    </div>
    {editing&&<fieldset disabled={busy} className={styles.panel}>
      <div className={styles.head}>
        <div className={styles.modes} role="group" aria-label="Bonus rules">
          {(['custom','station','off'] as Mode[]).map(option=><button type="button" key={option}
            disabled={option==='custom'&&!custom} aria-pressed={mode===option} onClick={()=>{setMode(option);setError('');}}>
            {option==='custom'?'Customise for DA':option==='station'?'Use station rules':'No bonus'}
          </button>)}
        </div>
        <span className={styles.info}>Only {row.dropxId} · From {date}</span>
      </div>
      {!custom&&<div className={styles.info}>Custom amounts and targets require Payment Methods edit access.</div>}
      {mode==='custom'&&<fieldset disabled={!custom} className={styles.fields}>
        <DaBonusRules rules={rules} onChange={value=>{setRules(value);setError('');}}/>
      </fieldset>}
      <div className={styles.impact}>
        {problem?<span role="alert">{problem}</span>:mode==='off'?'No bonus from '+date+'. Base pay stays the same.':<>
          <strong>{bonusTarget(selected,length,length)} of {length} days</strong> · {rate(selected)} · Up to {selected.maxLate} late days
          {mode==='custom'&&<div className={styles.info}>The highest target from minimum days, attendance % and allowed absences applies.</div>}
        </>}
      </div>
      {error&&<div role="alert">{error}</div>}
      <div className={styles.actions}>
        <button type="button" onClick={()=>setEditing(false)}>Cancel</button>
        <button type="button" className={styles.primary} onClick={save} disabled={busy||!changed||!!problem||mode==='custom'&&!custom}>
          {busy?'Saving…':mode==='off'?'Remove bonus':'Save bonus'}
        </button>
      </div>
    </fieldset>}
  </section>;
}
export function BonusMappingWorksheet({bonus,...props}:ComponentProps<typeof ProviderFirstMappingWorksheet>&{bonus:{plans:Plan[];members:Member[];workers:string[];today:string;custom:boolean}}){
  return <ProviderFirstMappingWorksheet {...props} bonusControls={{member:(row,saved)=>{
    const plan=bonus.plans.find(p=>p.station_id===row.stationId&&p.enabled);
    const method=props.paymentMethods.find(m=>m.id===row.paymentMethodId);
    if(!plan||!bonus.workers.includes(row.workforceId)||!method||method.code==='NIL'||row.effectiveTo&&row.effectiveTo<plan.starts_on)return null;
    if(!saved)return <small>Save the mapping first to choose an attendance bonus.</small>;
    const cycle=nextMonth(bonus.today);
    if(row.effectiveFrom>cycle || row.effectiveTo&&row.effectiveTo<cycle)return <small>Bonus changes require a mapping covering {dateLabel(cycle)}.</small>;
    const member=bonus.members.find(m=>m.mapping_id===row.mappingId&&m.workforce_id===row.workforceId);
    if(member&&member.payment_method_id!==row.paymentMethodId)return <small>Payment method changed. Review the bonus assignment.</small>;
    if(method.isActive===false || !/^(PER_PACKET($|_)|MG_PER_(DAY|MONTH)$|FIXED_?PAY_PER_(DAY|MONTH))/.test(method.code))return null;
    return <MemberBonus key={row.mappingId+member?.updated_at+plan.updated_at} plan={plan} row={row} member={member} today={bonus.today} custom={bonus.custom}/>;
  }}}/>;
}
