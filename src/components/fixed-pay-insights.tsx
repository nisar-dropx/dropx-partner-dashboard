'use client';
import { Fragment, useMemo, useState, useTransition, useRef, useEffect } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronDown, ChevronRight, Columns3, Download, Filter, RotateCw, Search, X } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { fixedPayDimensions, fixedPayTotals, filterFixedPay, type FixedPayDimension, type FixedPayFilters, type FixedPayRow } from '@/lib/ops-pulse/fixed-pay-insights';
import { fixedPayByType, fixedPayGroups, filterFixedGroups, sortFixedGroups, fixedPayFacet, fixedPayReasons, type FixedGroup, type FixedView, type FixedColumns, type FixedColumn, type FixedSort } from '@/lib/ops-pulse/fixed-pay-insights';
const labels = {region:'Region',cluster:'Cluster / AOM',code:'Station',payType:'Pay type'};
const empty = (): FixedPayFilters => ({region:[],cluster:[],code:[],payType:[]});
const currency = new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR',minimumFractionDigits:2});
const money = (n:number|null) => n === null ? '—' : currency.format(n);
function Picker({dimension,options,selected,onChange}:{dimension:FixedPayDimension;options:string[];selected:string[];onChange:(s:string[])=>void}) {
  const [search,setSearch]=useState('');
  const ref=useRef<HTMLDetailsElement>(null);
  useEffect(()=>{const close=(e:PointerEvent)=>{if(ref.current&&!ref.current.contains(e.target as Node))ref.current.open=false;};document.addEventListener('pointerdown',close);return()=>document.removeEventListener('pointerdown',close);},[]);
  const visible=options.filter(v=>v.toLowerCase().includes(search.toLowerCase()));
  return <details ref={ref} className="fixed-filter" onKeyDown={e=>{if(e.key==='Escape'&&ref.current){ref.current.open=false;ref.current.querySelector('summary')?.focus();}}}><summary><small>{labels[dimension]}</small><strong>{selected.length ? selected.length === 1 ? selected[0] : `${selected.length} selected` : 'All'}</strong></summary><div className="fixed-popover"><input aria-label={`Search ${labels[dimension]}`} placeholder="Search…" value={search} onChange={e=>setSearch(e.target.value)}/><button type="button" onClick={()=>onChange([])}>Clear selection</button>{visible.map(v=><label key={v}><input type="checkbox" checked={selected.includes(v)} onChange={()=>onChange(selected.includes(v)?selected.filter(s=>s!==v):[...selected,v])}/>{v}</label>)}{!visible.length && <p>No matching options</p>}<button type="button" onClick={()=>{if(ref.current)ref.current.open=false;}}>Done</button></div></details>;
}

type Header = [FixedColumn, string];
const activity: Header[] = [['deliveries','Delivered'],['returns','C-returns'],['shipments','Shipments']];
const components: Header[] = [['salary','Fixed / MG'],['variable','Variable'],['fuel','Fuel']];
const amounts: Header[] = [['cost','DA cost'],['cps','CPS'],['pending','Status']];
const identity: Record<FixedView, Header[]> = {
  station: [['label','Station'],['cluster','Cluster / AOM'],['associates','DAs'],['workDays','DA-days']],
  associate: [['label','Associate'],['station','Station'],['workDays','Days']],
};
const count = (n:number) => n.toLocaleString('en-IN');
const formatDay = (s:string) => new Date(s+'T00:00:00Z').toLocaleDateString('en-GB',{day:'numeric',month:'short',timeZone:'UTC'});
const defaultSort: FixedSort = {key:'cost',descending:true};

