'use client';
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
function terms(r:BonusRules){
  return '₹'+r.bonus/100+' / '+(r.reward==='day'?'attended day':r.reward==='monthly'?'month':'delivery')+
    ' · '+r.cutoff+' IST · '+bonusTarget(r,30,30)+'/30 or '+bonusTarget(r,31,31)+'/31 days · up to '+r.maxLate+' late';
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
  const locked=plan?plan.starts_on<=today||!edit:!add;
  return <section className="panel">
    <h2>DA attendance bonus</h2>
    <p className="subtle">Choose a station, then assign individual DAs in <a href="/provider-id-mapping?mapping=all">ID Mapping</a>. Base rates stay unchanged.</p>
    <div style={fields}><label>Station<select value={station} onChange={e=>{
      const id=e.target.value,p=plans.find(v=>v.station_id===id);
      setStation(id);setRules(p?.rules??defaults);setEnabled(p?.enabled??true);
    }}><option value="">Choose station</option>{stations.map(s=><option key={s.id} value={s.id}>{s.station_code}{plans.find(p=>p.station_id===s.id)?.enabled?' · Enabled':''}</option>)}</select></label>
    {station&&<label>Start date<input readOnly value={plan?.starts_on??nextMonth(today)}/></label>}
    {station&&<label>Status<select disabled={locked} value={enabled?'on':'off'} onChange={e=>setEnabled(e.target.value==='on')}><option value="on">Enabled</option><option value="off">Off</option></select></label>}</div>
    {station&&<><fieldset disabled={locked} style={{...fields,border:0,padding:0}}><DaBonusRules rules={rules} onChange={setRules}/></fieldset>
    <p>{bonusRuleError(rules)||terms(rules)}</p>
    {locked?<small>Read only · Started plans are locked to preserve payouts.</small>:<Save key={station} label="Save station rules" disabled={!!bonusRuleError(rules)} save={()=>saveStationBonus(station,rules,plan?.updated_at||'',enabled)}/>}</>}
  </section>;
}
function MemberBonus({row,plan,member,today,custom}:{row:ProviderFirstMappingRow;plan:Plan;member?:Member;today:string;custom:boolean}){
  const [mode,setMode]=useState<'station'|'off'|'custom'>(member?.enabled?member.custom_rules?'custom':'station':'off');
  const [rules,setRules]=useState(member?.custom_rules??plan.rules);
  const start=member?.starts_on||[plan.starts_on,nextMonth(today)].sort().at(-1)!;
  const locked=start<=today;
  const current=member?.enabled?(member.custom_rules??plan.rules):null;
  return <details style={{gridColumn:'1 / -1',padding:'8px 10px',background:'#f2f7fc',borderRadius:8}}>
    <summary style={{cursor:'pointer'}}>Attendance bonus · {current?terms(current):'Not assigned · Add bonus'} · {start}</summary>
    {!locked&&<><label>Apply attendance bonus?
      <select value={mode} onChange={e=>setMode(e.target.value as typeof mode)}>
        <option value="off">No bonus</option><option value="station">Station rules</option>
        {(custom||member?.custom_rules)&&<option value="custom">Individual rules</option>}
      </select></label>
      {mode==='station'&&<p>{terms(plan.rules)}</p>}
      {mode==='custom'&&<div style={fields}><DaBonusRules rules={rules} onChange={setRules}/></div>}
      <Save label="Save bonus" disabled={mode==='custom'&&(!custom||!!bonusRuleError(rules))||mode==='off'&&!member?.enabled}
        save={()=>saveMemberBonus({mapping:row.mappingId,station:row.stationId,worker:row.workforceId,method:row.paymentMethodId,version:member?.updated_at??'',planVersion:plan.updated_at,mode,custom:mode==='custom'?rules:null})}/>
    </>}
    {locked&&<small>Started assignments are locked to preserve payouts.</small>}
  </details>;
}
export function BonusMappingWorksheet({bonus,...props}:ComponentProps<typeof ProviderFirstMappingWorksheet>&{bonus:{plans:Plan[];members:Member[];workers:string[];today:string;custom:boolean}}){
  return <ProviderFirstMappingWorksheet {...props} bonusControls={{member:(row,saved)=>{
    const plan=bonus.plans.find(p=>p.station_id===row.stationId&&p.enabled);
    const method=props.paymentMethods.find(m=>m.id===row.paymentMethodId);
    if(!plan||!bonus.workers.includes(row.workforceId)||!method||method.code==='NIL'||row.effectiveTo&&row.effectiveTo<plan.starts_on)return null;
    if(!saved)return <small>Save the mapping first to choose an attendance bonus.</small>;
    const member=bonus.members.find(m=>m.mapping_id===row.mappingId&&m.workforce_id===row.workforceId);
    if(member&&member.payment_method_id!==row.paymentMethodId)return <small>Payment method changed. Review the bonus assignment.</small>;
    return <MemberBonus key={row.mappingId+member?.updated_at+plan.updated_at} plan={plan} row={row} member={member} today={bonus.today} custom={bonus.custom}/>;
  }}}/>;
}
