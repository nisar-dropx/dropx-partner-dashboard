import { getAuthorization, hasPermission } from "@/lib/authorization";
import { providerMappingPageCodeForCurrentHost } from "@/lib/provider-mapping-access";
import { directPaymentProfileIsVisible } from "@/lib/direct-payment-profile-visibility";
import { attendanceDays, validRange, type Enrolment } from "@/lib/direct-pay-attendance";
import { helperBiometricIdVariants } from "@/lib/helper-payout";
import { todayKolkata } from "@/lib/ops-pulse/cod";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { readAllRows } from "@/lib/supabase-pagination";

export const dynamic = "force-dynamic";
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const denied = () => reply({error: "Attendance is unavailable for this person."}, 403);
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

export async function GET(request: Request) {
  const auth = await getAuthorization();
  if (!auth?.companyId || providerMappingPageCodeForCurrentHost() !== "ops_provider_mapping"
    || !hasPermission(auth, "ops_provider_mapping", "access")) return denied();
  const company = auth.companyId;
  const params = new URL(request.url).searchParams;
  const [id, audience, from, to] = ["id","audience","from","to"].map(k => params.getAll(k).length === 1 ? params.get(k)! : "");
  if (!uuid.test(id) || (audience !== "workforce" && audience !== "helpers") || !validRange(from, to, todayKolkata()))
    return reply({error: "Select a person and up to 366 days ending today or earlier."}, 400);
  const allowed = auth.hasAllLocationAccess || auth.isMasterOwner || auth.roleCode === "OWNER"
    ? null : new Set(auth.locationScopeIds);
  try {
    const db = supabaseAdmin;
    if (!db) throw Error();
    const profile = audience === "helpers"
      ? await db.from("helpers").select("location_id,date_of_join,onboarding_status,is_active").eq("company_id",company).eq("id",id).maybeSingle()
      : await db.from("workforce").select("location_id,date_of_join,last_working_date,onboarding_status,lifecycle_status,is_active,deleted_at,designation_id,designation,source_profile_type,source_profile_id")
        .eq("company_id",company).eq("id",id).is("deleted_at",null).maybeSingle();
    if (profile.error) throw profile.error;
    const person: {
      location_id: string | null; date_of_join: string | null; is_active: boolean | null; onboarding_status: string | null;
      designation_id?: string | null; designation?: string | null; last_working_date?: string | null;
      source_profile_type?: string | null; source_profile_id?: string | null;
    } | null = profile.data;
    if (!person?.location_id || (allowed && !allowed.has(person.location_id)) || !directPaymentProfileIsVisible(person,audience)) return denied();
    const [station,roles] = await Promise.all([
      db.from("stations").select("id").eq("company_id",company).eq("id",person.location_id).eq("is_active",true)
        .or("hide_from_location_list.is.null,hide_from_location_list.eq.false").maybeSingle(),
      audience === "workforce" ? db.from("designations").select("id,code,name").eq("company_id",company)
        .eq("is_active",true).eq("provider_mapping_required",false) : null
    ]);
    if (station.error || roles?.error) throw Error();
    if (!station.data) return denied();
    let owners: Enrolment[] | undefined;
    let lastDay = null;
    let query = db.from("attendance_daily")
      .select("id,punch_date,status,in_time,out_time,work_minutes,location_id,punch_in_location_id,punch_out_location_id,workforce_id,employee_id,contractor_id,field_executive_id,worker_type,enrolment_id")
      .eq("company_id",company).gte("punch_date",from).lte("punch_date",to);
    if (audience === "workforce") {
      if (!("designation_id" in person)) return denied();
      const designation = String(person.designation ?? "").trim().toLowerCase();
      if (!roles?.data?.some(d => d.id === person.designation_id ||
        (designation && [d.code,d.name].some(s => s?.trim().toLowerCase() === designation)))) return denied();
      lastDay = person.last_working_date ?? null;
      const source = person.source_profile_type ?? "";
      const legacy = ["field_executive","employee","contractor"].includes(source) && uuid.test(person.source_profile_id ?? "");
      query = legacy ? query.or(`workforce_id.eq.${id},and(workforce_id.is.null,${source}_id.eq.${person.source_profile_id})`)
        : query.eq("workforce_id",id);
    } else {
      // Helpers have no helper_id on the daily record. Check ownership on each workday.
      const enrolments = () => db.from("biometric_enrolments")
        .select("id,enrolment_id,account_id,profile_type,effective_from,effective_to").eq("company_id",company)
        .lte("effective_from",to).or(`effective_to.is.null,effective_to.gte.${from}`).order("id");
      const mine = await readAllRows(enrolments().eq("profile_type","worker").eq("account_id",id));
      if (mine.error) throw mine.error;
      const variants = helperBiometricIdVariants((mine.data ?? []).map(e => e.enrolment_id));
      if (!variants.length) return reply({days:attendanceDays({from,to,joined:person.date_of_join,lastDay,personId:id,allowed,rows:[],helperOwners:[]}),unlinked:true});
      const all = await readAllRows(enrolments().in("enrolment_id", variants));
      if (all.error) throw all.error;
      owners = all.data ?? [];
      query = query.in("enrolment_id",variants);
    }
    const result = await readAllRows(query.order("punch_date").order("id"));
    if (result.error) throw result.error;
    return reply({days:attendanceDays({from,to,joined:person.date_of_join,lastDay,personId:id,allowed,rows:result.data ?? [],helperOwners:owners})});
  } catch {
    return reply({error:"Could not load attendance. Please retry."},503);
  }
}
