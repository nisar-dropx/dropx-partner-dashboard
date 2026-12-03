import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { requireDsOperationsApi } from "@/lib/ops-pulse/ds-live-performance-guard";
import { validateIrtPayload } from "@/lib/ops-pulse/irt-snapshot-core";
import { IRT_DEFAULT_COMPANY_ID, loadIrtSnapshots, saveIrtSnapshots } from "@/lib/ops-pulse/irt-snapshots";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const MAX_BODY_BYTES = 2_000_000;

function secretMatches(provided: string | null) {
  const secret = process.env.IRT_WORKER_SECRET ?? "";
  if (!secret || !provided) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Dashboard read: signed-in users with Dark Store Operations access, limited to their stores. */
export async function GET() {
  try {
    const gate = await requireDsOperationsApi("ds_live_performance");
    if (gate.error) return gate.error;
    return NextResponse.json(await loadIrtSnapshots(gate.authorization));
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to load IRT snapshots.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

/** Worker write: shared secret only (the VM has no portal login). Cannot read anything back. */
export async function POST(request: Request) {
  if (!secretMatches(request.headers.get("x-irt-worker-secret"))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > MAX_BODY_BYTES) return NextResponse.json({ error: "Payload too large." }, { status: 413 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON." }, { status: 400 });
  }
  const parsed = validateIrtPayload(body);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });

  try {
    const companyId = process.env.IRT_COMPANY_ID?.trim() || IRT_DEFAULT_COMPANY_ID;
    return NextResponse.json({ ok: true, ...(await saveIrtSnapshots(companyId, parsed.value)) });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to save IRT snapshots.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
