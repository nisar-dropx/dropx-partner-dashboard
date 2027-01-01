import {isEddCronHost} from "@/lib/ops-pulse/edd-cron-scope";
import {supabaseAdmin} from "@/lib/supabase-admin";
import {initialCoverage,needsRecheck,scanSlot,trackedCases} from "@/lib/ops-pulse/lsc-coverage";
import {scanLsc} from "@/lib/ops-pulse/lsc-reader";

export const dynamic="force-dynamic";
export const runtime="nodejs";
export const maxDuration=300;

const company_id="43866344-b550-4e8a-9a2d-9d23f3d8a997";
export async function GET(req:Request){
  if(!process.env.CRON_SECRET || req.headers.get("authorization")!=="Bearer "+process.env.CRON_SECRET)
    return new Response(null,{status:401});
  if(!isEddCronHost(new URL(req.url).hostname))return Response.json({state:"other-product"});
  const db=supabaseAdmin;
  if(!db || (process.env.VERCEL_ENV && process.env.VERCEL_ENV!=="production"))return new Response(null,{status:503});
  const ist=new Date(Date.now()+330*60000).toISOString();
  const plan=scanSlot(ist,new URL(req.url).searchParams.get("mode"));
  if(!plan)return Response.json({state:"idle"});
  // Never use a station or shared Workforce identity to follow up with Payments.
  const dedicated=await db.from("workforce_sessions").select("status,created_at").eq("account_key","lsc")
    .order("created_at",{ascending:false}).limit(1).maybeSingle();
  if(dedicated.error)return new Response(null,{status:503});
  const login=dedicated.data;
  // Each new sign-in gets one independent, read-only verification. Scheduled
  // slots keep their original claim keys even if someone reconnects mid-scan.
  let slot=plan.slot+(plan.diagnostic&&login?"-"+Date.parse(login.created_at):"");
  // One claim per IST window, including concurrent invocations and deployment retries.
  const coverage=initialCoverage();
  coverage.diagnostic=plan.diagnostic;
  const latest=await db.from("nl_lsc_runs").select("state,coverage").eq("company_id",company_id).eq("slot",slot).maybeSingle();
  if(latest.error)return new Response(null,{status:503});
  if(latest.data){
    if(plan.diagnostic||!needsRecheck(latest.data))return Response.json({state:"claimed"});
    slot+="-recheck";
    coverage.diagnostic=true;
  }
  const claim=await db.from("nl_lsc_runs").insert({company_id,slot,state:"reading"});
  if(claim.error)return claim.error.code==="23505"?Response.json({state:"claimed"}):new Response(null,{status:503});
  let state="failed",session_created_at:string|null=null;
  try{
    coverage.stage="case-config";
    const watch=await db.from("nl_lsc_pending_shipments").select("ticket,station,portal_station,case_path,month,tid")
      .eq("company_id",company_id).eq("active",true).order("ticket").limit(1000);
    if(watch.error)throw Error("tracker-read");
    const targets=trackedCases(watch.data);
    coverage.expectedShipments=watch.data.length;
    coverage.tracked=targets.size;
    coverage.missing=targets.size;
    coverage.stage="session-store";
    if(!login || login.status!=="active")throw Error("session-required");
    const session=await db.from("workforce_sessions").select("cookie,created_at").eq("status","active")
      .eq("account_key","lsc").eq("created_at",login.created_at).maybeSingle();
    if(session.error)throw Error("session-store");
    session_created_at=session.data?.created_at??null;
    if(!session_created_at||!session.data?.cookie)throw Error("session-required");
    const paused=await db.from("nl_lsc_runs").select("slot").eq("company_id",company_id)
      .eq("session_created_at",session_created_at).eq("state","session-required").limit(1);
    if(paused.error||paused.data?.length)throw Error("session-required");
    const prior=await db.from("nl_lsc_observations").select("slot,ticket,findings,observed_at")
      .eq("company_id",company_id).gte("observed_at",new Date(Date.now()-86400000).toISOString())
      .order("observed_at",{ascending:false}).limit(200);
    if(prior.error) throw Error("history");
    // A verification run cannot satisfy the next operational scan's history requirement.
    const normal=(prior.data||[]).filter(row=>/^\d{4}-\d{2}-\d{2}T(?:09|14|19)$/.test(row.slot));
    const previous=new Map<string,string>();
    const lastRead=new Map<string,number>();
    for(const row of normal)if(!lastRead.has(row.ticket))lastRead.set(row.ticket,Date.parse(row.observed_at));
    for(const row of normal)if(!previous.has(row.ticket)&&row.findings.files&&!row.findings.failed)
      previous.set(row.ticket,row.findings.stamp);
    // Keep the send reservation across timeouts and crashes. Never replay an uncertain send.
    const history=await db.from("nl_lsc_runs").select("started_at,coverage").eq("company_id",company_id)
      .gte("started_at",new Date(Date.now()-4*86400000).toISOString());
    if(history.error)throw Error("reminder-log");
    const attempts=new Map<string,number>();
    for(const run of history.data)for(const [id,time] of Object.entries(run.coverage?.attempts||{}))
      attempts.set(id,Math.max(attempts.get(id)||0,Number(time)));
    const reservations:Record<string,number>={};
    await scanLsc(session.data.cookie,coverage,previous,attempts,targets,lastRead,async ticket=>{
      if(coverage.diagnostic)throw Error("read-only");
      reservations[ticket]=Date.now();
      Object.assign(coverage,{attempts:reservations});
      const saved=await db.from("nl_lsc_runs").update({coverage}).eq("company_id",company_id)
        .eq("slot",slot).eq("state","reading").select("slot").single();
      if(saved.error||!saved.data)throw Error("reservation");
    },async(entry,findings)=>{
      const {error}=await db.from("nl_lsc_observations").insert({company_id,slot,ticket:entry.ticket,station:entry.station,findings});
      if(error)throw Error("save");
    });
    state=coverage.complete?"complete":"partial";
  }catch(e){
    if(e instanceof Error && e.message==="session-required")state="session-required";
  }
  const {error}=await db.from("nl_lsc_runs").update({state,session_created_at,coverage,finished_at:new Date().toISOString()})
    .eq("company_id",company_id).eq("slot",slot);
  return Response.json({state,coverage},{status:error||state==="failed"?503:200});
}
