import { NextResponse } from "next/server";
import { requireDsOperationsApi } from "@/lib/ops-pulse/ds-live-performance-guard";
import { deleteStoreDeviceTag, saveStoreDeviceTag } from "@/lib/ops-pulse/ds-network-health";
import type { DeviceCategory } from "@/lib/ops-pulse/ds-network-integrity";

export const dynamic = "force-dynamic";

const ALLOWED_CATEGORIES = new Set<DeviceCategory>([
  "infrastructure",
  "work_scanner",
  "personal_device",
  "unknown"
]);

/** Tag / allowlist a device (by MAC or hostname prefix) to a specific dark store (or company-wide). */
export async function POST(request: Request) {
  const gate = await requireDsOperationsApi("ds_live_performance");
  if (gate.error) return gate.error;

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON." }, { status: 400 });
  }

  const catRaw = String(body.category ?? "infrastructure") as DeviceCategory;
  if (!ALLOWED_CATEGORIES.has(catRaw)) {
    return NextResponse.json({ error: "Invalid device category." }, { status: 400 });
  }

  try {
    const tag = await saveStoreDeviceTag(gate.authorization, {
      stationCode: body.stationCode ? String(body.stationCode) : null,
      mac: body.mac ? String(body.mac) : null,
      hostnamePrefix: body.hostnamePrefix ? String(body.hostnamePrefix) : null,
      category: catRaw,
      label: String(body.label ?? "")
    });
    return NextResponse.json({ ok: true, tag });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to save device tag.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

/** Remove a store device tag. */
export async function DELETE(request: Request) {
  const gate = await requireDsOperationsApi("ds_live_performance");
  if (gate.error) return gate.error;

  const url = new URL(request.url);
  const id = url.searchParams.get("id")?.trim();
  if (!id) return NextResponse.json({ error: "Missing id." }, { status: 400 });

  try {
    await deleteStoreDeviceTag(gate.authorization, id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to remove device tag.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
