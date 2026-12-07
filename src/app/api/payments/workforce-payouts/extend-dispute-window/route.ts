import { currentAdminAccessSurface } from "@/lib/access-surface";
import { getAuthorization, hasPermission, isCompanyOwner } from "@/lib/authorization";
import { requireCompanyId } from "@/lib/company-scope";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { payoutDisputeHours } from "@/lib/payout-dispute-window";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const fail = (error: string, status: number) => Response.json({ error }, { status, headers });

export async function POST(request: Request) {
  try {
    if (request.headers.get("origin") !== new URL(request.url).origin) return fail("Invalid request origin.", 403);
    const auth = await getAuthorization();
    if (!auth) return fail("Sign in to extend the dispute window.", 401);
    const surface = currentAdminAccessSurface();
    const page = surface === "ops" ? "ops_workforce_payouts" : "workforce_payouts";
    if (auth.readOnly || !hasPermission(auth, page, "edit") || (surface !== "ops" && !hasPermission(auth, "payment_process", "edit"))) {
      return fail("Payout publishing permission is required.", 403);
    }
    if (!supabaseAdmin) return fail("Database unavailable.", 503);
    const input = await request.json();
    if (input.confirmed !== true || !uuid.test(input.operationId ?? "") || !Array.isArray(input.publicationIds)
      || !input.publicationIds.length || input.publicationIds.length > 200
      || input.publicationIds.some((id: unknown) => typeof id !== "string" || !uuid.test(id))
      || new Set(input.publicationIds).size !== input.publicationIds.length
      || typeof input.reason !== "string" || !input.reason.trim() || input.reason.trim().length > 1000) {
      return fail("Confirm 1–200 published payout rows and enter a reason.", 400);
    }
    const hours = payoutDisputeHours(input.hours);
    const saved = await supabaseAdmin.rpc("workforce_extend_payout_dispute_window", {
      p_company: requireCompanyId(auth), p_actor: auth.userId, p_operation: input.operationId,
      p_publications: input.publicationIds, p_hours: hours, p_reason: input.reason.trim(),
      p_locations: auth.hasAllLocationAccess || isCompanyOwner(auth) ? null : auth.locationScopeIds
    });
    if (saved.error) return fail(saved.error.message, 409);
    return Response.json(saved.data, { headers });
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Unable to extend the dispute window.", 400);
  }
}