function IssueDetails({group}:{group: FixedGroup}) {
  const issues = fixedPayReasons(group.items);
  return <div className="fp-person">
    {!!issues.length && <ul className="fp-reasons">{issues.map(({reason,dates}) =>
      <li key={reason}><strong>{reason}</strong> {dates.map(formatDay).join(', ')}</li>)}</ul>}
    {group.items.map((row,i) => <div key={i}>
      <div className="fp-line">
        <b>{row.payType}</b><span>{row.name} · {row.dropx_id}</span>
        {!!row.provider_ids.length && <span>Provider ID {row.provider_ids.join(' · ')}</span>}
        <span>{row.work_dates.length} work day{row.work_dates.length===1?"":"s"} · {row.work_bases.join(' / ') || 'No work recorded'}</span>
        <span>{count(row.deliveries + row.customer_returns)} shipments</span>
        <span>Fixed / MG <b>{money(row.salary)}</b></span><span>Variable <b>{money(row.variable)}</b></span>
        <span>Fuel <b>{money(row.fuel)}</b></span>
      </div>
      {row.periods.map((period,j) => <details key={j} className="fp-period">
        <summary>{formatDay(period.from)} – {formatDay(period.to)} · {period.source} · {money(period.salary + period.variable + period.fuel)}</summary>
        <div className="fp-line">
          <b>Effective {period.card_from}</b>
          {period.rates.map((rate,k) => <span key={k}>{rate.label} {money(rate.rate)} {rate.basis}</span>)}
        </div>
        <div className="fp-line">
          <span>{period.deliveries} delivered · {period.customer_returns} returns</span>
          <span>Fixed / MG {money(period.salary)}</span><span>Variable {money(period.variable)}</span><span>Fuel {money(period.fuel)}</span>
          {!!period.van && <span>Vehicle rent excluded {money(period.van)}</span>}
        </div>
        {period.production_details?.map((line,k) => <div key={k} className="fp-line">
          <b>{line.label}</b><span>{line.reported_units} reported · {line.threshold_units} minimum deducted</span>
          <span>{line.payable_units} × {money(line.rate)} = {money(line.amount)}</span>
        </div>)}
      </details>)}
    </div>)}
  </div>;
}

function usePayTable(rows: FixedPayRow[], view:FixedView, initialSort=defaultSort) {
  const [columns,setColumns] = useState<FixedColumns>({});
  const [sort,setSort] = useState<FixedSort>(initialSort);
  const [page,setPage] = useState(0);
  const [split,setSplit] = useState(false);
  const all = useMemo(()=>fixedPayGroups(rows,view),[rows,view]);
  const groups = useMemo(()=>sortFixedGroups(filterFixedGroups(all,columns),sort),[all,columns,sort]);
  const statuses = useMemo(()=>[...new Set([
    ...filterFixedGroups(all,{...columns,status:''}).map(g=>g.status),
    ...(columns.status?[columns.status]:[]),
  ])].sort(),[all,columns]);
  const [narrow,setNarrow]=useState(false);
  useEffect(()=>{
    const phone=window.matchMedia('(max-width:640px)');
    const update=()=>setNarrow(phone.matches);
    update();
    phone.addEventListener('change',update);
    return ()=>phone.removeEventListener('change',update);
  },[]);
  const head = narrow
    ? [identity[view][0], ...(split ? components : []), ...amounts, ...identity[view].slice(1), ...activity]
    : [...identity[view], ...activity, ...(split ? components : []), ...amounts];
  const applied = [...identity[view], ...activity, ...components, ...amounts].filter(([key])=>columnValue(columns,key));
  function change(next: FixedColumns) { setColumns(next); setPage(0); }
  return {view, groups, sort, setSort, columns, change, applied, statuses, page, setPage, head, split, setSplit, narrow};
}
type TableState = ReturnType<typeof usePayTable>;

function columnValue(columns:FixedColumns,key:FixedColumn) {
  if (key==='label'||key==='station'||key==='cluster') return columns[key]?.trim();
  if (key==='pending') return columns.status;
  const {min,max}=columns.ranges?.[key]??{};
  return min && max ? min+' – '+max : min ? '≥ '+min : max ? '≤ '+max : '';
}

