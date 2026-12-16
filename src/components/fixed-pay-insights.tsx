'use client';
import { Fragment, useMemo, useState, useTransition, useRef, useEffect } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { fixedPayDimensions, fixedPayTotals, filterFixedPay, type FixedPayDimension, type FixedPayFilters, type FixedPayRow } from '@/lib/ops-pulse/fixed-pay-insights';
import { fixedPayGroups, filterFixedGroups, sortFixedGroups, fixedPayFacet, fixedPayReasons, type FixedGroup, type FixedView, type FixedColumns, type FixedColumn, type FixedSort } from '@/lib/ops-pulse/fixed-pay-insights';
const labels = {region:'Region',cluster:'Cluster / AOM',code:'Station',payType:'Pay type'};
const empty = (): FixedPayFilters => ({region:[],cluster:[],code:[],payType:[]});
const money = (n:number|null) => n === null ? '—' : `₹${n.toLocaleString('en-IN',{maximumFractionDigits:2})}`;
function Picker({dimension,options,selected,onChange}:{dimension:FixedPayDimension;options:string[];selected:string[];onChange:(s:string[])=>void}) {
  const [search,setSearch]=useState('');
  const ref=useRef<HTMLDetailsElement>(null);
  useEffect(()=>{const close=(e:PointerEvent)=>{if(ref.current&&!ref.current.contains(e.target as Node))ref.current.open=false;};document.addEventListener('pointerdown',close);return()=>document.removeEventListener('pointerdown',close);},[]);
  const visible=options.filter(v=>v.toLowerCase().includes(search.toLowerCase()));
  return <details ref={ref} className="fixed-filter" onKeyDown={e=>{if(e.key==='Escape'&&ref.current){ref.current.open=false;ref.current.querySelector('summary')?.focus();}}}><summary><small>{labels[dimension]}</small><strong>{selected.length ? selected.length === 1 ? selected[0] : `${selected.length} selected` : 'All'}</strong></summary><div className="fixed-popover"><input aria-label={`Search ${labels[dimension]}`} placeholder="Search…" value={search} onChange={e=>setSearch(e.target.value)}/><button type="button" onClick={()=>onChange([])}>Clear selection</button>{visible.map(v=><label key={v}><input type="checkbox" checked={selected.includes(v)} onChange={()=>onChange(selected.includes(v)?selected.filter(s=>s!==v):[...selected,v])}/>{v}</label>)}{!visible.length && <p>No matching options</p>}<button type="button" onClick={()=>{if(ref.current)ref.current.open=false;}}>Done</button></div></details>;
}

type Header = [FixedColumn, string];
const common: Header[] = [['workDays','Days'],['deliveries','Delivered'],['returns','C-returns']];
const endColumns: Header[] = [['cost','DA cost'],['cps','CPS'],['pending','Needs input']];
const headers: Record<FixedView, Header[]> = {
  station: [['label','Station'],['associates','DAs'],...common,...endColumns],
  associate: [['label','Associate'],['station','Station'],...common,['salary','Fixed / MG'],['variable','Variable'],['fuel','Fuel'],...endColumns],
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
        <b>{row.payType}</b><span>{row.dropx_id}</span><span>{row.provider_ids.join(' · ')}</span>
        <span>{row.work_dates.length} work day{row.work_dates.length===1?"":"s"} · {row.work_bases.join(' / ') || 'No work recorded'}</span>
        <span>{count(row.deliveries + row.customer_returns)} shipments</span>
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
  const [showFilters,setShowFilters] = useState(false);
  const all = useMemo(()=>fixedPayGroups(rows,view),[rows,view]);
  const groups = useMemo(()=>sortFixedGroups(filterFixedGroups(all,columns),sort),[all,columns,sort]);
  const statuses = useMemo(()=>[...new Set([
    ...filterFixedGroups(all,{...columns,status:''}).map(g=>g.status),
    ...(columns.status?[columns.status]:[]),
  ])].sort(),[all,columns]);
  const active = Boolean(columns.label || columns.station || columns.status ||
    Object.values(columns.ranges ?? {}).some(r=>r?.min || r?.max));
  function change(next: FixedColumns) { setColumns(next); setPage(0); }
  return {view, groups, sort, setSort, columns, change, active, statuses, page, setPage, showFilters, setShowFilters};
}
type TableState = ReturnType<typeof usePayTable>;

