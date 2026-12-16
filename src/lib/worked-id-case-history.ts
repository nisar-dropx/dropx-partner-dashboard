import { readWorkedIdRows, workedIdReadBatches } from "./worked-id-read";

type Row = Record<string, any>;
export type CaseChange = {
  workDate: string;
  station: string;
  at: string;
  actor: string;
  action: string;
  details: string[];
  note: string;
};
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const decisions: Record<string,string> = {
  worked: "Work allocated from another ID",
  confirmed_work: "Work confirmed",
  not_worked: "Marked absent",
  other_work: "Other work approved",
  reopened: "Reopened for review",
};
function label(s: Row) {
  if (s.decision === "confirmed_work" && s.reason?.startsWith("Other - Mark Present: ")) return "Marked present";
  return decisions[s.decision] || "Review updated";
}
const training: Record<string,string> = {
  training: "Buddy training requested", approve_training: "Buddy training approved",
  reject_training: "Buddy training rejected", replace_review: "Training replaced by a review",
};

function allocations(state: Row, worker: string, incoming: boolean, sourceLabels: Map<string,string>) {
  const shares = (state.shares || []).filter((s:Row)=>incoming || s.owner_workforce_id === worker);
  return shares.map((s:Row,i:number)=>{
    const q = s.quantities || {};
    const counts = [[q.total_delivery, "deliveries"], [q.c_return, "C-return"], [q.mfn, "MFN"], [q.mfn_return, "MFN return"]]
      .filter(([n])=>Number(n)>0).map(([n,type])=>n+" "+type).join(", ");
    const owner = s.owner_worked ? "owner also worked" : s.owner_absence_confirmed ? "owner marked absent" : "";
    return [sourceLabels.get(s.source_shipment_id) || (shares.length>1 ? "Source "+(i+1) : "ID allocation"), counts, owner].filter(Boolean).join(" · ");
  }).filter(Boolean);
}

