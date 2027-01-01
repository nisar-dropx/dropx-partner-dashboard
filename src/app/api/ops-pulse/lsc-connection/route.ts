import {NextRequest, NextResponse} from "next/server";
import {waitUntil} from "@vercel/functions";
import {getAuthorization} from "@/lib/authorization";
import {supabaseAdmin} from "@/lib/supabase-admin";
import {lscCompany, mayConnectLsc} from "@/lib/ops-pulse/lsc-access";
import {callWorkforceAmazonWorker} from "@/lib/workforce-amazon-worker";

export const dynamic="force-dynamic";
export const maxDuration=300;
const origin="https://ops.dropxlogistics.com";
const key="__Host-LscLogin";
const options={secure:true,httpOnly:true,sameSite:"strict" as const,path:"/"};
function result(body:object,status=200){
  return NextResponse.json(body,{status,headers:{"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer"}});
}
function production(req: NextRequest){
  return req.nextUrl.origin===origin && process.env.VERCEL_ENV==="production";
}
export async function GET(req:NextRequest){
  if(!production(req) || !mayConnectLsc(await getAuthorization()))return result({},403);
  const db=supabaseAdmin;
  if(!db)return result({},503);
  const {data:session,error}=await db.from("workforce_sessions").select("status,created_at").eq("account_key","lsc")
    .order("created_at",{ascending:false}).limit(1).maybeSingle();
  if(error)return result({},503);
  const pending=req.cookies.has(key);
  if(session?.status!=="active")return result({state:"disconnected",pending});
  const run=await db.from("nl_lsc_runs").select("state,coverage,started_at,finished_at")
    .eq("company_id",lscCompany).gte("started_at",session.created_at)
    .order("started_at",{ascending:false}).limit(1).maybeSingle();
  if(run.error)return result({},503);
  const r=run.data;
  const stale=Date.now()-Date.parse(r?.started_at||session.created_at)>6*60000;
  return result({state:!r || r.state==="reading" ? (stale ? "delayed":"reading") : r.state,
    pending,finished:r?.finished_at,tracked:r?.coverage?.tracked,verified:r?.coverage?.verified,
    diagnostic:r?.coverage?.diagnostic===true});
}

type Reply={state:string;handle?:string;url?:string;phase?:string};
export async function POST(req:NextRequest){
  if(!production(req) || req.headers.get("origin")!==origin ||
      req.headers.get("content-type")!=="application/json")return result({},403);
  const auth=await getAuthorization();
  if(!mayConnectLsc(auth))return result({},403);
  const action=(await req.json().catch(()=>null))?.action;
  if(!["start","finish","cancel"].includes(action))return result({},400);
  const handle=req.cookies.get(key)?.value;
  if(action!=="start"&&!handle)return result({state:"expired"});
  if(action==="start"&&handle)return result({state:"pending"});
  try{
    const data=await callWorkforceAmazonWorker<Reply>("/api/admin/amazon/lsc-connect",{
      method:"POST",redirect:"error",body:JSON.stringify({company:lscCompany,owner:auth.userId,action,handle}),
      signal:AbortSignal.timeout(90000)
    });
    if(action==="start"&&data.state==="started"&&data.url&&data.handle){
      const url=new URL(data.url);
      if(url.origin!=="https://live.browser.run" || url.searchParams.get("mode")!=="tab")throw Error();
      const res=result({state:"started",url:url.href});
      res.cookies.set(key,data.handle,{...options,maxAge:540});
      return res;
    }
    if(action==="finish" && data.state==="connected" && process.env.CRON_SECRET){
      // A diagnostic has its own claim and can never send reminders or apply decisions.
      waitUntil(fetch(origin+"/api/cron/lsc-redisputes?mode=verify",{
        redirect:"error",cache:"no-store",headers:{authorization:"Bearer "+process.env.CRON_SECRET}
      }).then(()=>{}).catch(()=>{}));
    }
    const res=result({state:data.state,phase:data.phase});
    if(action==="cancel"||["connected","expired"].includes(data.state))res.cookies.set(key,"",{...options,maxAge:0});
    return res;
  }catch{return result({state:"unavailable"},503);}
}
