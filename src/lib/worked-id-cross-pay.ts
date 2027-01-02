import { normalizePaymentFieldCode } from "./payment-field-order.ts";
import { workedIdSalaryCodes } from "./worked-id-review.ts";
import { payoutSubjectLocationKey } from "./workforce-payout-location-groups.ts";
import { normalizePayoutIdentity } from "./workforce-payout-population.ts";
import { isKilometreField } from "./workforce-route-distance.ts";

export type WorkedIdCrossPaySegment = {
  workerId: string;
  providerId: string;
  providerMemberId: string;
  stationId: string;
  /** Only fields backed by provider delivery metrics on this mapping. */
  deliveryCodes: readonly string[];
  /** Pending station checks on dates with positive, effective fixed/MG terms. */
  pendingFixedDates?: readonly string[];
  dailyBreakdown: readonly {
    date: string;
    workDayUnits: number;
    attendanceRange?: { effectiveFrom: string; effectiveTo: string };
    exclusion?: unknown;
    lines: readonly {
      componentType: "amount" | "production";
      code: string;
      count: number;
      rate: number;
      amount: number;
      thresholdConfigurationMissing?: boolean;
      inclusionBaseCount?: number;
    }[];
  }[];
};

export type WorkedIdCrossPay = { dates: string[]; pendingDates: string[] };

const positive = (value: number) => Number.isFinite(value) && value > 0;
const atAnotherStation = (stations: Set<string>, station: string) =>
  stations.size > 1 || (stations.size === 1 && !stations.has(station));

/** Review evidence only. Compare individual mappings before station consolidation
 * joins multiple provider IDs and loses the identity of each earning line. */
export function workedIdCrossPay(segments: readonly WorkedIdCrossPaySegment[]): Map<string, WorkedIdCrossPay> {
  const identities = new Map<string, WorkedIdCrossPaySegment[]>();
  for (const segment of segments) {
    const provider = segment.providerId?.trim().toLowerCase();
    const member = normalizePayoutIdentity(segment.providerMemberId);
    if (!segment.workerId?.trim() || !segment.stationId?.trim() || !provider || !member) continue;
    const key = JSON.stringify([segment.workerId, provider, member]);
    const group = identities.get(key) ?? [];
    group.push(segment);
    identities.set(key, group);
  }

  const flagged = new Map<string, Map<string, "earned" | "pending">>();
  for (const group of identities.values()) {
    const { workerId, stationId } = group[0];
    if (group.every(segment => segment.stationId === stationId)) continue;

    const days = new Map<string, { fixed: Set<string>; packets: Set<string>; pending: Set<string> }>();
    const stationsOn = (date: string) => {
      let stations = days.get(date);
      if (!stations) {
        stations = { fixed: new Set(), packets: new Set(), pending: new Set() };
        days.set(date, stations);
      }
      return stations;
    };
    for (const segment of group) {
      const delivery = new Set(segment.deliveryCodes.map(normalizePaymentFieldCode).filter(code => code && !isKilometreField(code)));
      for (const date of segment.pendingFixedDates ?? []) {
        if (date) stationsOn(date).pending.add(segment.stationId);
      }
      for (const day of segment.dailyBreakdown) {
        if (!day.date) continue;
        // A multi-day upload settles on one date without proving attendance on that date.
        const datedAttendance = !day.exclusion && positive(day.workDayUnits) &&
          (!day.attendanceRange || (day.attendanceRange.effectiveFrom === day.date && day.attendanceRange.effectiveTo === day.date));
        for (const line of day.lines) {
          if (!positive(line.amount) || !positive(line.count) || !positive(line.rate) || line.thresholdConfigurationMissing) continue;
          const code = normalizePaymentFieldCode(line.code);
          if (line.componentType === "amount" && datedAttendance && workedIdSalaryCodes.includes(code)) {
            stationsOn(day.date).fixed.add(segment.stationId);
          }
          if (line.componentType === "production" && delivery.has(code) && (!day.exclusion || line.inclusionBaseCount != null)) {
            stationsOn(day.date).packets.add(segment.stationId);
          }
        }
      }
    }

    for (const [date, { fixed, packets, pending }] of days) {
      if (!packets.size) continue;
      const mark = (station: string, state: "earned" | "pending") => {
        const key = payoutSubjectLocationKey(workerId, station);
        const dates = flagged.get(key) ?? new Map<string, "earned" | "pending">();
        if (dates.get(date) !== "earned") dates.set(date, state);
        flagged.set(key, dates);
      };
      for (const station of fixed) if (atAnotherStation(packets, station)) mark(station, "earned");
      for (const station of pending) if (atAnotherStation(packets, station)) mark(station, "pending");
      for (const station of packets) {
        if (atAnotherStation(fixed, station)) mark(station, "earned");
        else if (atAnotherStation(pending, station)) mark(station, "pending");
      }
    }
  }
  const result = new Map<string, WorkedIdCrossPay>();
  for (const [key, states] of flagged) {
    const dates: string[] = [], pendingDates: string[] = [];
    for (const [date, state] of states) (state === "earned" ? dates : pendingDates).push(date);
    result.set(key, { dates: dates.sort(), pendingDates: pendingDates.sort() });
  }
  return result;
}
