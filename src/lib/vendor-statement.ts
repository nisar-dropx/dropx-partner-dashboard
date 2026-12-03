import { attendanceCredit, dateRange, nextVendorPeriod, vendorBillingAmounts } from "./vendor-billing";

export type AdhocFact = {
  id: string; request_no: string; work_date: string; vehicle_id: string | null;
  station_code: string; reason: string; amount: number; fingerprint: string;
  location_id?: string | null;
  status: string; approval_status: string;
};
export type VendorSources = {
  hash: string;
  contract: { id: string; vendor_id: string; location_id: string; fleet_vehicle_id: string | null;
    rate_type: string; rate_amount: number; payout_frequency_months?: number; attendance_source: string; terms: { secondary_hourly_rate?: number; [key: string]: unknown } };
  adhoc: AdhocFact[];
  reviews: { request_id: string; source_fingerprint: string; decision: string; note: string }[];
  units: { work_date: string; service_code: string; units: number; note: string }[];
  attendance: { punch_date: string; status: string | null; punch_count: number; work_minutes: number | null; location_id: string | null }[];
  fleet: { work_date: string; day_status: string | null }[];
};

export function roundVendorMoney(amount: number) {
  if (!Number.isFinite(amount)) throw new Error("Invalid monetary amount.");
  return Math.round((amount + Number.EPSILON) * 100) / 100;
}

export function calculateVendorStatement(source: VendorSources, start: string, end: string) {
  const days = dateRange(start, end);
  if (!days.length || days.length > 366) throw new Error("Select a valid service period of at most 366 days.");
  const contract = source.contract;
  const blockers: string[] = [];
  const deducted = new Set<string>();
  const adhoc = source.adhoc.map(row => {
    const saved = source.reviews.find(review => review.request_id === row.id && review.source_fingerprint === row.fingerprint);
    const decision = saved?.decision ?? "pending";
    if (["pending", "mismatch"].includes(decision)) blockers.push(`${row.request_no}: ad hoc validation required`);
    if (decision === "deduct") {
      if (row.reason !== "vendor_absent" || row.vehicle_id !== contract.fleet_vehicle_id || (row.location_id && row.location_id !== contract.location_id)) blockers.push(`${row.request_no}: absence does not match this van and station`);
      else deducted.add(row.work_date);
    }
    return { ...row, decision, note: saved?.note ?? "" };
  });
  const daily = days.map(day => {
    const entry = source.units.find(row => row.work_date === day && row.service_code === "primary");
    const biometric = source.attendance.filter(row => row.punch_date === day && row.location_id === contract.location_id);
    let units: number;
    if (contract.attendance_source === "biometric") {
      units = contract.rate_type === "hourly"
        ? Math.max(0, ...biometric.map(row => Number(row.work_minutes ?? 0) / 60))
        : Math.max(0, ...biometric.map(row => attendanceCredit(row.status, row.punch_count)));
      if (!biometric.length && !entry) blockers.push(`${day}: attendance missing; confirm zero or enter an approved correction`);
      if (entry) units = Number(entry.units);
    } else if (contract.attendance_source === "fleet") {
      const marks = source.fleet.filter(row => row.work_date === day);
      units = entry ? Number(entry.units) : Math.max(0, ...marks.map(row => attendanceCredit(row.day_status)));
      if (!marks.some(row => row.day_status) && !entry && !deducted.has(day)) blockers.push(`${day}: Fleet attendance requires confirmation`);
    } else if (contract.rate_type === "hourly" || contract.rate_type === "per_visit" || contract.rate_type === "daily_attendance") {
      units = Number(entry?.units ?? 0);
      if (!entry) blockers.push(`${day}: confirm service units, including zero-service days`);
    } else {
      // Fixed monthly contracts are payable unless a specific absence is confirmed.
      units = Number(entry?.units ?? 1);
    }
    if (!Number.isFinite(units) || units < 0 || (contract.rate_type !== "hourly" && contract.rate_type !== "per_visit" && units > 1)) throw new Error(`Invalid units for ${day}.`);
    if (deducted.has(day)) units = 0;
    return { day, units, secondaryUnits: Number(source.units.find(row => row.work_date === day && row.service_code === "housekeeping")?.units ?? 0), deducted: deducted.has(day), note: entry?.note ?? "" };
  });
  const present = daily.reduce((sum, row) => sum + row.units, 0);
  const measured = ["hourly", "per_visit"].includes(contract.rate_type);
  const naturalPeriodDays = dateRange(start, nextVendorPeriod(start, contract.payout_frequency_months ?? 1).periodEnd).length;
  const rate = contract.rate_type === "fixed_cycle" ? Number(contract.rate_amount) * Math.min(1, days.length / naturalPeriodDays) : Number(contract.rate_amount);
  const amounts = vendorBillingAmounts({ attendanceRequired: true, expectedUnits: measured ? present : days.length,
    presentUnits: present, mode: measured ? "daily_attendance" : contract.rate_type as "fixed_cycle" | "daily_attendance", rateAmount: rate });
  const secondaryRate = Number(contract.terms?.secondary_hourly_rate ?? 0);
  const secondaryUnits = source.units.filter(row => row.service_code === "housekeeping").reduce((sum, row) => sum + Number(row.units), 0);
  if (secondaryRate > 0 && days.some(day => !source.units.some(row => row.work_date === day && row.service_code === "housekeeping"))) blockers.push("Confirm housekeeping hours for every service day, including zero-service days.");
  const secondaryAmount = roundVendorMoney(secondaryRate * secondaryUnits);
  return { ...amounts, grossAmount: roundVendorMoney(amounts.grossAmount + secondaryAmount), payableAmount: roundVendorMoney(amounts.payableAmount + secondaryAmount),
    hash: source.hash, daily, adhoc, blockers,
    lines: [{ service: "primary", units: present, rate: Number(contract.rate_amount), amount: amounts.payableAmount },
      ...(secondaryRate > 0 ? [{ service: "housekeeping", units: secondaryUnits, rate: secondaryRate, amount: secondaryAmount }] : [])] };
}

export function vendorInvoiceAmounts(base: number, tax: number, withholding: number, invoiceTotal: number) {
  if ([base, tax, withholding, invoiceTotal].some(value => !Number.isFinite(value) || value < 0)) throw new Error("Invoice amounts must be finite and non-negative.");
  const total = roundVendorMoney(base + tax);
  if (Math.abs(total - invoiceTotal) > 0.009) throw new Error(`Invoice total must match the calculated service amount plus tax (${total.toFixed(2)}). Correct the service statement or invoice first.`);
  if (withholding > total) throw new Error("Withholding cannot exceed the invoice total.");
  return { base: roundVendorMoney(base), tax: roundVendorMoney(tax), withholding: roundVendorMoney(withholding), total, payable: roundVendorMoney(total - withholding) };
}

export function vendorOutstanding(payable: number, paid: number, processing: boolean) {
  const outstanding = roundVendorMoney(Math.max(0, payable - paid));
  return { outstanding, inProcess: processing ? outstanding : 0, available: processing ? 0 : outstanding };
}
