'use client';
import {useEffect,useId,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {Filter,X} from 'lucide-react';
import type {AuditDimension,AuditFilters} from '@/lib/ops-pulse/adhoc-reconciliation';
import styles from './report.module.css';

export const columnFilterGroups: {title:string;dimensions:AuditDimension[]}[]=[
 {title:'Date / request',dimensions:[]},
 {title:'Station',dimensions:['region','cluster','station']},
 {title:'DA / ID used',dimensions:['provider']},
 {title:'Payment head / performer',dimensions:['head','mode','reason']},
 {title:'Expense / payment',dimensions:['status','bankStatus']},
 {title:'This request effect',dimensions:['treatment','applied']},
 {title:'Published daily earnings',dimensions:[]},
 {title:'Attention',dimensions:['attention']}
];

export function ColumnFilter({title,dimensions,labels,filters,values,onChange}:{title:string;dimensions:AuditDimension[];labels:Record<AuditDimension,string>;filters:AuditFilters;values:(key:AuditDimension)=>string[];onChange:(key:AuditDimension,selection:string[])=>void}){
 const [position,setPosition]=useState<{top:number;left:number;maxHeight:number}|null>(null);
 const [dimension,setDimension]=useState(dimensions[0]);const [search,setSearch]=useState('');
 const trigger=useRef<HTMLButtonElement>(null);const menu=useRef<HTMLDivElement>(null);const searchInput=useRef<HTMLInputElement>(null);const id=useId();
 const active=dimensions.some(k=>(filters[k]||[]).length>0);
 const close=()=>{setPosition(null);trigger.current?.focus();};
 useEffect(()=>{
  if(!position)return;
  searchInput.current?.focus();
  const outside=(event:PointerEvent)=>{if(!menu.current?.contains(event.target as Node)&&!trigger.current?.contains(event.target as Node))setPosition(null);};
  const reposition=()=>setPosition(null);
  const scroll=(event:Event)=>{if(!menu.current?.contains(event.target as Node))setPosition(null);};
  document.addEventListener('pointerdown',outside);window.addEventListener('resize',reposition);document.addEventListener('scroll',scroll,true);
  return()=>{document.removeEventListener('pointerdown',outside);window.removeEventListener('resize',reposition);document.removeEventListener('scroll',scroll,true);};
 },[position]);
 if(!dimensions.length)return <span>{title}</span>;
 const options=values(dimension).filter(v=>v.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));
 const selected=filters[dimension]||[];
 const allShown=options.length>0&&options.every(v=>selected.includes(v));
 return <div className={styles.columnHeading}><span>{title}</span><button ref={trigger} type="button" className={`${styles.filterTrigger} ${active?styles.filterActive:''}`} aria-label={`Filter ${title}${active?' (active)':''}`} aria-expanded={Boolean(position)} aria-controls={position?id:undefined} aria-haspopup="dialog" onClick={()=>{
  if(position){close();return;}const rect=trigger.current!.getBoundingClientRect();const top=Math.min(rect.bottom+6,Math.max(8,window.innerHeight-260));
  setSearch('');setPosition({top,left:Math.max(8,Math.min(rect.right-300,window.innerWidth-308)),maxHeight:Math.max(180,window.innerHeight-top-12)});
 }}><Filter size={14}/></button>{position?createPortal(<div id={id} ref={menu} role="dialog" aria-label={`${title} filters`} className={styles.columnMenu} style={position} onKeyDown={e=>{if(e.key==='Escape'){e.stopPropagation();close();}}}>
  <div className={styles.menuTop}><strong>{title}</strong><button type="button" aria-label={`Close ${title} filters`} onClick={close}><X size={15}/></button></div>
  {dimensions.length>1?<div className={styles.filterDimensions}>{dimensions.map(k=><button key={k} type="button" aria-pressed={dimension===k} onClick={()=>{setDimension(k);setSearch('');searchInput.current?.focus();}}>{labels[k]}{(filters[k]||[]).length?<span aria-label="Active filter"> ●</span>:null}</button>)}</div>:null}
  <input ref={searchInput} aria-label={`Search ${labels[dimension]}`} placeholder={`Search ${labels[dimension].toLowerCase()}…`} value={search} onChange={e=>setSearch(e.target.value)}/>
  <div className={styles.menuActions}><button type="button" disabled={!options.length} onClick={()=>onChange(dimension,allShown?selected.filter(v=>!options.includes(v)):[...new Set([...selected,...options])])}>{allShown?'Deselect shown':'Select all shown'}</button><button type="button" disabled={!selected.length} onClick={()=>onChange(dimension,[])}>Clear</button></div>
  <div className={styles.menuOptions}>{options.map(value=><label key={value}><input type="checkbox" checked={selected.includes(value)} onChange={()=>onChange(dimension,selected.includes(value)?selected.filter(v=>v!==value):[...selected,value])}/><span>{value}</span></label>)}{!options.length?<p>No matching options</p>:null}</div>
 </div>,document.body):null}</div>;
}
