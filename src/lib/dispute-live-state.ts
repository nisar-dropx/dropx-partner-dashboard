import type {DisputeFilterSelection} from "./payout-dispute-filters.ts";
export type DisputeChange={id:string;fromStatus:string;status?:string;version?:number;removed?:boolean};
export function mergeDisputeChange<T extends DisputeChange>(prior:Map<string,T>,value:T){
 const previous=prior.get(value.id);
 if(previous?.version && value.version && previous.version>value.version)return prior;
 const next=new Map(prior);next.set(value.id,{...value,fromStatus:previous?.fromStatus??value.fromStatus});return next;
}
export function liveDisputeCount(initial:number,statuses:readonly string[],updates:Iterable<DisputeChange>){
 let value=initial;for(const update of updates)value+=Number(statuses.includes(update.status??update.fromStatus))-Number(statuses.includes(update.fromStatus));
 return Math.max(0,value);
}
export function disputeFilterHref(pathname:string,selected:DisputeFilterSelection,query:string,view:string,run:string,size:number){
 const params=new URLSearchParams({view,size:String(size)});
 if(run)params.set("run",run);if(query.trim())params.set("q",query.trim());
 for(const key of ["status","station","category","month"] as const)for(const value of selected[key])params.append(key,value);
 return `${pathname}?${params}`;
}
