"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { performPayoutReview } from "@/lib/payout-review-actions";
import { requirePagePermissionOrThrow } from "@/lib/authorization";
import { currentAdminAccessSurface } from "@/lib/access-surface";
import {isValidElement,type ReactNode} from "react";
import {supabaseAdmin} from "@/lib/supabase-admin";
import {requireCompanyId} from "@/lib/company-scope";

export type InlineDisputeResult = {ok:boolean;id:string;status?:string;version?:number;removed?:boolean;ticket?:ReactNode;error?:string;refreshFailed?:boolean};

export async function refreshPayoutReviewTicket(form: FormData):Promise<InlineDisputeResult> {
 const id=String(form.get("dispute_id")||"");
 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))return {ok:false,id,error:"Invalid dispute."};
 const pageCode=currentAdminAccessSurface()==="ops"?"ops_workforce_payout_disputes":"workforce_payout_disputes";
 const auth=await requirePagePermissionOrThrow(pageCode,"access");
 if(!supabaseAdmin)throw Error("Dispute details are unavailable.");
 let lookup=supabaseAdmin.from("workforce_payout_disputes").select("status,version").eq("company_id",requireCompanyId(auth)).eq("id",id);
 if(!auth.hasAllLocationAccess)lookup=lookup.in("station_id",auth.locationScopeIds.length?auth.locationScopeIds:["00000000-0000-0000-0000-000000000000"]);
 const current=await lookup.single();if(current.error||!current.data)throw Error("Dispute is unavailable.");
 if(["rejected","resolved","approved"].includes(current.data.status))return {ok:true,id,...current.data,removed:true};
 const {PayoutReviewDesk}=await import("@/components/payout-review-desk");
 const ticket=await PayoutReviewDesk({auth,pageCode,action:reviewPayout,ticketId:id,ticketOnly:true,
  params:{view:form.get("queue_view")==="mine"?"mine":"team",status:String(form.get("queue_status")||"active")}});
 // Use the version actually rendered, including a background processor update
 // between the metadata lookup and the ticket query.
 const rendered=isValidElement<{status:string;version:number}>(ticket)?ticket.props:null;
 if(!ticket){const latest=await lookup.single();if(latest.error)throw Error("Updated dispute status could not load.");return {ok:true,id,...(latest.data??current.data),removed:true};}
 return {ok:true,id,...current.data,status:rendered?.status??current.data.status,version:rendered?.version??current.data.version,ticket,removed:false};
}

export async function reviewPayoutInline(form:FormData):Promise<InlineDisputeResult> {
 const id=String(form.get("dispute_id")||"");
 let result;
 try {result=await performPayoutReview(form);}
 catch(error){return {ok:false,id,error:error instanceof Error?error.message:"Unable to save this dispute."};}
 // Do not revalidate/redirect the queue: Flight returns only this ticket.
 if(["rejected","resolved","approved"].includes(result.status))return {ok:true,id,...result,removed:true};
 try {return {...result,...await refreshPayoutReviewTicket(form)};}
 catch{return {ok:true,id,...result,refreshFailed:true};}
}

function isRedirectError(error: unknown) {
  return String((error as { digest?: unknown })?.digest ?? "").startsWith("NEXT_REDIRECT");
}

export async function reviewPayout(form: FormData) {
  const query = new URLSearchParams();
  try {
    const result = await performPayoutReview(form);
    const notices: Record<string, string> = {
      propose_correction: "Correction proposed. A different final approver must confirm it.",
      propose_rejection: "Rejection proposed. A different final approver must confirm it.",
      reject: "Dispute rejected and moved to history.",
      approve: "Dispute approved and moved to history.",
      approve_final: result.status === "rejected"
        ? "Rejection approved and shared with the associate."
        : "Correction approved. Source application and revised payout verification are queued; follow progress in the dispute.",
      send_back: "Proposal sent back for initial review.",
      claim_processing: "Processing task claimed. Correct the payout source and publish a revised payout.",
      block_processing: "Processing marked as blocked.",
      complete_processing: "Processor-applied correction recorded. The revised publication and net change were system-verified."
    };
    query.set("notice", notices[result.action] || "Dispute updated.");
    revalidatePath("/payments/disputes");
  } catch (error) {
    if (isRedirectError(error)) throw error;
    query.set("error", error instanceof Error ? error.message : "Unable to save payout review.");
  }
  redirect(`/payments/disputes?${query.toString()}`);
}