function withoutColumn(columns:FixedColumns,key:FixedColumn):FixedColumns {
  if (key==='label'||key==='station'||key==='cluster') return {...columns,[key]:''};
  if (key==='pending') return {...columns,status:''};
  const ranges={...columns.ranges};
  delete ranges[key];
  return {...columns,ranges};
}

function ColumnInput({column,table}:{column:Header;table:TableState}) {
  const [key,label]=column, {columns,change,statuses,view}=table;
  if (key==='label'||key==='station'||key==='cluster') return <input type="search" aria-label={'Filter '+label}
    placeholder={key==='cluster'?'Manager name':key==='label' && view==='associate'?'Name, DropX or provider ID':'Station code or name'}
    value={columns[key]||''} onChange={e=>change({...columns,[key]:e.target.value})}/>;
  if (key==='pending') return <select aria-label="Filter status" value={columns.status||''}
    onChange={e=>change({...columns,status:e.target.value})}>
    <option value="">All statuses</option>{statuses.map(status=><option key={status}>{status}</option>)}
  </select>;
  const range=columns.ranges?.[key];
  return <>
    <div className="fp-bounds">{(['min','max'] as const).map(field=>
      <label key={field}>{field==='min'?'Minimum':'Maximum'}
        <input type="number" inputMode="decimal" step="any" placeholder="Any" aria-label={label+' '+field}
          value={range?.[field]||''} onChange={e=>change({...columns,ranges:{...columns.ranges,[key]:{...range,[field]:e.target.value}}})}/>
      </label>
    )}</div>
    {range?.min && range.max && Number(range.min)>Number(range.max) && <small role="alert">Minimum exceeds maximum.</small>}
  </>;
}

function ColumnHeader({column,table}:{column:Header;table:TableState}) {
  const [key,label]=column, {columns,change,sort,setSort,setPage}=table;
  const value=columnValue(columns,key);
  const sorted=sort.key===key;
  const [open,setOpen]=useState(false);
  const trigger=useRef<HTMLButtonElement>(null);
  const panel=useRef<HTMLFormElement>(null);
  function close() {setOpen(false);trigger.current?.focus({preventScroll:true});}
  useEffect(()=>{
    if (!open) return;
    const button=trigger.current!, form=panel.current!;
    // Keep filters outside the clipping bounds of both nested, scrolling tables.
    function position(){
      const rect=button.getBoundingClientRect();
      const top=rect.bottom+6, height=form.offsetHeight;
      form.style.left=Math.max(8,Math.min(rect.left,window.innerWidth-form.offsetWidth-12))+'px';
      form.style.top=Math.max(8,top+height>window.innerHeight-8?rect.top-height-6:top)+'px';
    }
    function dismiss(e:Event){
      if (!form.contains(e.target as Node) && !button.contains(e.target as Node)) setOpen(false);
    }
    position();
    const resized=new ResizeObserver(position);
    resized.observe(form);
    form.querySelector<HTMLElement>('input,select')?.focus({preventScroll:true});
    document.addEventListener('pointerdown',dismiss);
    document.addEventListener('focusin',dismiss);
    window.addEventListener('resize',position);
    window.addEventListener('scroll',position,true);
    return ()=>{
      resized.disconnect();
      document.removeEventListener('pointerdown',dismiss);
      document.removeEventListener('focusin',dismiss);
      window.removeEventListener('resize',position);
      window.removeEventListener('scroll',position,true);
    };
  },[open]);
  const Arrow=sorted?(sort.descending?ArrowDown:ArrowUp):ArrowUpDown;
  const text=['label','station','cluster'].includes(key);
  const nextDescending=sorted?!sort.descending:!text;
  function order(descending:boolean) {
    setSort({key,descending});
    setPage(0);
    if (open) close();
  }
  return <th scope="col" data-col={key} aria-sort={sorted?(sort.descending?'descending':'ascending'):'none'}>
    <div className="fp-heading">
      <button type="button" className="fp-sort" title={'Sort '+label+(nextDescending?' descending':' ascending')}
        onClick={()=>order(nextDescending)}>
        {label}<Arrow size={13} strokeWidth={sorted?2.7:2} aria-hidden/>
      </button>
      <button type="button" ref={trigger} className="fp-funnel" aria-expanded={open} aria-haspopup="dialog"
        aria-label={'Filter '+label} title={'Filter '+label+(value?' · '+value:'')} data-active={Boolean(value)}
        onClick={()=>setOpen(!open)}><Filter size={13} strokeWidth={2.2} fill={value?'currentColor':'none'} aria-hidden/></button>
      {open && <form ref={panel} role="dialog" aria-label={label+' filter'} className="fp-column-menu"
        onKeyDown={event=>{if(event.key==='Escape'){event.preventDefault();close();}}}
        onSubmit={event=>{event.preventDefault();close();}}>
        <div className="fp-directions" role="group" aria-label={'Sort '+label}>
          <button type="button" aria-pressed={sorted && !sort.descending} onClick={()=>order(false)}>
            <ArrowUp size={13} aria-hidden/>{text?'A to Z':key==='pending'?'Ready first':'Low to high'}
          </button>
          <button type="button" aria-pressed={sorted && sort.descending} onClick={()=>order(true)}>
            <ArrowDown size={13} aria-hidden/>{text?'Z to A':key==='pending'?'Pending first':'High to low'}
          </button>
        </div>
        <strong>Filter {label}</strong>
        <ColumnInput table={table} column={column}/>
        <div className="fp-actions"><button type="button" onClick={()=>{change(withoutColumn(columns,key));close();}}>Clear</button>
          <button className="fp-primary">Done</button></div>
      </form>}
    </div>
  </th>;
}

