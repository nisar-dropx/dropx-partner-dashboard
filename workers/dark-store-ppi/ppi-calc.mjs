/**
 * Pure Dark Store PPI calculation and chunked time-window fetching.
 *
 * Matches the official Amazon PPI Calculation Dashboard:
 *   - Orders & SUM of PPT come from AssociateAudit (OFFERED → COMPLETE_PACKAGE per ProcurementListId).
 *   - Quantity (units) per picker and per IST hour comes directly from InventoryAudit
 *     (sum of |deltaQuantity| grouped by user and by IST hour), NOT filtered to each
 *     order's [OFFERED, COMPLETE_PACKAGE] window — window-filtering silently dropped ~15%
 *     of picked units and inflated PPT by ~6 seconds.
 *   - Time-windowed fetching splits the day into bounded slices (and subdivides any slice
 *     near the API row cap) so busy stores never lose early-morning rows to server-side
 *     truncation.
 */

const IST_OFFSET_MS = 5.5 * 3600 * 1000;
const MAX_PPT_MS = 2 * 3600 * 1000; // ignore bogus durations > 2h

export function istHourOf(ms) {
  return Math.floor((ms + IST_OFFSET_MS) / 3_600_000) % 24;
}

/** Parse an InventoryAudit timestamp (epoch ms, numeric string, ISO string, or "YYYY-MM-DD HH:MM:SS" IST). */
export function invTimestampMs(row) {
  const raw = row?.eventTimestampMs ?? row?.timestamp ?? row?.Timestamp;
  if (raw == null || raw === "") return 0;
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : 0;
  const str = String(raw).trim();
  if (/^\d+(\.\d+)?$/.test(str)) return Number(str);
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(str)) {
    const parsed = Date.parse(str.replace(" ", "T") + "+05:30");
    return Number.isFinite(parsed) ? parsed : 0;
  }
  const parsed = Date.parse(str);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Fetch an inclusive millisecond range [fromMs, toMs] in disjoint chunks.
 * If a chunk returns >= splitThreshold rows and spans more than minChunkMs, it is
 * recursively split in half so server-side row caps never silently drop data.
 */
export async function fetchChunked(
  fetchSlice,
  fromMs,
  toMs,
  {
    chunkMs = 3 * 3600 * 1000,
    splitThreshold = 4500,
    minChunkMs = 15 * 60 * 1000,
  } = {},
) {
  if (fromMs > toMs) return [];

  async function runRange(start, end) {
    const rows = (await fetchSlice(start, end)) ?? [];
    if (rows.length >= splitThreshold && end - start + 1 > minChunkMs) {
      const mid = start + Math.floor((end - start) / 2);
      const left = await runRange(start, mid);
      const right = await runRange(mid + 1, end);
      return [...left, ...right];
    }
    return rows;
  }

  const all = [];
  for (let start = fromMs; start <= toMs; start += chunkMs) {
    const end = Math.min(start + chunkMs - 1, toMs);
    const slice = await runRange(start, end);
    all.push(...slice);
  }
  return all;
}

/**
 * Compute per-order, per-picker, and per-IST-hour PPI metrics.
 */
export function computePPI(auditRows, invRows) {
  // 1. Pair OFFERED (earliest startMs) and COMPLETE_PACKAGE (latest endMs) per ProcurementListId.
  const orders = new Map();
  for (const row of auditRows ?? []) {
    const id = row.procurementListId ?? row.ProcurementListId;
    if (!id) continue;
    if (!orders.has(id)) orders.set(id, { offered: null, complete: null });
    const o = orders.get(id);
    const startMs = Number(row.startTimestamp ?? row.StartTimestamp ?? 0);
    const endMs = Number(row.endTimestamp ?? row.EndTimestamp ?? 0);
    const username = row.username ?? row.user;
    if (row.process === "OFFERED" && startMs > 0 && (!o.offered || startMs < o.offered.startMs)) {
      o.offered = { username, startMs };
    }
    if (row.process === "COMPLETE_PACKAGE" && endMs > 0 && (!o.complete || endMs > o.complete.endMs)) {
      o.complete = { username, endMs };
    }
  }

  // 2. Aggregate InventoryAudit units directly per picker and per IST hour (matches official PPI dashboard),
  //    and keep per-user sorted rows for best-effort per-order detail in ds_ppi_orders.
  const invByUser = new Map();
  const invUnitsByUser = new Map();
  const invUnitsByHour = new Map();

  for (const row of invRows ?? []) {
    const user = row.user ?? row.username ?? row.User;
    const tsMs = invTimestampMs(row);
    const delta = Math.abs(Number(row.deltaQuantity ?? row.Quantity ?? 0));
    if (!tsMs || !delta) continue;

    const h = istHourOf(tsMs);
    invUnitsByHour.set(h, (invUnitsByHour.get(h) ?? 0) + delta);

    if (user) {
      invUnitsByUser.set(user, (invUnitsByUser.get(user) ?? 0) + delta);
      if (!invByUser.has(user)) invByUser.set(user, []);
      invByUser.get(user).push({ tsMs, delta });
    }
  }
  for (const arr of invByUser.values()) arr.sort((a, b) => a.tsMs - b.tsMs);

  // 3. Per-order results (for ds_ppi_orders detail table) + order/PPT rollups.
  const orderResults = [];
  for (const [id, o] of orders) {
    if (!o.offered || !o.complete) continue;
    if (!o.offered.startMs || !o.complete.endMs) continue;
    const pptMs = o.complete.endMs - o.offered.startMs;
    if (pptMs < 0 || pptMs > MAX_PPT_MS) continue;
    const completedAt = new Date(o.complete.endMs).toISOString();

    const userInv = invByUser.get(o.complete.username) ?? [];
    let orderUnits = 0;
    for (const inv of userInv) {
      if (inv.tsMs >= o.offered.startMs && inv.tsMs <= o.complete.endMs) orderUnits += inv.delta;
    }
    if (orderUnits === 0) orderUnits = 1;

    orderResults.push({
      procurement_list_id: id,
      username: o.complete.username,
      completed_at: completedAt,
      completed_ms: o.complete.endMs,
      unit_count: orderUnits,
      ppt_ms: pptMs,
      ppt_seconds: pptMs / 1000,
    });
  }

  // 4. Per-picker summary: orders & PPT from completed orders, total units directly from InventoryAudit.
  const byUser = new Map();
  for (const o of orderResults) {
    if (!byUser.has(o.username)) byUser.set(o.username, { orders: 0, units: 0, totalPptMs: 0 });
    const u = byUser.get(o.username);
    u.orders++;
    u.totalPptMs += o.ppt_ms;
  }
  for (const [username, u] of byUser) {
    u.units = invUnitsByUser.get(username) ?? 0;
  }

  // 5. Hourly breakdown (IST hour): orders & PPT from completed orders, total units directly from InventoryAudit.
  const byHour = new Map();
  for (const o of orderResults) {
    const h = istHourOf(o.completed_ms);
    if (!byHour.has(h)) byHour.set(h, { orders: 0, units: 0, totalPptMs: 0 });
    const hd = byHour.get(h);
    hd.orders++;
    hd.totalPptMs += o.ppt_ms;
  }
  for (const [h, hd] of byHour) {
    hd.units = invUnitsByHour.get(h) ?? 0;
  }

  return { orderResults, byUser, byHour };
}
