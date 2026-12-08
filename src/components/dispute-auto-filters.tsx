"use client";
import {useEffect,useMemo,useRef,useState,useTransition} from "react";
import {usePathname,useRouter} from "next/navigation";
import {AttendanceMultiSelect} from "./attendance-multi-select";
import {disputeFilterOptions,type DisputeFilterSelection,type DisputeFacetRow} from "../lib/payout-dispute-filters";
import styles from "./payout-review-desk.module.css";
import {disputeFilterHref} from "../lib/dispute-live-state";
import {useDisputeLiveUpdates} from "./dispute-live-updates";

export function DisputeAutoFilters({selected,facets,labels,query,view,run,size}:{
 selected:DisputeFilterSelection;facets:(DisputeFacetRow&{id:string})[];labels:Record<"status"|"station"|"category",Record<string,string>>;
 query:string;view:string;run:string;size:number;
}){
 const router=useRouter(),pathname=usePathname(),[pending,startTransition]=useTransition();
 const [search,setSearch]=useState(query),[values,setValues]=useState(selected);
 const live=useDisputeLiveUpdates();
 const options=useMemo(()=>{
 const liveFacets=facets.flatMap(row=>{const update=live?.updates.get(row.id);return view==="mine"&&update?.removed?[]:[{...row,status:update?.status??row.status}];});
 const choices=disputeFilterOptions(liveFacets,{...values,status:values.status.length?values.status:["active"]});
 return {
  status:choices.status.filter(value=>value!=="active").map(value=>({value,label:labels.status[value]??value})),
  station:choices.station.map(value=>({value,label:labels.station[value]??value})),
  category:choices.category.map(value=>({value,label:labels.category[value]??value})),
  month:choices.month.map(value=>({value,label:/^\d{4}-\d{2}$/.test(value)?new Date(value+"-01T00:00:00Z").toLocaleDateString("en-IN",{month:"short",year:"numeric",timeZone:"UTC"}):value}))
 };
 },[facets,live?.updates,values,view,labels]);
 const current=useRef({selected,query}),timer=useRef<ReturnType<typeof setTimeout>>();
 useEffect(()=>{current.current={selected,query};setValues(selected);setSearch(query);},[JSON.stringify(selected),query]);
 useEffect(()=>()=>clearTimeout(timer.current),[]);
 function navigate(){
  clearTimeout(timer.current);
  startTransition(()=>router.replace(disputeFilterHref(pathname,current.current.selected,current.current.query,view,run,size),{scroll:false}));
 }
 function select(key:keyof DisputeFilterSelection,next:string[]){
  const selected={...current.current.selected,[key]:next};current.current={...current.current,selected};setValues(selected);navigate();
 }
 return <form className={styles.filters} style={{position:"relative"}} aria-busy={pending} onSubmit={event=>{event.preventDefault();navigate();}}>
  <input type="search" aria-label="Search disputes" placeholder="Search associate, DropX ID or reason" value={search} onChange={event=>{const query=event.target.value;setSearch(query);current.current={...current.current,query};clearTimeout(timer.current);timer.current=setTimeout(navigate,300);}}/>
  <AttendanceMultiSelect name="status" label="Dispute status" allLabel="All active stages" defaultValues={values.status.filter(v=>v!=="active")} options={options.status} onChange={next=>select("status",next)}/>
  <AttendanceMultiSelect name="station" label="Station" allLabel="All stations" defaultValues={values.station} options={options.station} onChange={next=>select("station",next)}/>
  <AttendanceMultiSelect name="category" label="Category" allLabel="All categories" defaultValues={values.category} options={options.category} onChange={next=>select("category",next)}/>
  <AttendanceMultiSelect name="month" label="Pay period" allLabel="Any month" defaultValues={values.month} options={options.month} onChange={next=>select("month",next)}/>
  <button type="button" className="button secondary" onClick={()=>{clearTimeout(timer.current);current.current={selected:{status:["active"],station:[],category:[],month:[]},query:""};setSearch("");setValues(current.current.selected);navigate();}}>Reset</button>
  {pending?<span role="status" className={styles.hint} style={{position:"absolute",right:12,bottom:"100%"}}>Filtering…</span>:null}
 </form>;
}
