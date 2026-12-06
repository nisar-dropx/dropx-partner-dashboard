import { currentAdminAccessSurface } from "@/lib/access-surface";
import { getAuthorization, hasPermission, isCompanyOwner } from "@/lib/authorization";
import { requireCompanyId } from "@/lib/company-scope";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { isValidWorkforcePayoutDate } from "@/lib/workforce-payout-import";
import { refreshWorkforcePayoutPublicationJobs } from "@/lib/workforce-payout-publication-refresh";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const pageCode = () => currentAdminAccessSurface() === "ops" ? "ops_workforce_payouts" : "workforce_payouts";

export async function GET(request: Request) {
  try {
    const authorization = await getAuthorization();
    if (!authorization) return reply({ error: "Sign in to view upload history." }, 401);
    if (!hasPermission(authorization, pageCode(), "view")) return reply({ error: "Payout view access is required." }, 403);
    if (!supabaseAdmin) return reply({ error: "The payout service is unavailable. Please retry." }, 503);
    const query = new URL(request.url).searchParams;
    const from = query.get("from") ?? "", to = query.get("to") ?? "", batch = query.get("batch");
    const offset = Number(query.get("offset") ?? 0);
    const search = (query.get("search") ?? "").trim(), state = query.get("state") ?? "all";
    if (!isValidWorkforcePayoutDate(from) || !isValidWorkforcePayoutDate(to) || to < from || Date.parse(to) - Date.parse(from) > 366 * 86400000
      || !Number.isSafeInteger(offset) || offset < 0 || offset > 100000 || (batch && !uuid.test(batch))
      || search.length > 100 || !["all", "recorded", "revoked"].includes(state)) {
      return reply({ error: "Choose a valid period and upload." }, 400);
    }
    const { data, error } = await supabaseAdmin.rpc("workforce_payout_upload_history", {
      p_company: requireCompanyId(authorization), p_from: from, p_to: to, p_offset: offset, p_batch: batch, p_search: search, p_state: state,
      p_allowed_locations: authorization.hasAllLocationAccess || isCompanyOwner(authorization) ? null : authorization.locationScopeIds
    });
    if (error) throw error;
    const limit = batch ? 200 : 50;
    return reply({ rows: (data?.rows ?? []).slice(0, limit), hasMore: (data?.rows ?? []).length > limit, states: data?.states ?? [],
      canEdit: hasPermission(authorization, pageCode(), "edit") && !authorization.readOnly && !authorization.isPreview });
  } catch (error) {
    console.error("Payout upload history failed", error);
    return reply({ error: "Upload history could not be loaded. Retry; your existing uploads are unchanged." }, 503);
  }
}

export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) return reply({ error: "Open this action from OpsPulse." }, 403);
  try {
    const authorization = await getAuthorization();
    if (!authorization) return reply({ error: "Sign in to revoke an upload." }, 401);
    if (!hasPermission(authorization, pageCode(), "edit") || authorization.readOnly || authorization.isPreview) {
      return reply({ error: "Payout edit access is required. Preview accounts cannot revoke uploads." }, 403);
    }
    if (!supabaseAdmin) return reply({ error: "The payout service is unavailable. Please retry." }, 503);
    const body = await request.json().catch(() => null);
    if (!body || !uuid.test(body.batchId ?? "") || typeof body.reason !== "string" || body.reason.trim().length < 3 || body.reason.trim().length > 1000) {
      return reply({ error: "Choose an upload and enter a reason (3–1000 characters)." }, 400);
    }
    const companyId = requireCompanyId(authorization);
    const { data, error } = await supabaseAdmin.rpc("workforce_revoke_payout_import", {
      p_company: companyId, p_batch: body.batchId, p_actor: authorization.userId, p_reason: body.reason.trim(),
      p_allowed_locations: authorization.hasAllLocationAccess || isCompanyOwner(authorization) ? null : authorization.locationScopeIds
    });
    if (error) {
      const message = error.code === "P0001" ? error.message
        : error.code === "23505" || error.code === "23P01" ? "A later input now covers these dates. Correct that input first; nothing was revoked."
        : error.code === "57014" || error.code === "40P01" || error.code === "55P03" ? "These payouts are being updated by another action. Wait briefly and retry."
        : "This upload could not be revoked. Nothing was changed. Retry or contact support with the upload ID.";
      return reply({ error: message }, 409);
    }
    // Once committed, a refresh failure is a warning, never a misleading revoke failure.
    let warning: string | undefined;
    try {
      const refresh = await refreshWorkforcePayoutPublicationJobs({ authorization, companyId, deadlineAtMs: Date.now() + 20_000, limit: 50 });
      if (refresh.warnings.length || refresh.remainingUnfinished) warning = "Revoked. Published payout refresh is queued; check the worksheet refresh status before payment release.";
    } catch {
      warning = "Revoked. Published payout refresh will retry automatically; check the worksheet before payment release.";
    }
    return reply({ ...data, warning, message: data?.alreadyRevoked ? "This upload was already revoked." : "Upload revoked. Live payouts now use the remaining inputs." });
  } catch (error) {
    console.error("Payout upload revoke failed", error);
    return reply({ error: "Unable to confirm the revoke. Reload this upload’s history before retrying." }, 503);
  }
}
