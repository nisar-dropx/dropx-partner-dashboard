/**
 * Pushes the latest store snapshots to the portal (POST /api/irt/snapshot, shared-secret header).
 * Failures are reported but never stop alerting.
 */

/** Compact copy of a store snapshot for the dashboard (no per-shipment rows beyond what the cards need). */
export function toPortalPayload(snap, scrapedAt) {
  const { shipments, ...rest } = snap;
  const stow = (shipments ?? []).reduce(
    (acc, s) => {
      const k = s.receivedDate;
      const a = (acc[k] ??= { shipments: 0, received: 0, stow: 0, pending: 0 });
      a.shipments += 1;
      a.received += s.received;
      a.stow += s.stow;
      a.pending += s.pending;
      return acc;
    },
    {},
  );
  return { storeCode: snap.store, scrapedAt, data: { ...rest, stowByDate: stow, shipmentRows: undefined } };
}

export async function postSnapshots({ baseUrl, secret, stores, scrapedAt, fetchImpl = fetch, timeoutMs = 20_000 }) {
  if (!baseUrl || !secret) return { ok: false, skipped: true, reason: "PORTAL_URL / IRT_WORKER_SECRET not set" };
  const payload = { scrapedAt, stores: stores.map((s) => toPortalPayload(s, scrapedAt)) };
  try {
    const res = await fetchImpl(`${baseUrl.replace(/\/$/, "")}/api/irt/snapshot`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-irt-worker-secret": secret },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { ok: false, reason: `portal ${res.status}: ${(await res.text()).slice(0, 200)}` };
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: String(err?.message ?? err) };
  }
}
