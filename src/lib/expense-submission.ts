import type { supabaseAdmin } from "./supabase-admin";

type Bill = {
  companyId: string;
  userId: string;
  locationId: string;
  paymentHeadId: string;
  amount: number;
  remarks: string;
  questionId: string;
  file: File;
};

/** A lost redirect may lead to a new form. Never merge bills based only on amount or filename. */
export async function findRepeatedExpense(db: NonNullable<typeof supabaseAdmin>, bill: Bill) {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const candidates = await db.from("payment_requests")
    .select("id,request_no,remarks")
    .eq("company_id", bill.companyId).eq("requested_by", bill.userId)
    .eq("location_id", bill.locationId).eq("payment_head_id", bill.paymentHeadId)
    .eq("category", "expense").eq("status", "pending").eq("amount_requested", bill.amount)
    .gte("created_at", since).order("created_at", { ascending: false }).limit(10);
  if (candidates.error) throw new Error("Could not check for a previous expense. Check Recent expense requests before retrying.");
  const normalize = (s: string | null) => (s ?? "").replace(/\r\n?/g, "\n").trim();
  const possible = candidates.data.filter(r => normalize(r.remarks) === normalize(bill.remarks));
  if (!possible.length) return null;

  const answers = await db.from("payment_request_answers")
    .select("payment_request_id,file_path,file_size,attachments")
    .eq("company_id", bill.companyId).eq("question_id", bill.questionId)
    .in("payment_request_id", possible.map(r => r.id));
  if (answers.error) throw new Error("Could not check earlier receipts. Check Recent expense requests before retrying.");
  for (const answer of answers.data) {
    const match = possible.find(r => r.id === answer.payment_request_id);
    if (!match || Number(answer.file_size) !== bill.file.size || answer.attachments?.length > 1 ||
        !answer.file_path?.startsWith(`${bill.companyId}/${match.id}/${bill.questionId}/`)) continue;
    const previous = await db.storage.from("payment-request-documents").download(answer.file_path);
    if (previous.error) throw new Error(`Check the bill on ${match.request_no} before retrying. The previous receipt could not be verified.`);
    if (Buffer.from(await previous.data.arrayBuffer()).equals(Buffer.from(await bill.file.arrayBuffer()))) {
      return match.request_no as string;
    }
  }
  return null;
}
