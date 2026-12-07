import { adhocPaidDayKey } from "./adhoc-da-identity.ts";
export type AdhocPayoutEffect = "full_day" | "base_only";
export type AdhocPaidDayTreatment = { requestNo: string; effect: AdhocPayoutEffect; workforceId?: string | null };
export type AdhocPaidDay = {
  location_id: string;
  adhoc_client?: string | null;
  adhoc_provider_employee_id?: string | null;
  adhoc_work_date?: string | null;
  status: string;
  adhoc_payout_policy?: string | null;
  request_no: string;
  delivery_payout_station_ids?: string[] | null;
  delivery_identity_confirmed?: boolean | null;
  delivery_provider_employee_id?: string | null;
  delivery_work_date?: string | null;
  delivery_performer_workforce_id?: string | null;
  adhoc_payout_effect?: string | null;
  adhoc_finance_payout_effect?: string | null;
  delivery_performer_mode?: string | null;
};
export function deliveryModeEffect(mode: string | null | undefined): "none" | AdhocPayoutEffect | null {
  if (mode === "bike_da") return "none";
  if (mode === "van_driver" || mode === "standalone_odcd") return "full_day";
  if (mode === "existing_odcd") return "base_only";
  return null;
}

/** Both provider-mapped and direct payouts must use exactly the same paid-only rule. */
export function paidAdhocEffect(row: AdhocPaidDay): AdhocPayoutEffect | null {
  if (!["processed", "paid"].includes(row.status.toLowerCase())) return null;
  if (row.adhoc_finance_payout_effect != null) {
    if (row.adhoc_finance_payout_effect === 'none') return null;
    if (row.adhoc_finance_payout_effect === 'full_day' || row.adhoc_finance_payout_effect === 'base_only') return row.adhoc_finance_payout_effect;
    throw new Error(`Ad hoc ${row.request_no}: invalid Finance payout decision.`);
  }
  if (!row.delivery_identity_confirmed) return row.adhoc_payout_policy === "work_day" ? "full_day" : null;
  const expected = deliveryModeEffect(row.delivery_performer_mode);
  if (row.delivery_performer_mode && (expected === null || expected !== row.adhoc_payout_effect)) {
    throw new Error(`Ad hoc ${row.request_no}: delivery selection and payout treatment disagree. Review this request before calculating payouts.`);
  }
  if (row.adhoc_payout_effect === "none") return null;
  if (row.adhoc_payout_effect === "full_day" || row.adhoc_payout_effect === "base_only") return row.adhoc_payout_effect;
  throw new Error(`Ad hoc ${row.request_no}: payout treatment is unavailable. Retry before calculating payouts.`);
}
export function paidAdhocDays(records: AdhocPaidDay[]) {
  const days = new Map<string, AdhocPaidDayTreatment>();
  for (const row of records) {
    if (!["processed", "paid"].includes(row.status.toLowerCase())) continue;
    const deliveryLinked = row.delivery_identity_confirmed === true;
    const providerId = deliveryLinked ? row.delivery_provider_employee_id : row.adhoc_provider_employee_id;
    const workDate = deliveryLinked ? row.delivery_work_date : row.adhoc_work_date;
    const effect = paidAdhocEffect(row);
    if (!providerId || !workDate || !row.adhoc_client || !["full_day", "base_only"].includes(String(effect))) continue;
    for (const stationId of deliveryPayoutStations(row)) {
      const key = adhocPaidDayKey(stationId, row.adhoc_client, providerId, workDate);
      const current = days.get(key);
      // A full-day exclusion must never be weakened by row ordering.
      if (current?.effect !== "full_day") days.set(key,
        { requestNo: row.request_no, effect: effect as AdhocPayoutEffect, workforceId: row.delivery_performer_workforce_id });
    }
  }
  return days;
}
export function paidAdhocDayBreakdown(date: string, treatment: AdhocPaidDayTreatment) {
  return { date, baseAmount: 0, workDayUnits: 0, attendanceSource: `Paid ad hoc · ${treatment.requestNo}`, lines: treatment.effect === "base_only" ? [baseOnlyAdhocLine(treatment)] : [{ code: "ADHOC_PAID_DAY", label: `Excluded · paid ad hoc ${treatment.requestNo}`, componentType: "amount" as const, count: 0, rate: 0, amount: 0 }], methodAmounts: [] };
}
export function baseOnlyAdhocLine(treatment: AdhocPaidDayTreatment) {
  return {
    code: "ADHOC_BASE_EXCLUDED",
    label: `Van rent/base excluded · ${treatment.requestNo}`,
    componentType: "amount" as const,
    schedule: "per_day" as const,
    count: 0,
    rate: 0,
    amount: 0,
    sortOrder: Number.MAX_SAFE_INTEGER
  };
}

/** Use the server-frozen mapping scope. Older records keep their original station. */
export function deliveryPayoutStations(row: Pick<AdhocPaidDay, 'location_id' | 'delivery_identity_confirmed' | 'delivery_payout_station_ids'>) {
  return row.delivery_identity_confirmed && row.delivery_payout_station_ids?.length
    ? [...new Set(row.delivery_payout_station_ids)] : [row.location_id];
}
