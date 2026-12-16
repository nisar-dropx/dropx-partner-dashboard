"use client";
import { WorkedIdCaseHistory } from "./worked-id-case-history";
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { workedIdRequest } from '@/lib/worked-id-request';
import styles from './worked-id-provider-activity.module.css';
import {FleetMultiSelect} from './fleet-multi-select';
import {filterWorkedIdActivity} from '@/lib/worked-id-activity-filters';

export function WorkedIdProviderActivity({providerId,name,stationId,month:initialMonth}:{providerId:string;name:string;stationId:string;month:string}) {
  const [open,setOpen]=useState(false),[month,setMonth]=useState(initialMonth),[data,setData]=useState<any>(null),[error,setError]=useState(''),[loading,setLoading]=useState(false),[retry,setRetry]=useState(0);
  const box=useRef<HTMLElement>(null),trigger=useRef<HTMLButtonElement>(null);
  const emptyFilters={dates:[] as string[],stations:[] as string[],biometric:[] as string[],delivery:[] as string[],query:''};
  const [filters,setFilters]=useState(emptyFilters);
  const visibleRows=filterWorkedIdActivity(data?.rows||[],filters);
  const time=(value:string)=>!value?'Time unavailable':/^\d{2}:\d{2}/.test(value)?value.slice(0,5):Number.isNaN(new Date(value).getTime())?'Time unavailable':new Date(value).toLocaleTimeString('en-IN',{timeZone:'Asia/Kolkata',hour:'2-digit',minute:'2-digit'});
  useEffect(()=>{
    if(!open)return;
    let active=true;
    setLoading(true);setError('');setData(null);setFilters(emptyFilters);
    void workedIdRequest(`/api/provider-mapping/worked-id-review?${new URLSearchParams({station:stationId,month,provider:providerId})}`,{cache:'no-store'})
      .then(result=>{if(active)setData(result);}).catch(e=>{if(active)setError(e.message || 'Could not load provider activity. Please retry.');}).finally(()=>{if(active)setLoading(false);});
    return ()=>{active=false;};
  },[open,month,stationId,providerId,retry]);
  useEffect(()=>{if(open)box.current?.focus();},[open]);
  function close(){setOpen(false);trigger.current?.focus();}
  return <><button ref={trigger} type="button" className={styles.link} onClick={()=>{setMonth(initialMonth);setOpen(true);}}>{providerId} · {name || 'View activity'}</button>
    {open && createPortal(<div className={styles.backdrop} onKeyDown={e=>{
      e.stopPropagation();
      if(e.key==='Escape'){e.preventDefault();close();}
      if(e.key==='Tab'){
        const nodes=box.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),summary');
        if(!nodes?.length)return;const first=nodes[0],last=nodes[nodes.length-1];
        if(e.shiftKey&&(document.activeElement===first||document.activeElement===box.current)){e.preventDefault();last.focus();}
        else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}
      }
    }}><section ref={box} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Provider ID daily activity" className={styles.dialog}>
      <header><div><strong>{providerId}</strong><small>{data?.names?.join(' / ') || name} · {data?.stationCode || 'Provider activity'}</small></div><button type="button" className="button secondary compact" onClick={close}>Back to review</button></header>
      <div className={styles.toolbar}><label>Month <input type="month" value={month} onChange={e=>setMonth(e.target.value)} /></label><span>Permitted stations · date-effective mapping</span></div>
      {loading && <p role="status">Loading daily activity…</p>}
      {error && <p role="alert">{error} <button type="button" onClick={()=>setRetry(n=>n+1)}>Retry</button></p>}
      {data && <div className={styles.filters} aria-label="Activity filters">
        <input aria-label="Search activity" placeholder="Name, DropX ID or date" value={filters.query} onChange={e=>setFilters(f=>({...f,query:e.target.value}))}/>
        <FleetMultiSelect label="Dates" allLabel="All dates" values={filters.dates} onChange={dates=>setFilters(f=>({...f,dates}))} options={data.rows.map((r:any)=>({value:r.date,label:r.date.slice(8)+' '+new Date(r.date+'T00:00:00Z').toLocaleString('en-IN',{month:'short',timeZone:'UTC'})}))}/>
        <FleetMultiSelect label="Stations" allLabel="All stations" values={filters.stations} onChange={stations=>setFilters(f=>({...f,stations}))} options={[...new Set<string>(data.rows.flatMap((r:any)=>r.stationBreakdown.map((s:any)=>s.station)))].sort().map(value=>({value,label:value}))}/>
        <FleetMultiSelect label="Biometric" allLabel="All punches" values={filters.biometric} onChange={biometric=>setFilters(f=>({...f,biometric}))} options={[{value:'present',label:'Punch recorded'},{value:'missing',label:'No punch recorded'},{value:'unmapped',label:'No mapped associate'}]}/>
        <FleetMultiSelect label="Deliveries" allLabel="All counts" values={filters.delivery} onChange={delivery=>setFilters(f=>({...f,delivery}))} options={[{value:'low',label:'1–14 deliveries'},{value:'regular',label:'15 or more'},{value:'zero',label:'Zero deliveries'},{value:'missing',label:'No report'}]}/>
        <button type="button" className="button secondary compact" onClick={()=>setFilters(emptyFilters)}>Reset</button>
      </div>}
      {data && <div className={styles.trend} aria-label="Monthly delivery trend">
        <strong>{visibleRows.length} of {data.rows.length} days</strong>
        <span>{visibleRows.filter((r:any)=>r.deliveries>0&&r.deliveries<15).length} below 15</span>
        <span>{visibleRows.reduce((n:number,r:any)=>n+(r.deliveries||0),0)} deliveries</span>
        <div className={styles.dayStrip}>{[...visibleRows].reverse().map((r:any)=><button type="button" key={r.date} title={r.date+': '+(r.deliveries===null?'No report':r.deliveries+' deliveries')} className={r.deliveries>0&&r.deliveries<15?styles.lowDay:''} onClick={()=>box.current?.querySelector('[data-date="'+r.date+'"]')?.scrollIntoView({block:'nearest'})}><small>{r.date.slice(8)}</small><b>{r.deliveries??'—'}</b></button>)}</div>
      </div>}
      {data && <div className={styles.scroll}><table><thead><tr><th>Date</th><th>Deliveries</th><th>C-return / MFN</th><th>Biometric · IST</th><th>Mapped DropX ID</th><th>Payment structure</th></tr></thead><tbody>{!visibleRows.length&&<tr><td colSpan={6}>No days match these filters.</td></tr>}{visibleRows.map((r:any)=><tr key={r.date} data-date={r.date} className={r.deliveries>0&&r.deliveries<15?styles.lowDay:undefined}>
        <td>{r.date.slice(8)} {new Date(r.date+'T00:00:00Z').toLocaleString('en-IN',{month:'short',timeZone:'UTC'})}</td>
        <td>{r.deliveries ?? '—'}{r.deliveries===null && <small>No report</small>}{r.stationBreakdown?.map((s:any)=><small key={s.station}>{s.station} · {s.deliveries}</small>)}</td><td>{r.returns ?? '—'} / {r.mfn ?? '—'}</td>
        <td>{!r.attendance?.length?'No mapped associate':r.attendance.map((a:any)=><div key={a.workerId}>{r.attendance.length>1&&<small>{a.dropxId} · {a.name}</small>}{a.count?<details><summary className={styles.present}>{a.count} {a.count===1?'punch':'punches'}{a.events.length>0&&<small>{time(a.events[0].time)}{a.events.length>1?' / '+time(a.events[a.events.length-1].time):''}</small>}</summary>{a.events.map((p:any,i:number)=><small key={i}>{time(p.time)} · {p.station}</small>)}{a.elsewhere>0&&<small>{a.elsewhere} recorded at another location</small>}</details>:<span className={styles.warning}>No punch recorded</span>}</div>)}</td>
        <td>{r.conflict && <strong className={styles.warning}>Mapping conflict</strong>}{r.plans.length?r.plans.map((p:any)=><small key={p.id}><strong>{p.dropxId || 'Unmapped'}</strong> · {p.name}</small>):'No mapping'}
          {r.attendance?.map((a:any)=><div key={a.workerId}>
            {r.attendance.length>1 && <small>{a.dropxId}</small>}
            <WorkedIdCaseHistory rows={[{workerId:a.workerId,stationId,date:r.date}]} />
          </div>)}
        </td>
        <td>{r.plans.length?r.plans.map((p:any)=><details key={p.id}><summary>{p.method}</summary><small>{p.client}</small>{p.rates.map((c:any)=><small key={c.code}>{c.label}: {c.value===null?'Not configured':Number.isFinite(Number(c.value))?'₹'+Number(c.value).toLocaleString('en-IN'):String(c.value)} / {(c.schedule || 'unit').replace('per_','').replaceAll('_',' ')}</small>)}{p.threshold && <small>Production thresholds apply</small>}</details>):'—'}</td>
      </tr>)}</tbody></table></div>}
    </section></div>,document.body)}
  </>;
}