// Project only case facts. Never pass the original snapshots, routing lists or profile records to the browser.
export async function loadWorkedIdCaseHistory(
  db: any, company: string, scope: string[] | null, station: string, worker: string,
  period: {from:string;to:string}, params: URLSearchParams,
): Promise<{rows:CaseChange[]}> {
  if (!uuid.test(worker) || !uuid.test(station) || (scope && !scope.includes(station))) throw Error("Invalid review case.");
  const bulk = params.get("periodId");
  const dates = [...new Set((params.get("dates") || "").split(","))].sort();
  if (bulk ? !uuid.test(bulk) || params.has("dates") : dates.length>31 || dates.some(d=>
    !/^\d{4}-\d{2}-\d{2}$/.test(d) || d<period.from || d>period.to || d.endsWith("-00")
  )) throw Error("Select valid work dates within this month.");
  const read = async(make:()=>any) => {
    const result = await readWorkedIdRows(()=>make().order("id"));
    if (result.error || !result.data) throw Error("History could not be loaded. Please retry.");
    return result.data;
  };
  const fromTable = (table:string, fields:string)=>db.from(table).select(fields).eq("company_id",company);
  const allowed = (query:any, key="station_id")=>scope ? query.in(key,scope) : query;
  const stations = new Map<string,string>((await read(()=>allowed(fromTable("stations","id,station_code"),"id")))
    .map(s=>[s.id,s.station_code]));
  if (!stations.has(station)) throw Error("Location unavailable.");
  let from = dates[0], to = dates[dates.length-1];
  const attendance = () => allowed(fromTable("workforce_payout_attendance_values",
    "id,station_id,workforce_id,effective_from,effective_to,attendance_basis,quantity,created_at,created_by,updated_at,updated_by"))
    .eq("workforce_id",worker);
  const input = bulk ? await read(()=>attendance().eq("id",bulk).eq("station_id",station)
    .lte("effective_from",period.to).gte("effective_to",period.from)) : [];
  if (bulk) {
    if (input.length!==1) throw Error("This attendance period has changed. Refresh the review.");
    from=input[0].effective_from;
    to=input[0].effective_to;
  }
  const includes = (date:string)=>bulk ? from<=date && date<=to : dates.includes(date);
  const events = (table:string, fields="") => allowed(fromTable(table,"id,actor_id,created_at,after_state,before_state"+fields),
    "after_state->>station_id").gte("after_state->>work_date",from).lte("after_state->>work_date",to);
  const reviews = ()=>events("workforce_worked_id_events");
  // Removed shares survive only in before_state. Include their reversals in the ID owner's history too.
  const owner = {shares:[{owner_workforce_id:worker}]};
  const [own,received,removed,requests,moves,values,overrides] = await Promise.all([
    read(()=>reviews().eq("after_state->>workforce_id",worker)),
    read(()=>reviews().contains("after_state",owner)),
    read(()=>reviews().contains("before_state",owner)),
    read(()=>events("workforce_buddy_training_events",",action").eq("after_state->>workforce_id",worker)),
    read(()=>fromTable("workforce_joining_events","id,actor_id,actor_name,created_at,details")
      .eq("workforce_id",worker).eq("event_code","provider_mapping_location_moved")
      .gte("details->>effective_from",period.from < from ? period.from : from).lte("details->>effective_from",to)),
    bulk ? input : read(()=>attendance().lte("effective_from",to).gte("effective_to",from)),
    read(()=>allowed(fromTable("workforce_payout_attendance_overrides",
      "id,station_id,work_date,attendance_status,work_day_units,created_at,created_by,updated_at,updated_by"))
      .eq("workforce_id",worker).gte("work_date",from).lte("work_date",to)),
  ]);
  const changes: (CaseChange & {actorId:string; order:number})[] = [];
  function add(e:Row, date:string, site:string, action:string, details:string[]=[], note="") {
    if(!stations.has(site) || !e.created_at) return;
    changes.push({workDate:date,station:stations.get(site)!,at:e.created_at,actorId:e.actor_id,
      actor:e.actor_name || "", action, details, note:note || "", order:Number(e.after_state?.version || 0)});
  }
  const saved=[...new Map([...own,...received,...removed].map(e=>[e.id,e])).values()]
    .filter(e=>includes(e.after_state.work_date) && stations.has(e.after_state.station_id));
  const sourceIds=[...new Set<string>(saved.flatMap(e=>[e.before_state,e.after_state].flatMap(s=>
    s && stations.has(s.station_id) ? (s.shares || []).map((sh:Row)=>sh.source_shipment_id).filter(Boolean) : [])))];
  const sourceLabels=new Map<string,string>();
  const codes=new Set(stations.values());
  const sources=await workedIdReadBatches(sourceIds,60,ids=>read(()=>fromTable("cps_shipment_daily",
    "id,provider_employee_id,station_code").in("id",ids)));
  for (const item of sources.flat()) if (codes.has(item.station_code) && item.provider_employee_id)
    sourceLabels.set(item.id,item.station_code+" · ID "+item.provider_employee_id);
  for (const e of saved) {
    const s=e.after_state;
    const direct=s.workforce_id===worker;
    const b=e.before_state;
    const prior=b && stations.has(b.station_id) && b.workforce_id===s.workforce_id ? b : null;
    const next=allocations(s,worker,direct,sourceLabels);
    const previous=prior ? allocations(prior,worker,direct,sourceLabels) : [];
    if (!direct && !next.length && !previous.length) continue;
    const details:string[]=[];
    if (direct && prior && label(prior)!==label(s)) details.push("Previously · "+label(prior));
    if (direct && s.payroll_station_id && stations.has(s.payroll_station_id)) {
      const before = prior && stations.get(prior.payroll_station_id);
      const after = stations.get(s.payroll_station_id);
      details.push("Pay station · "+(before && before!==after ? before+" → " : "")+after);
    }
    if (direct && s.attendance_confirmed) details.push("Attendance confirmed");
    if (direct) for(const a of s.attendance_adjustments || [])
      details.push("Uploaded attendance · "+(Number(a.delta)>0?"+1 day":Number(a.delta)<0?"−1 day":"unchanged"));
    if (previous.length && previous.join("|")!==next.join("|")) details.push(...previous.map((v:string)=>"Before · "+v));
    details.push(...next);
    add(e,s.work_date,s.station_id,direct ? label(s) : next.length ? "Work assigned from this ID" : "ID allocation removed",
      details,direct ? s.reason : "");
  }
  for (const e of requests) {
    const s=e.after_state;
    if(includes(s.work_date)) add(e,s.work_date,s.station_id,training[e.action] || "Training updated",
      s.status ? ["Status · "+s.status] : [],s.decision_note || s.reason);
  }
  for (const e of moves) {
    const m=e.details;
    if (!stations.has(m.previous_station_id) || !stations.has(m.new_station_id)) continue;
    add(e,"From "+m.effective_from,m.new_station_id,"Station changed",
      [stations.get(m.previous_station_id)+" → "+stations.get(m.new_station_id)]);
  }
  for(const a of [...values,...overrides]) {
    const dated=!!a.work_date;
    if (dated ? !includes(a.work_date) : !bulk && !dates.some(d=>a.effective_from<=d && d<=a.effective_to)) continue;
    const date=dated ? a.work_date : a.effective_from+" – "+a.effective_to;
    const current=dated ? [a.attendance_status,a.work_day_units==null ? "" : a.work_day_units+" day units"].filter(Boolean) :
      [a.quantity+" "+a.attendance_basis];
    const changed=a.updated_at && Date.parse(a.updated_at)>Date.parse(a.created_at);
    const title=dated ? "Daily attendance" : "Bulk attendance";
    add({created_at:a.created_at,actor_id:a.created_by},date,a.station_id,title+" recorded",changed ? [] : current);
    if(changed) add({created_at:a.updated_at,actor_id:a.updated_by},date,a.station_id,title+" last updated",current);
  }
  const actorIds=[...new Set(changes.map(c=>c.actorId).filter(Boolean))];
  const people=await workedIdReadBatches(actorIds,80,ids=>read(()=>fromTable("profiles","id,full_name").in("id",ids)));
  const names=new Map(people.flat().map(p=>[p.id,p.full_name]));
  const rows = changes.sort((a,b)=>Date.parse(b.at)-Date.parse(a.at) || b.order-a.order || b.workDate.localeCompare(a.workDate))
    .map(({actorId,order, ...c})=>({...c,actor:names.get(actorId) || c.actor || (actorId?"User unavailable · "+actorId.slice(-8):"User not recorded")}));
  return {rows};
}
