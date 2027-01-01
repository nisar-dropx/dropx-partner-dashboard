export const lscHome="https://logistics.amazon.in/supportcentral";
export type Listing={ticket:string;station:string;updated:string;resolved:boolean};
export type Target={ticket:string;station:string;tag:string;path:string;expected:string[]};
export type Coverage={
  pages:number;listed:number;read:number;files:number;failed:number;complete:boolean;stage:string;
  expectedShipments:number;tracked:number;visible:number;verified:number;missing:number;cached:number;eligible:number;
  pendingFiles:number;unverifiedStations:number;unread:number;reason?:string;diagnostic:boolean;
};
export const initialCoverage=():Coverage=>({
  pages:0,listed:0,read:0,files:0,failed:0,complete:false,stage:"start",expectedShipments:0,tracked:0,visible:0,verified:0,
  missing:0,cached:0,eligible:0,pendingFiles:0,unverifiedStations:0,unread:0,diagnostic:false
});

// The tracker supplies case numbers and shipment keys. Only independently
// verified case paths are eligible for a direct read on the fixed Amazon host.
type TrackedShipment={ticket:string;station:string;portal_station:string|null;case_path:string|null;month:string;tid:string};
export function trackedCases(rows:TrackedShipment[]){
  const result=new Map<string,Target>();
  const paths=new Map<string,string>();
  if(rows.length>=1000)throw Error("tracker-limit");
  for(const row of rows){
    const {ticket,station,month,tid}=row;
    const tag=row.portal_station||station,path=row.case_path||"";
    if(!/^\d{8}$/.test(ticket)||![station,tag].every(x=>/^[A-Z0-9]{3,10}$/.test(x))||
       !/^\d{4}-(0[1-9]|1[012])$/.test(month)||!/^\d{10,16}$/.test(tid)||
       (path&&(!/^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/.test(path)||paths.has(path)&&paths.get(path)!==ticket)))throw Error("case-config");
    if(path)paths.set(path,ticket);
    const target:Target=result.get(ticket)||{ticket,station,tag,path,expected:[]};
    if(target.station!==station||target.tag!==tag||path&&target.path&&path!==target.path||
       target.expected.includes(month+":"+tid))throw Error("tracker-conflict");
    target.path ||= path;
    target.expected.push(month+":"+tid);
    result.set(ticket,target);
  }
  return result;
}

export function confirmedHeader(body:string,t:Pick<Target,"ticket"|"tag">){
  const sections=body.replace(/\r\n?/g,"\n").replace(/\u00a0/g," ").split(/\nActivities\s*\n/);
  const fields=sections[0].split(/\nDescription\s*\n/);
  if(sections.length!==2 || fields.length!==2)return null;
  const [head,description]=fields;
  if(!head.includes("DROP-{"+t.ticket+"}")||head.split("Delivery-station")[1]?.trim().split(/\s/)[0]!==t.tag||
    !/Category of support\s+Payments\s+Type of support\s+Recoveries\/(Network Losses|Security and Loss Prevention)\s+Date opened/i.test(head)||
    !/loss bucket|network losses|re-?dispute|\bSLP\b/i.test(description||""))return null;
  const status=head.match(/\bStatus\s+(.*?)\s+Category of support/i)?.[1]?.trim();
  if(!status)return null;
  return {resolved:/^Resolved$/i.test(status),status};
}

export function finishCoverage(c:Coverage,exhausted:boolean){
  c.missing=Math.max(0,c.tracked-c.verified);
  c.unread=Math.max(0,c.eligible-c.read-c.cached);
  c.complete=exhausted && c.read+c.cached>0 && c.files+c.cached>0 && !c.failed &&
    !c.missing && !c.unread && !c.pendingFiles && !c.unverifiedStations && c.tracked===c.visible;
  c.stage=c.complete?"finished":c.tracked>c.visible?"limited-list":
    !c.eligible?"no-matching-cases":!exhausted||c.unread?"incomplete-scan":"needs-review";
}

// One read-only recheck for a legacy empty success. A previous reservation is
// never deleted or overwritten, and a retry must not post any reminders.
export function needsRecheck(last:{state:string;coverage?:Partial<Coverage>}|null){
  return last?.state==="complete" && last.coverage?.complete===true &&
    last.coverage.read===0 && last.coverage.files===0 && last.coverage.cached===undefined;
}

type ReminderEvidence = { flags:string[]; unmatched:unknown[]; rows:{holds:string[];matches:unknown[]}[] };
export function canRemind(entry:{direct:boolean;resolved:boolean}, c:Pick<Coverage,"diagnostic">,
  invalid:boolean, evidence:ReminderEvidence) {
  return !entry.direct && !entry.resolved && !c.diagnostic && !invalid &&
    evidence.rows.length>0 && !evidence.unmatched.length &&
    evidence.flags.every(f=>f==="evidence-request") && evidence.rows.every(row=>
      !row.matches.length && row.holds.every(h=>
        h==="not-resolved"||h==="no-explicit-verdict"||h==="evidence-request"));
}

// Only authenticated production operators can request the once-per-IST-day
// check. The route always sets diagnostic for this slot, even outside cron hours.
export function scanSlot(ist:string,mode:string|null) {
  const day=ist.slice(0,10);
  if(mode==="verify")return {slot:day+"-verify",diagnostic:true};
  if(mode!==null)return null;
  const hour=[19,14,9].find(h=>h<=Number(ist.slice(11,13)));
  return hour ? {slot:day+"T"+String(hour).padStart(2,"0"),diagnostic:false} : null;
}