function ColumnInput({column,table}:{column:Header; table:TableState}) {
  const [key,label] = column, {columns,change,statuses} = table;
  if (key==='label' || key==='station') return <input aria-label={'Filter '+label} placeholder={label} value={columns[key]||''}
    onChange={e=>change({...columns,[key]:e.target.value})}/>;
  if (key==='pending') return <select aria-label="Filter input status" value={columns.status||''} onChange={e=>change({...columns,status:e.target.value})}>
    <option value="">All</option>{statuses.map(status=><option key={status}>{status}</option>)}
  </select>;
  const range = columns.ranges?.[key];
  return <div className="fp-bounds">{(['min','max'] as const).map(field=>
    <input key={field} type="number" step="any" placeholder={field} aria-label={label+' '+field}
      value={range?.[field]||''} onChange={e=>change({...columns,ranges:{...columns.ranges,[key]:{...range,[field]:e.target.value}}})}/>
  )}</div>;
}

function StationDetail({group}:{group:FixedGroup}) {
  const table = usePayTable(group.items,'associate',group.pending ? {key:'pending',descending:true} : defaultSort);
  return <div className="fp-child">
    <div className="fixed-toolbar"><strong>{group.station} · {group.items[0].stationName}</strong>
      <span>Fixed / MG {money(group.salary)} · Variable {money(group.variable)} · Fuel {money(group.fuel)}</span>
      <TableControls table={table}/>
    </div>
    <PayTable table={table}/>
  </div>;
}

function TableControls({table}:{table:TableState}) {
  return <div className="fp-actions">
    <button aria-pressed={table.showFilters} onClick={()=>table.setShowFilters(!table.showFilters)}>Column filters{table.active?' •':''}</button>
    {table.active && <button onClick={()=>table.change({})}>Clear columns</button>}
  </div>;
}

