import { auditCustodyGroups, type StockItem } from "./physical-audit-policy.ts";

const date = (value: string | null) => value
  ? new Date(value).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) + " IST"
  : "Not supplied";

/** Receives the complete filtered list, never just the visible pagination page. */
export function custodyExportRows(rows: StockItem[], station: string, capturedAt: string) {
  if (rows.some((r) => r.tid.startsWith("preflight-") || (r.displayTid && r.displayTid !== r.tid))) {
    throw Error("Full shipment exports unlock after audit completion.");
  }
  const groups = auditCustodyGroups(rows, capturedAt);
  const section = (category: string) => category === "road" ? "Out on road" : category === "rts" ? "RTS pending" : "Needs verification";
  return {
    associates: groups.map((g) => ({
      Station: station, Associate: g.name, "Amazon associate ID": g.driverId || "Not supplied",
      Section: section(g.category), Shipments: g.rows.length,
      "Previous-day shipments": g.rows.filter((r) => r.age !== null && r.age > 0).length,
      "Date unavailable": g.rows.filter((r) => r.age === null).length,
      "Source captured at": date(capturedAt),
    })),
    shipments: groups.flatMap((g) => g.rows.map((r) => ({
      Station: station, Associate: g.name, "Amazon associate ID": g.driverId || "Not supplied",
      "Tracking ID": String(r.tid), Section: section(g.category), Status: r.label,
      "Source status": r.state, "Custody evidence": r.custody?.reason || "Source status only", "Last custody movement":date(r.custody?.at||null), "Pending from": r.period, "Days since last source scan": r.age ?? "Unknown",
      "Last source scan": date(r.updatedAt), "Last scan by": r.lastScanBy || "Not supplied",
      "Shipment type": r.shipmentType || "Not supplied", "Value INR": r.value ?? "Unknown",
      "Source captured at": date(capturedAt),
    }))),
  };
}
