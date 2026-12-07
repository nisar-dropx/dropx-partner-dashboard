/**
 * Stow SLA engine. Targets come from the "Stow SLA Targets" poster:
 *   Frozen        60 min  (priority 1)
 *   FNV/Perishable 2 h    (priority 2)  - cannot be identified per shipment from IRT data (no product type)
 *   Dry Grocery   4 h for <= 1,500 units, +1 h per additional 650 units, pro-rata (priority 3)
 * The clock starts at vehicle arrival = the shipment's received_on (IST).
 */

export const SLA_DEFAULTS = Object.freeze({
  frozenMin: 60,
  fnvMin: 120,
  dryBaseMin: 240,
  dryBaseUnits: 1500,
  dryStepUnits: 650,
  dryStepMin: 60,
  riskWindowMin: 15,
});

export const CATEGORY = Object.freeze({ FROZEN: "frozen", FNV: "fnv", DRY: "dry" });
export const CATEGORY_ORDER = [CATEGORY.FROZEN, CATEGORY.FNV, CATEGORY.DRY];
export const CATEGORY_LABEL = {
  frozen: "Frozen",
  fnv: "FNV & Perishable",
  dry: "Dry Grocery",
};

/** HCI3* is Frozen/Chiller. Everything else (HCI2*, HHY*, unknown) is Dry (the safest, longest SLA). */
export function categorize(fc) {
  return /^HCI3/i.test(String(fc ?? "")) ? CATEGORY.FROZEN : CATEGORY.DRY;
}

export function slaMinutes(category, receivedUnits, cfg = SLA_DEFAULTS) {
  if (category === CATEGORY.FROZEN) return cfg.frozenMin;
  if (category === CATEGORY.FNV) return cfg.fnvMin;
  const extraUnits = Math.max(0, (receivedUnits ?? 0) - cfg.dryBaseUnits);
  return cfg.dryBaseMin + (extraUnits / cfg.dryStepUnits) * cfg.dryStepMin;
}

/**
 * @param sh a snapshot shipment ({fc, received, pending, receivedAtMs, ...})
 * @returns {{category, slaMin, elapsedMin, remainingMin, status: 'ok'|'risk'|'breached'}|null}
 */
export function evaluateShipment(sh, nowMs, cfg = SLA_DEFAULTS) {
  if (sh.receivedAtMs == null) return null;
  const category = categorize(sh.fc);
  const slaMin = slaMinutes(category, sh.received, cfg);
  const elapsedMin = (nowMs - sh.receivedAtMs) / 60_000;
  const remainingMin = slaMin - elapsedMin;
  const status = remainingMin <= 0 ? "breached" : remainingMin <= cfg.riskWindowMin ? "risk" : "ok";
  return { category, slaMin, elapsedMin, remainingMin, status };
}

/**
 * Shipments that should raise a Stow Pendency alert right now: still has pending units, SLA time reached,
 * not already alerted, and not already reconciled on IRT or Grocery Central inbound tranship.
 */
export function dueStowAlerts(shipments, nowMs, { alreadyAlerted = new Set(), minPending = 1, cfg = SLA_DEFAULTS } = {}) {
  const out = [];
  for (const sh of shipments) {
    if ((sh.pending ?? 0) < minPending) continue;
    if (alreadyAlerted.has(sh.refId)) continue;
    // Reconciled / ARCHIVED inbound = stow finished (ticket closed). IRT pending can lag for hours.
    if (sh.inboundStowComplete === true || sh.reconDone === true) continue;
    const ev = evaluateShipment(sh, nowMs, cfg);
    if (!ev || ev.status !== "breached") continue;
    out.push({ shipment: sh, ...ev });
  }
  // priority: Frozen, FNV, Dry; then most overdue first
  out.sort(
    (a, b) =>
      CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category) || b.elapsedMin - b.slaMin - (a.elapsedMin - a.slaMin),
  );
  return out;
}
