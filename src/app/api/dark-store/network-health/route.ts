import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { requireDsOperationsApi } from "@/lib/ops-pulse/ds-live-performance-guard";
import {
  ingestNetworkHealthSnapshot,
  loadNetworkHealthSnapshots,
  loadStoreNetworkHistory,
  NETWORK_DEFAULT_COMPANY_ID
} from "@/lib/ops-pulse/ds-network-health";
import { validateNetworkHealthPayload } from "@/lib/ops-pulse/ds-network-integrity";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const MAX_BODY_BYTES = 1_500_000;

function secretMatches(provided: string | null) {
  const secret = (process.env.NETWORK_MONITOR_SECRET ?? "").trim();
  const token = (provided ?? "").trim();
  if (!secret || !token) return false;
  const a = Buffer.from(token);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Dashboard read: signed-in users with Dark Store Operations access, scoped to authorized stores.
 * - GET /api/dark-store/network-health              -> full store list + agents + alerts + tags
 * - GET /api/dark-store/network-health?station=TCD4 -> recent history rows for TCD4
 */
export async function GET(request: Request) {
  try {
    const gate = await requireDsOperationsApi("ds_live_performance");
    if (gate.error) return gate.error;
    const url = new URL(request.url);
    const station = url.searchParams.get("station")?.trim();
    if (station) {
      const limit = Number(url.searchParams.get("limit") ?? 24) || 24;
      const history = await loadStoreNetworkHistory(gate.authorization, station, limit);
      return NextResponse.json({ stationCode: station.toUpperCase(), history });
    }
    return NextResponse.json(await loadNetworkHealthSnapshots(gate.authorization));
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to load dark store network health.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

/** Store agent write: shared secret only (store PCs hold no Supabase or Report Bot credentials). */
export async function POST(request: Request) {
  if (!secretMatches(request.headers.get("x-network-monitor-secret"))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > MAX_BODY_BYTES) {
    return NextResponse.json({ error: "Payload too large." }, { status: 413 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON." }, { status: 400 });
  }

  const parsed = validateNetworkHealthPayload(body);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }

  try {
    const companyId = process.env.NETWORK_MONITOR_COMPANY_ID?.trim() || NETWORK_DEFAULT_COMPANY_ID;
    const result = await ingestNetworkHealthSnapshot(companyId, parsed.value);
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to process network health snapshot.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
