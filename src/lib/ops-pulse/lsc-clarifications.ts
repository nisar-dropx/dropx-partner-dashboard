import { supabaseAdmin } from "@/lib/supabase-admin";

type Decision = {workflow_status:string; case_key:string; month:string; version:number; final_note?:string|null; outcome_on?:string|null};

// Read-only projection. A reopened or corrected decision must never inherit a prior explanation.
export async function explainRejections(company:string, windows:Decision[]) {
  const lost = windows.filter(w => w.workflow_status === "lost" && w.final_note);
  if (!lost.length || !supabaseAdmin) return;
  const {data,error} = await supabaseAdmin.from("nl_lsc_clarifications")
    .select("month,case_key,decision_version,original_note,outcome_on,explanation")
    .eq("company_id",company).in("month",Array.from(new Set(lost.map(w=>w.month))));
  if (error || !data?.length) return; // Existing case notes remain available.
  const byKey = new Map(data.map(r=>[r.month+"|"+r.case_key+"|"+r.decision_version,r]));
  for (const w of lost) {
    const row = byKey.get(w.month+"|"+w.case_key+"|"+w.version);
    if (row && row.original_note===w.final_note && row.outcome_on===w.outcome_on)
      w.final_note = row.explanation+" · "+w.final_note;
  }
}