function PayTable({table}:{table:TableState}) {
  const {view,groups,sort,setSort,page,setPage,showFilters} = table;
  const [expanded,setExpanded] = useState<Set<string>>(()=>new Set());
  const size = 50, current = Math.min(page,Math.max(0,Math.ceil(groups.length/size)-1));
  const visible = groups.slice(current*size,(current+1)*size);
  const head = headers[view];
  function toggle(id:string) {
    setExpanded(old=>{const next=new Set(old); if(next.has(id)) next.delete(id); else next.add(id); return next;});
  }
  function cell(g:FixedGroup,key:FixedColumn) {
    if (key==='label') return <button className="fp-open" aria-expanded={expanded.has(g.id)} onClick={()=>toggle(g.id)}>
      <span aria-hidden>{expanded.has(g.id)?'▾':'▸'}</span><span>{g.label}<small>{view==='station'?
        [g.items[0].cluster,g.items[0].region].join(' · '):g.items[0].dropx_id}</small></span></button>;
    if (key==='station') return g.station;
    if (key==='pending') return g.pending ?
      <button className="fp-alert" aria-expanded={expanded.has(g.id)} onClick={()=>toggle(g.id)}>
        {view==='station'?g.pending+' DA'+(g.pending>1?'s':''):'Why?'} <span aria-hidden>{expanded.has(g.id)?'▴':'▾'}</span>
      </button> : '—';
    if (key==='cps') return g.cps===null ? (g.pending?'Pending':'No volume') : <b>{money(g.cps)}</b>;
    if (key==='cost') return <strong>{money(g.cost)}</strong>;
    if (key==='salary'||key==='variable'||key==='fuel') return money(g[key]);
    return count(g[key]);
  }
  return <>
    <div className="fp-scroll">
      <table className={'fp-table fp-'+view} aria-label={view==='station'?'Fixed pay by station':'Fixed pay by associate'}>
        <thead><tr>{head.map(([key,label])=><th scope="col" key={key} aria-sort={sort.key===key?(sort.descending?'descending':'ascending'):'none'}>
          <button onClick={()=>{setSort({key,descending:sort.key===key?!sort.descending:!['label','station'].includes(key)});setPage(0);}}>
            {label} <span aria-hidden>{sort.key===key?(sort.descending?'↓':'↑'):'↕'}</span>
          </button></th>)}</tr>
          {showFilters && <tr className="fp-filter-row">{head.map(column=><td key={column[0]}><ColumnInput column={column} table={table}/></td>)}</tr>}
        </thead>
        <tbody>{visible.map(g=><Fragment key={g.id}>
          <tr className={expanded.has(g.id)?'fp-selected':''}>{head.map(([key])=><td key={key}>{cell(g,key)}</td>)}</tr>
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
      <div><h1>Fixed Pay DA</h1><small>Shipments through {sourceDate || '—'}</small></div>
      <form className="fixed-period" onSubmit={e=>{e.preventDefault();apply();}}>
        <label>From <input type="date" required max={end} value={start} onChange={e=>setStart(e.target.value)}/></label>
        <label>To <input type="date" required min={start} max={today} value={end} onChange={e=>setEnd(e.target.value)}/></label>
        <button className="fp-primary" disabled={pending}>Apply</button>
        <button type="button" onClick={()=>apply(today,today)}>Today</button>
        <button type="button" onClick={()=>apply(today.slice(0,7)+'-01',today)}>MTD</button>
        <button type="button" disabled={pending} onClick={()=>transition(()=>router.refresh())}>{pending?'Refreshing…':'Refresh'}</button>
      </form>
    </header>
    <section className="fixed-filters" aria-label="Fixed pay filters">
      {fixedPayDimensions.map(d=><Picker key={d} dimension={d} options={choices[d]} selected={filters[d]}
        onChange={values=>{pageOne();setFilters({...filters,[d]:values});}}/>)}
      <input aria-label="Find associate or ID" placeholder="Associate, ID or station…" value={search} onChange={e=>{pageOne();setSearch(e.target.value);}}/>
      <button onClick={()=>{setFilters(empty());setSearch('');stations.change({});associates.change({});}}>Reset</button>
    </section>
    <section className="fixed-kpis" aria-label="Overall fixed pay totals">
      {[
        ['Stations',new Set(filtered.map(r=>r.code)).size],['DAs',total.associates],['Delivered',total.deliveries],
        ['C-returns',total.returns],['Shipments',total.shipments],[total.pending?'Known DA cost':'DA cost',money(total.cost)],
        ['Weighted CPS',money(total.cps)],
      ].map(([label,value])=><div key={label}><small>{label}</small><strong>{typeof value==='number'?count(value):value}</strong></div>)}
      <button className="fp-pending" aria-pressed={table.columns.status==='Needs input'}
        onClick={()=>table.change({...columns,status:columns.status==='Needs input'?'':'Needs input'})}>
        <small>Needs input</small><strong>{total.pending} DA{total.pending===1?'':'s'}</strong>
      </button>
    </section>
    <div className="fixed-toolbar">
      <div className="fp-actions" role="group" aria-label="Switch view">
        <button aria-pressed={view==='station'} onClick={()=>setView('station')}>Stations</button>
        <button aria-pressed={view==='associate'} onClick={()=>setView('associate')}>Associates</button>
      </div>
      <small>{groups.length} results · {count(total.workDays)} DA-days · {total.noVolume} DAs with cost but no shipments</small>
      <TableControls table={table}/>
      {canExport && <div className="fp-actions">
        <button className="fp-primary" disabled={!filtered.length || exporting || pending} onClick={exportExcel}>
          {exporting?'Preparing…':'Export Excel'}
        </button>
        <button disabled={!filtered.length || pending} onClick={exportCsv}>Export filtered CSV</button>
      </div>}
    </div>
    {exportError && <p role="alert">{exportError}</p>}
    <PayTable key={view} table={table}/>
    <details className="fp-help"><summary>How CPS is calculated</summary>
      <p>Fixed pay or minimum guarantee, variable pay and fuel divided by deliveries plus C-returns. Vehicle rent is excluded. Days count each associate once per date. Costs are estimates before deductions.</p>
      <p>When inputs are missing, DA cost includes only confirmed amounts. Expand a station and select an associate to see the affected dates. CPS stays blank until the inputs are available.</p>
    </details>
  </div>;
}
