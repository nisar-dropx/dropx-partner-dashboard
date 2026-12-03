import "server-only";
import type { AuthorizationContext } from "@/lib/authorization";
import { darkStoreScope } from "@/lib/ops-pulse/dark-store";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { mergeIrtSnapshot, type IrtIncoming, type IrtSnapshotData } from "@/lib/ops-pulse/irt-snapshot-core";

export type IrtStoreRow = {
  stationCode: string;
  stationName: string;
  city: string | null;
  scrapedAt: string | null;
  data: IrtSnapshotData | null;
};

export type IrtSnapshotPayload = { generatedAt: string; stores: IrtStoreRow[] };

/** DropX production company, same default the VM workers use. */
export const IRT_DEFAULT_COMPANY_ID = "43866344-b550-4e8a-9a2d-9d23f3d8a997";

/** Permission-scoped: only stores the viewer may see (same scope as the rest of Dark Store Operations). */
export async function loadIrtSnapshots(authorization: AuthorizationContext): Promise<IrtSnapshotPayload> {
  const scope = await darkStoreScope(authorization);
  const codes = scope.locations.map((l) => l.station_code);
  const rows = new Map<string, { scraped_at: string; data: IrtSnapshotData }>();
  if (codes.length) {
    const res = await scope.db
      .from("irt_store_snapshots")
      .select("store_code,scraped_at,data")
      .eq("company_id", scope.companyId)
      .in("store_code", codes);
    if (res.error) throw new Error(`IRT snapshots could not be loaded. ${res.error.message}`);
    for (const r of res.data ?? []) rows.set(String(r.store_code), { scraped_at: r.scraped_at, data: r.data as IrtSnapshotData });
  }
  return {
    generatedAt: new Date().toISOString(),
    stores: scope.locations
      .map((l) => {
        const row = rows.get(l.station_code);
        return {
          stationCode: l.station_code,
          stationName: l.station_name ?? l.station_code,
          city: l.city ?? null,
          scrapedAt: row?.scraped_at ?? null,
          data: row?.data ?? null
        };
      })
      .sort((a, b) => a.stationCode.localeCompare(b.stationCode))
  };
}

/** Worker write path (shared-secret route). Merges each incoming snapshot into the stored one. */
export async function saveIrtSnapshots(companyId: string, input: IrtIncoming): Promise<{ saved: string[] }> {
  if (!supabaseAdmin) throw new Error("Data is temporarily unavailable.");
  const codes = input.stores.map((s) => s.storeCode);
  const existing = await supabaseAdmin
    .from("irt_store_snapshots")
    .select("store_code,data")
    .eq("company_id", companyId)
    .in("store_code", codes);
  if (existing.error) throw new Error(existing.error.message);
  const old = new Map((existing.data ?? []).map((r) => [String(r.store_code), r.data as IrtSnapshotData]));

  const now = new Date().toISOString();
  const rows = input.stores.map((s) => ({
    company_id: companyId,
    store_code: s.storeCode,
    scraped_at: input.scrapedAt,
    data: mergeIrtSnapshot(old.get(s.storeCode) ?? null, s.data, input.scrapedAt),
    updated_at: now
  }));
  const res = await supabaseAdmin.from("irt_store_snapshots").upsert(rows, { onConflict: "company_id,store_code" });
  if (res.error) throw new Error(res.error.message);
  return { saved: codes };
}
