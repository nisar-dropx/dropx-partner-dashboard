import { getAuthorization, hasPermission } from "@/lib/authorization";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { revalidatePath } from "next/cache";

export const runtime = "nodejs";
export const maxDuration = 60;
export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) return Response.json({ error: "Invalid request origin." }, { status: 403 });
  const auth = await getAuthorization();
  if (!auth) return Response.json({ error: "Sign in to schedule advance recovery." }, { status: 401 });
  if (!auth.companyId || auth.readOnly || auth.isPreview || !hasPermission(auth, "payment_process", "edit"))
    return Response.json({ error: "Edit access to Payment Process is required." }, { status: 403 });
  try {
    if (!supabaseAdmin) throw new Error("Database configuration is unavailable.");
    const body = await request.json();
    const month = String(body.month ?? "");
    const rows = body.rows;
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!/^(20\d{2}|2100)-(0[1-9]|1[0-2])$/.test(month)) throw new Error("Choose a valid deduction month.");
    if (!Array.isArray(rows) || rows.length < 1 || rows.length > 100
      || rows.some(row => !row || !uuid.test(String(row.id ?? "")) || !/^\d{4}-(0[1-9]|1[0-2])-01$/.test(String(row.expected_month ?? "")))
      || new Set(rows.map(row => row.id)).size !== rows.length) throw new Error("Select between 1 and 100 valid advances, then retry.");
    const { data, error } = await supabaseAdmin.rpc("schedule_paid_advance_recovery_month", {
      p_company: auth.companyId, p_actor: auth.userId, p_month: `${month}-01`,
      p_rows: rows.map(row => ({ id: row.id, expected_month: row.expected_month })),
      p_locations: auth.hasAllLocationAccess ? null : auth.locationScopeIds
    });
    if (error) throw new Error(error.message);
    revalidatePath("/payments/advance-register");
    revalidatePath("/payments/workforce-payouts");
    return Response.json({ ...data, message: "Deduction month updated. Recalculate open payroll to apply the remaining balance; completed deductions are unchanged." });
  } catch (cause) {
    return Response.json({ error: cause instanceof Error ? cause.message : "Unable to schedule advance recovery." }, { status: 400 });
  }
}
