import { ratio } from "./ops-pulse/cps.ts";

type PayDay = {
  baseAmount: number;
  cpsShipments?: number;
  exclusion?: unknown;
  attendanceRange?: { effectiveFrom: string; effectiveTo: string };
};

export function workedIdDayCost(days: PayDay[], available: boolean, bulk: boolean) {
  const earning = available && days.length && days.every(day => Number.isFinite(day.baseAmount))
    ? days.reduce((sum, day) => sum + day.baseAmount, 0)
    : null;
  // The count is already consolidated by worker, station and date.
  const shipments = days[0]?.cpsShipments;
  if (earning === null || bulk || !shipments || !Number.isFinite(shipments) || shipments < 0 ||
      days.some(day => day.exclusion || day.cpsShipments !== shipments ||
        day.attendanceRange?.effectiveFrom !== day.attendanceRange?.effectiveTo)) {
    return { earning, cps: null, shipments: null };
  }
  return { earning, cps: ratio(earning, shipments), shipments };
}