function TableControls({table}:{table:TableState}) {
  return <button type="button" className="fp-split" title="Show fixed / MG, variable and fuel columns" aria-pressed={table.split} onClick={()=>{
    if (table.split && components.some(([key])=>key===table.sort.key)) { table.setSort(defaultSort);table.setPage(0); }
    table.setSplit(!table.split);
  }}><Columns3 size={14} aria-hidden/>{table.split?'Hide pay split':'Pay split'}</button>;
}

function StationDetail({group}:{group:FixedGroup}) {
  const byType=useMemo(()=>fixedPayByType(group.items),[group.items]);
  const [chosen,setChosen]=useState('');
  const selected=byType.find(t=>t.type===chosen);
  const data=selected??group;
  const table=usePayTable(data.items,'associate',group.pending?{key:'pending',descending:true}:defaultSort);
  return <div className="fp-child">
    <div className="fixed-toolbar">
      <strong>{group.station}{group.items[0].stationName!==group.station && ' · '+group.items[0].stationName}</strong>
      <span>{group.cluster} · {group.items[0].region}</span>
      <div className="fp-amounts"><span>Fixed / MG <b>{money(data.salary)}</b></span>
        <span>Variable <b>{money(data.variable)}</b></span><span>Fuel <b>{money(data.fuel)}</b></span></div>
    </div>
    <div className="fixed-toolbar">
      <div className="fp-types" role="group" aria-label={'Pay types at '+group.station}>
        {byType.length>1 && <button aria-pressed={!selected} onClick={()=>{setChosen('');table.setPage(0);}}>All pay types</button>}
        {byType.map(item=><button key={item.type} aria-pressed={chosen===item.type} disabled={byType.length===1}
          onClick={()=>{setChosen(chosen===item.type?'':item.type);table.setPage(0);}}>
          {item.type} · {item.associates} DA{item.associates===1?'':'s'} · {money(item.cost)}
        </button>)}
      </div>
      <TableControls table={table}/>
    </div>
    <PayTable table={table}/>
  </div>;
}

