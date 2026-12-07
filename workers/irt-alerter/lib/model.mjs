/**
 * Pure helpers: IST time handling and the shipment status rules.
 * The status rules are a 1:1 port of the IRT page's own JavaScript (loadShipments()).
 */

const IST_OFFSET_MIN = 330;

export const STATUS = Object.freeze({
  CLEAN: "clean",
  RECON_REASON: "recon_reason",
  NEED_ACK: "need_ack",
  RECON_PENDING: "recon_pending",
  RECONCILED_SHORTAGE: "reconciled_shortage",
  STALE: "stale",
});

/** "2026-12-02" for the IST calendar day of an epoch-ms instant. */
export function istDate(nowMs = Date.now()) {
  return new Date(nowMs + IST_OFFSET_MIN * 60_000).toISOString().slice(0, 10);
}

/** Minutes since IST midnight. */
export function istMinuteOfDay(nowMs = Date.now()) {
  const d = new Date(nowMs + IST_OFFSET_MIN * 60_000);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

export function addDays(dateStr, days) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** IRT timestamps like "2026-12-02 04:10:58.121" are IST wall-clock with no zone. -> epoch ms. */
export function parseIstTimestamp(s) {
  if (!s || typeof s !== "string") return null;
  const m = s.trim().match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?/);
  if (!m) return null;
  const ms = Number((m[5] ?? "0").padEnd(3, "0"));
  const utc = Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${String(ms).padStart(3, "0")}Z`);
  return Number.isFinite(utc) ? utc - IST_OFFSET_MIN * 60_000 : null;
}

export function pendingUnits(r) {
  return Math.max(0, (r.received_units ?? 0) - (r.stow ?? 0) - (r.dmg ?? 0) - (r.short ?? 0) - (r.tsr ?? 0));
}

/** Recon % as the IRT page shows it: (stow + dmg + tsr) / received, 1 decimal, 100 when nothing received. */
export function reconPct(r) {
  const rec = r.received_units ?? 0;
  if (rec <= 0) return 100;
  return Math.round((((r.stow ?? 0) + (r.dmg ?? 0) + (r.tsr ?? 0)) / rec) * 1000) / 10;
}

/**
 * @param r         one row of /api/transshipments
 * @param opts.threshold  recon-ticket config threshold (default 95 in the page, 99 from the API)
 * @param opts.records    recon-ticket records keyed by ref_id
 * @returns {{status: string, needsReason: boolean, reconPct: number}}
 *   `needsReason` is independent of `status`: the page counts every shipment whose recon% is at or
 *   below the threshold and has no recorded reason, whatever its status.
 */
export function classifyShipment(r, { threshold = 99, records = {} } = {}) {
  const pct = reconPct(r);
  const hasRecord = Boolean(records[r.ref_id ?? ""]);
  const needsReason = pct <= threshold && !hasRecord;
  const hvPending = (r.dmg_pending_hv ?? 0) + (r.short_pending_hv ?? 0);

  let status;
  if (!r.recon_done) status = r.is_overdue ? STATUS.STALE : STATUS.RECON_PENDING;
  else if (r.recon_assumed) status = STATUS.RECONCILED_SHORTAGE;
  else if (hvPending > 0) status = STATUS.NEED_ACK;
  else if (needsReason) status = STATUS.RECON_REASON;
  else status = STATUS.CLEAN;

  return { status, needsReason, reconPct: pct };
}

/** Counts matching the page's per-date pills ("N need recon reason", "N reconciled (shortage)", ...). */
export function summarizeShipments(shipments) {
  const c = { total: shipments.length, clean: 0, needReason: 0, reconciledShortage: 0, needAck: 0, reconPending: 0, stale: 0 };
  for (const s of shipments) {
    if (s.needsReason) c.needReason++;
    switch (s.status) {
      case STATUS.CLEAN:
        c.clean++;
        break;
      case STATUS.RECONCILED_SHORTAGE:
        c.reconciledShortage++;
        break;
      case STATUS.NEED_ACK:
        c.needAck++;
        break;
      case STATUS.RECON_PENDING:
        c.reconPending++;
        break;
      case STATUS.STALE:
        c.stale++;
        break;
      default:
        break;
    }
  }
  return c;
}

/** Normalises a /transshipments row into the compact shape stored in snapshots. */
export function toShipment(r, ctx) {
  const cls = classifyShipment(r, ctx);
  return {
    refId: r.ref_id,
    fc: r.src_warehouse_id ?? "",
    receivedOn: r.received_on ?? null,
    receivedAtMs: parseIstTimestamp(r.received_on),
    receivedDate: r.received_date ?? (typeof r.received_on === "string" ? r.received_on.slice(0, 10) : null),
    asins: r.asin_count ?? 0,
    received: r.received_units ?? 0,
    stow: r.stow ?? 0,
    dmg: r.dmg ?? 0,
    short: r.short ?? 0,
    tsr: r.tsr ?? 0,
    overage: r.overage ?? 0,
    pending: pendingUnits(r),
    status: cls.status,
    needsReason: cls.needsReason,
    reconPct: cls.reconPct,
    // IRT recon ticket closed — stow work is done even if unit maths still show a residual.
    reconDone: Boolean(r.recon_done),
    // Filled by attachInboundStatus() from Grocery Central getTransshipmentsV2 when available.
    inboundStatus: null,
    inboundPct: null,
    inboundStowComplete: false,
  };
}
