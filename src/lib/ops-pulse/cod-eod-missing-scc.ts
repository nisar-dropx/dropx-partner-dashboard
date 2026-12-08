import { normalizeDriverId, normalizeDriverKey, round } from "./cod-eod-core.ts";

export type MissingSccCandidate = {
  driverId: string;
  driverName: string;
  amount: number;
  mappedToActiveDriver: boolean | null | undefined;
  mappedFromWorkforce?: boolean | null;
  isAccessPoint?: boolean | null;
  tasId?: string | null;
};

/** DAs with cash that Amazon SCC does not list for the station — exclude stores/access points. */
export function missingFromSccDrivers(rows: MissingSccCandidate[]) {
  const byId = new Map<string, { driverId: string; driverName: string; amount: number }>();
  for (const row of rows) {
    if (row.isAccessPoint) continue;
    const amount = round(Number(row.amount) || 0);
    if (!(amount > 0.01)) continue;
    if (row.mappedToActiveDriver !== false) continue;
    const driverId = normalizeDriverId(row.driverId || row.tasId || "");
    const key = normalizeDriverKey(driverId || row.driverName || `amt:${amount}`);
    const name = String(row.driverName || "").trim() || (driverId ? `Unmapped driver (${driverId})` : "Unmapped driver");
    const existing = byId.get(key);
    if (existing) {
      existing.amount = round(existing.amount + amount);
      if (!existing.driverName || existing.driverName.startsWith("Unmapped")) existing.driverName = name;
      continue;
    }
    byId.set(key, { driverId: driverId || key, driverName: name, amount });
  }
  return [...byId.values()].sort((a, b) => a.driverName.localeCompare(b.driverName));
}

export function missingSccAlert(params: {
  candidates: ReturnType<typeof missingFromSccDrivers>;
  alreadyAlertedIds: Set<string>;
}) {
  const fresh = params.candidates.filter((row) => !params.alreadyAlertedIds.has(normalizeDriverKey(row.driverId)));
  if (!fresh.length) {
    return { due: false as const, reason: "No new SCC-missing DAs.", rows: [] as typeof fresh };
  }
  return {
    due: true as const,
    reason: `${fresh.length} DA(s) have cash but are not on today's Amazon SCC driver list.`,
    rows: fresh,
  };
}

export function sccStatusForAssociate(params: {
  pendingRecon: number | null | undefined;
  foundOnRoster: boolean;
  missingFromScc: boolean;
}) {
  if (params.missingFromScc) return "Missing from SCC" as const;
  if (!params.foundOnRoster) return "Unknown" as const;
  const pending = Number(params.pendingRecon);
  if (!Number.isFinite(pending)) return "Unknown" as const;
  return pending > 0.01 ? ("Pending recon" as const) : ("Cash recon" as const);
}
