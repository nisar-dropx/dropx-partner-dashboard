import { currentAdminAccessSurface } from "@/lib/access-surface";
import { getAuthorization, hasPermission, isCompanyOwner } from "@/lib/authorization";
import { requireCompanyId } from "@/lib/company-scope";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { loadWorkforcePayoutRows } from "@/lib/workforce-payout-loader";
import { workforcePayoutDependencyHash } from "@/lib/workforce-payout-dependency";
import { countInclusionSource } from "@/lib/payout-count-inclusion";
import { isValidWorkforcePayoutDate } from "@/lib/workforce-payout-import";

export const dynamic = "force-dynamic";
export const maxDuration = 300;
const fail = (error: string, status: number) => Response.json({ error }, { status, headers: { "Cache-Control": "private, no-store" } });
const uuid = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);

export async function POST(request: Request) {
  try {
    if (request.headers.get("origin") && request.headers.get("origin") !== new URL(request.url).origin) return fail("Invalid request origin.", 403);
    const auth = await getAuthorization();
    if (!auth) return fail("Sign in to edit payout counts.", 401);
    const page = currentAdminAccessSurface() === "ops" ? "ops_workforce_payouts" : "workforce_payouts";
    if (!hasPermission(auth, page, "edit")) return fail("Payout edit access is required.", 403);
    if (!supabaseAdmin) return fail("Database configuration is unavailable.", 503);
    const company = requireCompanyId(auth);
    const input = await request.json();
    if (!uuid(input.workerId) || !uuid(input.stationId) || !isValidWorkforcePayoutDate(input.date)
      || typeof input.code !== "string" || typeof input.sourceKey !== "string" || typeof input.remark !== "string"
      || !input.remark.trim() || input.remark.length > 1000 || typeof input.count !== "number" || !Number.isFinite(input.count)
      || input.count < 0 || Math.abs(input.count * 10000 - Math.round(input.count * 10000)) > 0.000001
      || typeof input.rate !== "number" || !Number.isFinite(input.rate)) return fail("Enter a valid count and remark.", 400);
    const allowed = auth.hasAllLocationAccess || isCompanyOwner(auth) ? null : auth.locationScopeIds;
    if (allowed && !allowed.includes(input.stationId)) return fail("Location access denied.", 403);
    const from = input.date.slice(0, 7) + "-01";
    const to = new Date(Date.UTC(Number(from.slice(0, 4)), Number(from.slice(5, 7)), 0)).toISOString().slice(0, 10);
    const version = await workforcePayoutDependencyHash(company, from, to);
    if (version.error) return fail(version.error, 503);
    const loaded = await loadWorkforcePayoutRows(company, auth, from, to, { workforceIds: [input.workerId] });
    if (loaded.error) return fail(loaded.error, 400);
    const candidates = loaded.rows.filter(row => row.reviewSubjectId === input.workerId && row.locationId === input.stationId)
      .flatMap(row => row.dailyBreakdown.filter(day => day.date === input.date).map(day => ({ row, day })));
    const matches = candidates.flatMap(({ row, day }) => {
      const line = day.lines.find(line => line.componentType === "production" && line.code === input.code && Number(line.rate) === input.rate)
        ?? row.productionBreakdown.find(line => line.componentType === "production" && line.code === input.code && Number(line.rate) === input.rate);
      if (!line || countInclusionSource(day, line) !== input.sourceKey) return [];
      const maximum = day.exclusion ? day.exclusion.production.find(p => p.code === input.code && Number(p.rate) === input.rate)?.count : line.reportedCount;
      if (maximum == null || (!day.exclusion && !(line.thresholdDeducted || line.inclusionBaseCount !== undefined))) return [];
      return [{ maximum, minimum: day.exclusion ? 0 : line.inclusionBaseCount ?? line.count }];
    });
    if (matches.length !== 1) return fail("The excluded source changed or is unavailable. Reload the details.", 409);
    const { maximum, minimum } = matches[0];
    if (input.count < minimum || input.count > maximum) return fail(`Enter a payable count between ${minimum} and ${maximum}.`, 400);
    const saved = await supabaseAdmin.rpc("workforce_save_count_inclusion", {
      p_company: company, p_worker: input.workerId, p_station: input.stationId, p_date: input.date,
      p_field: input.code, p_rate: input.rate, p_source: input.sourceKey, p_units: input.count,
      p_maximum: maximum, p_actor: auth.userId, p_remark: input.remark,
      p_expected_hash: version.hash, p_allowed_stations: allowed
    });
    if (saved.error) return fail(saved.error.message, 409);
    return Response.json({ saved: true }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Unable to include the count.", 400);
  }
}