function PayTable({table}:{table:TableState}) {
  const {view,groups,page,setPage,head,applied,columns,change}=table;
  const [expanded,setExpanded]=useState<Set<string>>(()=>new Set());
  const scroll=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if (!scroll.current) return;
    scroll.current.scrollTop=0;
    if (table.narrow) scroll.current.scrollLeft=0;
  },[page,table.split,table.narrow]);
  const size=50, current=Math.min(page,Math.max(0,Math.ceil(groups.length/size)-1));
  const visible=groups.slice(current*size,(current+1)*size);
  function toggle(id:string) {
    setExpanded(old=>{const next=new Set(old); if(next.has(id)) next.delete(id); else next.add(id); return next;});
  }
  function cell(g:FixedGroup,key:FixedColumn) {
    const first=g.items[0], open=expanded.has(g.id);
    if (key==='label') {
      const detail=view==='station'?[first.stationName!==g.label && first.stationName,first.region].filter(Boolean).join(' · '):first.dropx_id;
      const Arrow=open?ChevronDown:ChevronRight;
      return <button className="fp-open" aria-expanded={open} title={g.label+' · '+detail} onClick={()=>toggle(g.id)}>
        <Arrow size={15} aria-hidden/><strong>{g.label}</strong><small>{detail}</small></button>;
    }
    if (key==='station') return <span title={first.stationName}>{g.station}</span>;
    if (key==='cluster') return <span title={g.cluster} className="fp-cluster">{g.managerName}</span>;
    if (key==='pending') return g.pending ?
      <button className="fp-alert" aria-expanded={open} onClick={()=>toggle(g.id)}>
        {view==='station'?g.pending+(table.narrow?'':g.pending>1?' DAs':' DA')+' pending':'Needs input'} <ChevronDown size={12} aria-hidden/>
      </button> : <span className={g.shipments?'fp-ready':'fp-none'}>{g.status}</span>;
    if (key==='cps') return g.cps===null ? <span className="fp-none" title={g.status}>—</span> : <b>{money(g.cps)}</b>;
    if (key==='cost') return <strong>{money(g.cost)}</strong>;
    if (key==='salary'||key==='variable'||key==='fuel') return money(g[key]);
    return count(g[key]);
  }
  return <>
    {!!applied.length && <div className="fp-chips" aria-label="Active column filters">
      {applied.map(([key,label])=><button key={key} onClick={()=>change(withoutColumn(columns,key))}
        aria-label={'Remove '+label+' filter'}>{label} {columnValue(columns,key)} <X size={12} aria-hidden/></button>)}
      {applied.length>1 && <button onClick={()=>change({})}>Clear columns</button>}
    </div>}
    <div className="fp-scroll" ref={scroll}>
      <table className={'fp-table fp-'+view} aria-label={view==='station'?'Fixed pay by station':'Fixed pay by associate'}>
        <thead><tr>{head.map(column=><ColumnHeader key={column[0]} column={column} table={table}/>)}</tr></thead>
        <tbody>{visible.map(g=><Fragment key={g.id}>
          <tr className={expanded.has(g.id)?'fp-selected':''}>
            {head.map(([key])=><td data-col={key} key={key}>{cell(g,key)}</td>)}
          </tr>
          {expanded.has(g.id) && <tr><td className="fp-expanded" colSpan={head.length}>
            {view==='station'?<StationDetail group={g}/>:<IssueDetails group={g}/>}
          </td></tr>}
        </Fragment>)}
        {!groups.length && <tr><td className="fp-empty" colSpan={head.length}>No matching {view==='station'?'stations':'associates'}. Check the dates or clear filters.</td></tr>}
        </tbody>
      </table>
    </div>
    {groups.length>size && <div className="fixed-toolbar">
      <small>{current*size+1}–{current*size+visible.length} of {groups.length}</small>
      <div className="fp-actions"><button disabled={!current} onClick={()=>setPage(current-1)}>Previous</button>
        <button disabled={(current+1)*size>=groups.length} onClick={()=>setPage(current+1)}>Next</button></div>
    </div>}
  </>;
}


