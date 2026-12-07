/**
 * Cross-check IRT stow pendency against Grocery Central inbound tranship (IhmTransshipDashboards).
 *
 * From grocerycentral HAR (getTransshipmentsV2 / getShipmentForShipmentId):
 *   - ARCHIVED + percentageCompletion 100  => stow/receive work finished (ticket closed)
 *   - shipmentStatus SHIPMENT_CLOSED + reconcileTime => reconciled
 * IRT can still show pending units for hours after that — those must not raise Stow Pendency.
 */

/** Stable key so short IRT cards (HCI2_TCD4_1459de9e) match full UUID refs. */
export function refMatchKey(refId) {
  const s = String(refId ?? "").trim();
  if (!s) return "";
  const m = s.match(/^([A-Za-z0-9]+_[A-Za-z0-9]+_[0-9a-f]+)/i);
  return (m ? m[1] : s).toLowerCase();
}

/**
 * List-row signal from getTransshipmentsV2.
 * @param {object|null|undefined} manifest
 */
export function isInboundStowComplete(manifest) {
  if (!manifest || typeof manifest !== "object") return false;
  const status = String(manifest.transshipStatus ?? "").toUpperCase();
  if (status === "ARCHIVED") return true;
  const pct = Number(manifest.percentageCompletion);
  if (Number.isFinite(pct) && pct >= 100) return true;
  return false;
}

/**
 * Detail signal from getShipmentForShipmentId.shipmentInfo.
 * @param {object|null|undefined} shipmentInfo
 */
export function isShipmentDetailReconciled(shipmentInfo) {
  if (!shipmentInfo || typeof shipmentInfo !== "object") return false;
  if (shipmentInfo.reconcileTime != null && shipmentInfo.reconcileTime !== "") return true;
  const st = String(shipmentInfo.shipmentStatus ?? "").toUpperCase();
  return st === "SHIPMENT_CLOSED";
}

/** Index manifests by refMatchKey(amazonShipmentRefId). Later rows win. */
export function indexInboundManifests(list) {
  const map = new Map();
  for (const row of list ?? []) {
    const key = refMatchKey(row?.amazonShipmentRefId);
    if (!key) continue;
    map.set(key, row);
  }
  return map;
}

/**
 * Stamp each IRT shipment with inbound tranship fields.
 * Unknown refs stay inboundStowComplete=false (fail open: still eligible for stow alert).
 */
export function attachInboundStatus(shipments, manifests) {
  const byKey = indexInboundManifests(manifests);
  for (const s of shipments ?? []) {
    const m = byKey.get(refMatchKey(s.refId));
    s.inboundStatus = m?.transshipStatus ?? null;
    s.inboundPct = Number.isFinite(Number(m?.percentageCompletion)) ? Number(m.percentageCompletion) : null;
    s.inboundStowComplete = isInboundStowComplete(m);
  }
  return shipments;
}

/** True when stow alert must not list this shipment. */
export function shouldSkipStowForReconcile(shipment) {
  if (!shipment) return false;
  if (shipment.inboundStowComplete === true) return true;
  if (shipment.reconDone === true) return true;
  return false;
}
