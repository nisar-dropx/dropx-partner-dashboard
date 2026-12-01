import type { StockItem } from "./physical-audit-policy.ts";
import type { PackageHistoryEvent } from "./tracking-lookup.ts";
export type AuditCustodyEvidence = {
  version: 1; state: "station" | "road" | "rts" | "away" | "delivered" | "unknown";
  station: string | null; at: string | null; sourceAt: string | null; sourceState: string;
  reason: string;
};
const stateOf=(s: unknown)=>String(s||"").trim().toUpperCase().replace(/[ -]+/g,"_");
const customer=(s: string|null)=>/^CUSTOMER_ADDRESS(?:_\d+)?$/i.test(s||"");
const stationCode=(s: string|null)=>/^[A-Z0-9]{4}$/.test(s||"") ? s : null;
/** A status update is not a custody movement. In particular OTHER failures
 * entered after a receipt must never put the parcel back with the last driver. */
export function auditCustodyEvidence(body: {
  stationCode?: string|null; packageStatus?: string|null; lastUpdatedTime?: string|null;
  history?: PackageHistoryEvent[]; historyComplete?: boolean;
}): AuditCustodyEvidence {
  const history=(body.history||[]).filter(e=>Number.isFinite(Date.parse(e.time||"")))
    .slice().sort((a,b)=>Date.parse(a.time!)-Date.parse(b.time!));
  const latest=history.at(-1), sourceAt=body.lastUpdatedTime||latest?.time||null;
  const result:AuditCustodyEvidence={version:1,state:"unknown",station:body.stationCode||null,at:null,sourceAt,sourceState:stateOf(body.packageStatus),reason:"Custody history needs verification"};
  const complete=body.historyComplete===true || body.historyComplete==null && history.length>0 && history.length<20;
  // The newest status must be represented; an old/partial history cannot prove
  // that no dispatch happened after its last receipt.
  if(!complete || !latest || !Number.isFinite(Date.parse(sourceAt||"")) || Math.abs(Date.parse(sourceAt||"")-Date.parse(latest.time!))>=1000)return result;
  const canonical=(s:string)=>stateOf(s)==="UNDELIVERABLE"?"DELIVERY_FAILED":stateOf(s);
  if(canonical(latest.state)!==canonical(body.packageStatus||""))return result;
  const times=new Map<string,string>();
  for(const e of history){const t=new Date(e.time!).toISOString(),s=canonical(e.state);if(times.has(t)&&times.get(t)!==s)return result;times.set(t,s);}
  let movement:AuditCustodyEvidence|null=null;
  for(const e of history){
    const s=stateOf(e.state), source=stationCode(e.source), destination=stationCode(e.destination);
    if(["DELIVERED","CASH_AT_STATION","CASH_IN_ASSOCIATE","CASH_WITH_ASSOCIATE"].includes(s))
      movement={...result,state:"delivered",at:e.time,reason:"Delivery confirmed in SCC"};
    else if(["RECEIVED","INDUCTED","INDUCT","HELD","AT_STATION","ARRIVED","READY_FOR_FC_RETURN"].includes(s))
      movement={...result,state:"station",station:customer(e.destination)?source:destination||source||body.stationCode||null,at:e.time,reason:"Station receipt / hold after the last route"};
    else if(["IN_TRANSIT_DS_TO_FC","DEPARTED_FOR_FC","RETURNED_TO_FC","IN_TRANSIT_DS_TO_DS"].includes(s)
      || ["IN_TRANSIT","DEPARTED"].includes(s) && !customer(e.destination) && Boolean(e.destination))
      movement={...result,state:"away",station:destination||body.stationCode||null,at:e.time,reason:"Onward movement confirmed in SCC"};
    else if(["OUT_FOR_DELIVERY","IN_TRANSIT_TO_CUSTOMER","ON_ROAD_WITH_DELIVERY_ASSOCIATE"].includes(s)
      || ["IN_TRANSIT","DEPARTED"].includes(s) && customer(e.destination))
      movement={...result,state:"road",station:source||body.stationCode||null,at:e.time,reason:"Customer delivery dispatch confirmed"};
    else if(["PICKUP_DONE","MFN_PICKUP_DONE","IN_TRANSIT_CUSTOMER_TO_DS"].includes(s))
      movement={...result,state:"rts",station:destination||body.stationCode||null,at:e.time,reason:"Collected parcel awaiting station receipt"};
    else if(["DELIVERY_FAILED","DELIVERY_ATTEMPTED","DELIVERY_REJECTED","REJECTED"].includes(s)
      && stateOf(e.reasonCode)!=="OTHER" && movement?.state==="road")
      movement={...(movement as AuditCustodyEvidence),state:"rts",at:e.time,reason:"Delivery attempt after dispatch; no later receipt"};
    else if(["DELIVERY_FAILED","DELIVERY_ATTEMPTED","UNDELIVERABLE","DELIVERY_REJECTED","REJECTED"].includes(s) && stateOf(e.reasonCode)!=="OTHER" && movement?.state!=="rts")movement=null;
    else if(!["DELIVERY_FAILED","DELIVERY_ATTEMPTED","UNDELIVERABLE","DELIVERY_REJECTED","REJECTED","MANIFESTED"].includes(s)) movement=null;
  }
  if(movement?.state==="station" && movement.station && result.station && movement.station!==result.station)
    return {...result,reason:"Current station and receipt history disagree"};
  return movement || result;
}

export function auditEvidenceMatches(row:{state:string;updatedAt:string|null},proof:AuditCustodyEvidence|undefined) {
  const alias=(s:string)=>stateOf(s)==="UNDELIVERABLE"?"DELIVERY_FAILED":stateOf(s);
  return proof?.version===1 && alias(row.state)===alias(proof.sourceState)
    && Number.isFinite(Date.parse(row.updatedAt||"")) && Math.abs(Date.parse(row.updatedAt!)-Date.parse(proof.sourceAt||""))<1000;
}

/** Apply only evidence for the exact current source event; never an older lookup.
 * Called before a baseline is frozen. Existing audit baselines remain immutable. */
export function reconcileAuditCustody(row:StockItem,station:string,proof?:AuditCustodyEvidence):StockItem {
  if(row.kind==="review" || !auditEvidenceMatches(row,proof))return row;
  const custody=proof!;
  if(custody.state==="station" && custody.station===station)
    return {...row,kind:"expected",custody};
  return {...row,custody};
}
