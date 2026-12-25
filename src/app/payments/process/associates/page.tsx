import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { AppShell } from "@/components/app-shell";
import { requirePagePermission } from "@/lib/authorization";
import { requireCompanyId } from "@/lib/company-scope";
import { supabaseAdmin } from "@/lib/supabase-admin";
type WorkforceLifecycleRow = {id:string;location_id:string;dropx_id:string;full_name:string;station_code:string;queue:string;onboarding_status:string;updated_at:string;version:number};

export const dynamic = "force-dynamic";
const path = "/payments/process/associates";

async function desk() {
  const auth = await requirePagePermission("payment_process", "edit");
  const company = requireCompanyId(auth);
  if (auth.readOnly || auth.isPreview || !auth.effectiveRoleCodes?.some(code => ["FINANCE_ACE","FINANCE_FINMGR"].includes(code))) {
    redirect("/unauthorized?page=payment_process&action=edit");
  }
  if (!supabaseAdmin) throw new Error("Finance service unavailable.");
  const result = await supabaseAdmin.rpc("fin_restore_options", {co:company, actor:auth.userId});
  if (result.error) throw new Error("Cannot verify eligible IDs. Refresh to retry.");
  const rows = (result.data as WorkforceLifecycleRow[]).filter(r =>
    auth.hasAllLocationAccess || auth.locationScopeIds.includes(r.location_id));
  return {auth, company, rows, db:supabaseAdmin};
}

async function restore(form:FormData) {
  "use server";
  const {auth,company,rows,db} = await desk();
  const chosen = String(form.get("associate") || "").trim().split(" · ")[0].toUpperCase();
  const matches = rows.filter(r=>r.dropx_id.toUpperCase() === chosen);
  const reason = String(form.get("reason") || "").trim();
  if (matches.length !== 1 || reason.length < 5 || reason.length > 500) redirect(path+"?result=invalid");
  const row = matches[0];
  const action = row.queue === "inactive" && row.onboarding_status === "active" ? "reactivate" : "rejoin";
  const {error} = await db.rpc("workforce_lifecycle_transition",{
    p_company:company,p_workforce:row.id,p_action:action,p_actor:auth.userId,p_reason:reason,
    p_expected_updated_at:row.updated_at,p_expected_version:row.version,p_automatic:false
  });
  if (error) redirect(path+"?result=changed");
  revalidatePath(path);
  redirect(path+"?result="+action);
}

const messages:Record<string,string> = {
  reactivate:"ID reactivated. Confirm current mapping and pay dates before assignment.",
  rejoin:"Registration reopened under the same ID. Complete onboarding before assignment.",
  invalid:"Choose one eligible DropX ID and enter the reason.",
  changed:"Cannot restore this ID. Check its current status and payment clearance."
};

export default async function Page({searchParams}:{searchParams?:{result?:string}}) {
  const {rows} = await desk();
  return <AppShell active="Payment Process" pageCode="payment_process">
    <section className="panel"><div className="panel-head">
      <h2>Reactivate DA ID</h2><a href="/payments/process" className="button secondary compact">Payment Process</a>
    </div><div className="panel-body">
      <p>Confirm identity and station first. Incomplete or archived IDs resume registration. Prior pay periods stay closed. Payment selection still requires recent deliveries.</p>
      {searchParams?.result && <p role="status">{messages[searchParams.result]}</p>}
      {rows.length ? <form action={restore} style={{display:"grid",gap:12,maxWidth:580}}>
        <label>DropX ID or name<input name="associate" className="field" list="associates" autoComplete="off" placeholder="Enter ID or choose from the list" required/></label>
        <datalist id="associates">{rows.map(r=><option key={r.id} value={[r.dropx_id,r.full_name,r.station_code,r.queue].join(" · ")}/>)}</datalist>
        <label>Reason for return<textarea className="field" name="reason" minLength={5} maxLength={500} required/></label>
        <button className="button" type="submit">Restore existing ID</button>
      </form> : <p>No eligible inactive or archived IDs in your stations.</p>}
    </div></section>
  </AppShell>;
}
