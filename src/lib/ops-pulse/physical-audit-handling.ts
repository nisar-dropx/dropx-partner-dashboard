import type { StockItem } from "./physical-audit-policy.ts";
import { eddAttemptLifecycle, eddDeliveredState, type VerifiedEddPackage } from "./edd-verification.ts";

/** Guidance only. Never changes census membership or completes an Amazon scan. */
export function auditShipmentHandling(row: StockItem, pkg: VerifiedEddPackage | undefined, checkedAt: string): NonNullable<StockItem["handling"]> {
  const result = (code: NonNullable<StockItem["handling"]>["code"], label: string, detail: string,
    colour: NonNullable<StockItem["handling"]>["colour"], attempts: number | null = null) =>
    ({ code, label, detail, colour, attempts, checkedAt, sourceStatus: row.state, sourceUpdatedAt: row.updatedAt });
  const state = row.state.trim().replace(/\s*\([^)]*\)\s*$/, "").toUpperCase().replace(/[ -]+/g, "_");
  if (row.kind === "review") return result("review", "Check source conflict", "Keep aside until custody is confirmed", "red");
  if (["READY_FOR_FC_RETURN", "IN_TRANSIT_DS_TO_FC", "RETURNED_TO_FC"].includes(state)
    || state === "RECEIVED" && (row.sourceDirection === "DS -> FC" || /DS\s*->\s*FC/i.test(row.state)))
    return result("fc", "Return to FC", "Keep in the FC return area", "red");
  if (eddDeliveredState(state)) return result("review", "Check delivered parcel", "Physically present but marked delivered", "red");
  if (["IN_TRANSIT", "IN_TRANSIT_TO_CUSTOMER", "OUT_FOR_DELIVERY", "DEPARTED", "ON_ROAD_WITH_DELIVERY_ASSOCIATE"].includes(state))
    return result("road", "Check route / RTS", "Physically present but still marked in transit", "red");
  if (["REJECTED", "DELIVERY_REJECTED"].includes(state))
    return result("rejected", "Rejected · keep aside", "Reconcile the return before FC dispatch", "red");
  if (row.kind === "route") return result("road", "Confirm RTS receipt", "Scanning here does not complete the Amazon return", "red");
  if (state === "AT_WRONG_STATION") return result("review", "Wrong station · keep aside", "Check the destination and arrange the correct transfer", "red");
  if (/RETURN|PICKUP/i.test(row.shipmentType || ""))
    return result("return_area", /MFN/i.test(row.shipmentType || "") ? "MFN pickup · sort separately" : "Customer return · keep aside", "Check the onward movement in SCC", "amber");

  // Fresh census clocks must agree with the retained history. An old label,
  // cached attempt count or a new fetch timestamp alone is not evidence.
  const history = pkg?.verification;
  const eventAt = Date.parse(row.updatedAt || "");
  const sameEvent = pkg?.trackingId === row.tid && history?.rulesVersion === 3
    && Number.isFinite(eventAt) && eventAt <= Date.parse(checkedAt)
    && eventAt === Date.parse(history.latestEventAt || "")
    && history.state?.trim().toUpperCase() === state;
  if (!sameEvent || !pkg || !history)
    return result("review", "Check shipment history", "Attempt history is missing or newer scans need checking", "slate");
  const facts = eddAttemptLifecycle({ ...pkg, state, stateUpdatedAt: row.updatedAt, sourceAt: checkedAt, verifiedAt: checkedAt });
  if (eddDeliveredState(facts.state)) return result("review", "Check delivered parcel", "History records delivery; reconcile the source", "red");
  if (facts.category === "returningToFc") return result("fc", "Return to FC", "Keep in the FC return area", "red", facts.observedAttempts);
  if (facts.category === "rejected") return result("rejected", "Rejected · keep aside", "Reconcile the return before FC dispatch", "red", facts.observedAttempts);
  if (facts.category === "hcr") return result("hcr", "HCR · keep aside", "Two or more distinct delivery attempts", "amber", facts.observedAttempts);
  if (facts.category === "hfr") return result("hfr", "HFR · send for delivery", "One verified delivery attempt", "blue", 1);
  if (facts.complete && !history.firstDispatchAt && ["INDUCTED", "RECEIVED"].includes(state))
    return result("dispatch", "Prepare for delivery", "No earlier dispatch in complete history", "blue", 0);
  return result("review", "Check shipment history", "History does not establish a handling instruction", "slate", facts.observedAttempts || null);
}
