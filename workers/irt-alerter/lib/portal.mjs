/**
 * Pushes the latest store snapshots to the portal (POST /api/irt/snapshot, shared-secret header).
 * Failures are reported but never stop alerting.
 */

const MAX_SHIPMENT_ROWS = 200;

/** One shipment line for the portal store view. Drops the epoch timestamp the alerts already used. */
function shipmentLine(s) {
  return {
    refId: s.refId,
    fc: s.fc,
    receivedOn: s.receivedOn ?? null,
    receivedDate: s.receivedDate ?? null,
    received: s.received ?? 0,
    stow: s.stow ?? 0,
    pending: s.pending ?? 0,
    dmg: s.dmg ?? 0,
    short: s.short ?? 0,
    status: s.status ?? null,
    needsReason: Boolean(s.needsReason),
    reconPct: s.reconPct ?? null,
  };
}

/**
 * Compact copy of a store snapshot for the dashboard.
 * Per-shipment lines are included only when this run actually loaded shipments, so an IOL-only
 * post does not wipe the lines already stored.
 */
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
  const data = { ...rest, stowByDate: stow };
  if (Array.isArray(shipments)) {
    data.shipmentRows = [...shipments]
      .sort((a, b) => (b.pending ?? 0) - (a.pending ?? 0) || String(a.refId ?? "").localeCompare(String(b.refId ?? "")))
      .slice(0, MAX_SHIPMENT_ROWS)
      .map(shipmentLine);
  }
  return { storeCode: snap.store, scrapedAt, data };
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
