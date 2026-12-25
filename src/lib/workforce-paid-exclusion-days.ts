import { adhocPaidDayKey } from "./adhoc-da-identity.ts";
import {
  deliveryPayoutStations,
  paidAdhocDays,
  paidAdhocEffect,
  type AdhocPaidDay
} from "./adhoc-paid-days.ts";

export type PaidExclusionMapping = {
  workforceId: string;
  stationId: string;
  providerMemberId: string;
  effectiveFrom: string;
  effectiveTo: string | null;
};

/**
 * Builds workforce|station|date keys for full-day paid ad hoc exclusions.
 * Base-only days still allow attendance pay, so they do not reserve WORK_DAYS capacity.
 */
export function indexPaidWorkforceExclusionDayKeys(
  payments: AdhocPaidDay[],
  mappings: PaidExclusionMapping[]
) {
  const paidByProviderKey = paidAdhocDays(payments);
  const keys = new Set<string>();
  for (const payment of payments) {
    const paymentDate = String(payment.delivery_work_date ?? payment.adhoc_work_date ?? "");
    const effect = paidAdhocEffect(payment);
    if (payment.delivery_identity_confirmed && payment.delivery_performer_workforce_id && effect === "full_day" && paymentDate) {
      for (const stationId of deliveryPayoutStations(payment)) {
        keys.add(`${payment.delivery_performer_workforce_id}|${stationId}|${paymentDate}`);
      }
      continue;
    }
    if (effect !== "full_day" || !paymentDate || !payment.location_id) continue;
    const matches = mappings.filter((mapping) => mapping.stationId === String(payment.location_id)
      && mapping.effectiveFrom <= paymentDate
      && (!mapping.effectiveTo || mapping.effectiveTo >= paymentDate)
      && paidByProviderKey.get(adhocPaidDayKey(
        mapping.stationId,
        String(payment.adhoc_client ?? ""),
        mapping.providerMemberId,
        paymentDate
      ))?.requestNo === payment.request_no);
    const identities = [...new Set(matches.map((mapping) => mapping.workforceId).filter(Boolean))];
    if (identities.length === 1) {
      keys.add(`${identities[0]}|${payment.location_id}|${paymentDate}`);
    }
  }
  return keys;
}