export function FixedPayInsights({rows,from,to,today,sourceDate,canExport}:{rows:FixedPayRow[];from:string;to:string;today:string;sourceDate:string|null;canExport:boolean}) {
  const router=useRouter(), params=useSearchParams();
  const [filters,setFilters]=useState(empty),[search,setSearch]=useState(''),[view,setView]=useState<FixedView>('station');
  const [start,setStart]=useState(from),[end,setEnd]=useState(to),[pending,transition]=useTransition();
  const matches=useMemo(()=>filterFixedPay(rows,filters,search),[rows,filters,search]);
  const stations=usePayTable(matches,'station'), associates=usePayTable(matches,'associate');
  const table=view==='station'?stations:associates;
  const {columns,groups} = table;
  const choices=useMemo(()=>Object.fromEntries(fixedPayDimensions.map(d=>
    [d,fixedPayFacet(rows,filters,search,d,view,columns)])) as Record<FixedPayDimension,string[]>,[rows,filters,search,view,columns]);
  const filtered=useMemo(()=>groups.flatMap(g=>g.items),[groups]);
  const total=useMemo(()=>fixedPayTotals(filtered),[filtered]);
  const [revision,setRevision]=useState(0);
  const [exporting,setExporting] = useState(false);
  const [exportError,setExportError] = useState('');
  async function exportExcel() {
    if (!canExport || exporting || !filtered.length) return;
    setExporting(true);
    setExportError('');
    try {
      const {fixedPayWorkbook} = await import('@/lib/ops-pulse/fixed-pay-workbook');
      const bytes = await fixedPayWorkbook(filtered,from,to,sourceDate);
      const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)],{
        type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      }));
      const link = document.createElement('a');
      link.href=url;
      link.download=`fixed-pay-da-${from}-to-${to}.xlsx`;
      link.click();
      window.setTimeout(()=>URL.revokeObjectURL(url),60000);
    } catch {
      setExportError('Excel export failed. Retry or choose a shorter date range.');
    } finally {
      setExporting(false);
    }
  }
  function pageOne(){stations.setPage(0);associates.setPage(0);}
  function apply(first=start,last=end){
    const q=new URLSearchParams(params.toString());
    q.set('from',first);q.set('to',last);
    transition(()=>router.push(`/cps/fixed-pay-da?${q}`));
  }
  function exportCsv(){const header=['Station','Associate','DropX ID','Region','Cluster / AOM','Pay type','Deliveries','C-returns','Fixed / MG','Variable','Fuel','DA cost','CPS','Input status','Reason and affected dates'];const out=[header,...filtered.map(r=>{const t=fixedPayTotals([r]);return [r.code,r.name,r.dropx_id,r.region,r.cluster,r.payType,r.deliveries,r.customer_returns,r.salary,r.variable,r.fuel,t.cost,t.cps??'',t.pending?'Needs input':t.shipments?'Ready':'No shipments',fixedPayReasons([r]).map(i=>i.reason+' ('+i.dates.join(', ')+')').join(' | ')];})].map(row=>row.map(v=>`"${String(v).replace(/^[=+@-]/,"'$&").replaceAll('"','""')}"`).join(',')).join('\r\n');const url=URL.createObjectURL(new Blob(['\uFEFF',out],{type:'text/csv;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download=`fixed-pay-da-${from}-${to}.csv`;a.click();URL.revokeObjectURL(url);}
  return <div className="fixed-pay-workspace">
    <header>
      <div className="fp-title"><h1>Fixed Pay DA</h1><small>{sourceDate?'Shipments through '+formatDay(sourceDate)+' '+sourceDate.slice(0,4):'No shipment date'}</small></div>
      <form className="fixed-period" onSubmit={e=>{e.preventDefault();apply();}}>
        <label>From <input type="date" required max={end} value={start} onChange={e=>setStart(e.target.value)}/></label>
        <label>To <input type="date" required min={start} max={today} value={end} onChange={e=>setEnd(e.target.value)}/></label>
        <button className="fp-primary" disabled={pending}>Apply</button>
        <button type="button" onClick={()=>apply(today,today)}>Today</button>
        <button type="button" onClick={()=>apply(today.slice(0,7)+'-01',today)}>MTD</button>
        <button type="button" disabled={pending} onClick={()=>transition(()=>router.refresh())}><RotateCw size={13} aria-hidden/>{pending?'Refreshing…':'Refresh'}</button>
      </form>
    </header>
    <section className="fixed-filters" aria-label="Fixed pay filters">
      {fixedPayDimensions.map(d=><Picker key={d} dimension={d} options={choices[d]} selected={filters[d]}
        onChange={values=>{pageOne();setFilters({...filters,[d]:values});}}/>)}
      <button onClick={()=>{setFilters(empty());setSearch('');stations.change({});associates.change({});setRevision(v=>v+1);}}>Reset</button>
      <label className="fp-search"><Search size={14} aria-hidden/><input type="search" aria-label="Find associate or ID" placeholder="Associate, ID or station…" value={search} onChange={e=>{pageOne();setSearch(e.target.value);}}/></label>
    </section>
    <section className="fixed-kpis" aria-label="Overall fixed pay totals">
      {[
        ['Stations',new Set(filtered.map(r=>r.code)).size],['DAs',total.associates],['Delivered',total.deliveries],
        ['C-returns',total.returns],['Shipments',total.shipments],[total.pending?'Known DA cost':'DA cost',money(total.cost)],
        ['Weighted CPS',total.pending?'Pending':total.shipments?money(total.cps):filtered.length?'No shipments':'—'],
      ].map(([label,value])=><div key={label}><small>{label}</small><strong>{typeof value==='number'?count(value):value}</strong></div>)}
      <button className="fp-pending" aria-pressed={table.columns.status==='Needs input'}
        onClick={()=>table.change({...columns,status:columns.status==='Needs input'?'':'Needs input'})}>
        <small>Needs input <Filter size={12} aria-hidden/></small><strong>{total.pending} DA{total.pending===1?'':'s'}</strong>
      </button>
    </section>
    <div className="fixed-toolbar">
      <div className="fp-actions fp-switch" role="group" aria-label="Switch view">
        <button aria-pressed={view==='station'} onClick={()=>setView('station')}>Stations</button>
        <button aria-pressed={view==='associate'} onClick={()=>setView('associate')}>Associates</button>
      </div>
      <small aria-live="polite">{groups.length} result{groups.length===1?'':'s'} · {count(total.workDays)} DA-days{total.noVolume>0 && <> · {total.noVolume} DA{total.noVolume===1?'':'s'} with cost but no shipments</>}</small>
      <TableControls table={table}/>
      {canExport && <div className="fp-actions">
        <button className="fp-excel" aria-label="Export filtered Excel" disabled={!filtered.length || exporting || pending} onClick={exportExcel}>
          <Download size={14} aria-hidden/>{exporting?'Preparing…':'Excel'}
        </button>
        <button disabled={!filtered.length || pending} onClick={exportCsv} aria-label="Export filtered CSV">CSV</button>
      </div>}
    </div>
    {exportError && <p role="alert">{exportError}</p>}
    <PayTable key={view+revision} table={table}/>
    <details className="fp-help"><summary>How CPS is calculated</summary>
      <p>Fixed pay or minimum guarantee, variable pay and fuel divided by deliveries plus C-returns. Vehicle rent is excluded. Days count each associate once per date. Costs are estimates before deductions.</p>
      <p>When inputs are missing, DA cost includes only confirmed amounts. Expand a station and select an associate to see the affected dates. CPS is pending until the inputs are available. Pay type counts can overlap when an associate changes rates. Filters inside a station affect its detail only. Exports use the main table filters.</p>
    </details>
  </div>;
}
