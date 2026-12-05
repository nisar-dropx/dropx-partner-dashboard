import type { WorkforcePayoutRow } from "@/components/workforce-payout-table";
import type { ResolvedWorkforcePayoutImportRow, WorkforcePayoutImportIssue } from "./workforce-payout-import";

export type RelativePayoutInput = ResolvedWorkforcePayoutImportRow & {
  requestedAction?: "ADDITION" | "REDUCTION";
  previousValue?: number;
  enteredValue?: number;
};
const code = (value: string) => value.trim().toUpperCase();
const round = (value: number) => Math.round((value + Number.EPSILON) * 10000) / 10000;

/** Materialize changes from the same live worksheet used by the payout screen.
 * The server binds this read to a dependency snapshot, rechecked under lock at save. */
export function resolvePayoutRelativeActions(inputs: ResolvedWorkforcePayoutImportRow[], payouts: WorkforcePayoutRow[]) {
  const issues: WorkforcePayoutImportIssue[] = [];
  const rows = inputs.map<RelativePayoutInput>(input => {
    if (input.action !== "ADDITION" && input.action !== "REDUCTION") return input;
    try {
      const matches = payouts.filter(row => row.reviewSubjectId === input.workforceId && row.locationId === input.locationId);
      if (matches.length > 1) throw Error("Multiple payout rows cover this location. Correct the mapping before adjusting its value.");
      const payout = matches[0];
      const standalone = input.inputType === "ADDITIONAL_PAYMENT" || input.inputType === "DEDUCTION";
      if (payout && !standalone && (!payout.paymentDetailsAvailable || ["Configuration incomplete", "Mapping conflict"].includes(payout.status)))
        throw Error("The current payout calculation is incomplete. Use Replace or correct its configuration first.");
      const days = (payout?.dailyBreakdown ?? []).filter(day => day.date >= input.effectiveFrom && day.date <= input.effectiveTo);
      let previous = 0;
      let rateValue = input.rateValue;
      if (input.inputType === "ATTENDANCE") {
        const ranges = [...new Map(days.flatMap(day => day.attendanceRange ? [[`${day.attendanceRange.basis}|${day.attendanceRange.effectiveFrom}|${day.attendanceRange.effectiveTo}`, day.attendanceRange] as const] : [])).values()];
        if (ranges.some(range => range.effectiveFrom < input.effectiveFrom || range.effectiveTo > input.effectiveTo))
          throw Error("Use the complete uploaded attendance range when adjusting an aggregate total.");
        if (input.fieldCode === "WORK_DAYS") previous = days.reduce((sum, day) => sum + Number(day.workDayUnits || 0), 0);
        else {
          previous = days.reduce((sum, day) => sum + Math.max(0, ...day.lines.filter(line => line.schedule === "per_hour").map(line => Number(line.count || 0))), 0);
        }
      } else if (input.inputType === "PRODUCTION_UNITS") {
        previous = days.flatMap(day => day.lines).filter(line => code(line.code) === input.fieldCode)
          .reduce((sum, line) => sum + Number(line.reportedCount ?? line.count ?? 0), 0);
      } else if (input.inputType === "PAYMENT_FIELD_VALUE") {
        const rates = [...new Set(days.flatMap(day => day.lines).filter(line => code(line.code) === input.fieldCode).map(line => Number(line.rate)))];
        if (rates.length > 1) throw Error("This field has changing rates. Split the date range or use Replace.");
        previous = rates[0] ?? 0;
      } else if (input.inputType === "ADDITIONAL_PAYMENT") {
        const lines = (payout?.additionalPaymentBreakdown ?? []).filter(line => line.fieldId === input.additionalPaymentFieldId);
        previous = lines.reduce((sum, line) => sum + Number(line.inputValue || 0), 0);
        const rates = [...new Set(lines.map(line => line.rateValue).filter((rate): rate is number => rate !== null))];
        if (rateValue == null && rates.length === 1) rateValue = rates[0];
        if (rates.length > 1 && rateValue == null) throw Error("Existing additional payments use different rates. Supply RATE explicitly.");
      } else if (input.inputType === "DEDUCTION") {
        previous = (payout?.deductionBreakdown ?? []).filter(line => code(line.code) === input.fieldCode).reduce((sum, line) => sum + Number(line.amount || 0), 0);
      }
      previous = round(previous);
      const entered = Number(input.numericValue);
      const value = round(previous + (input.action === "REDUCTION" ? -entered : entered));
      if (!Number.isFinite(previous) || !Number.isFinite(entered) || entered < 0 || !Number.isFinite(value) || value < 0)
        throw Error("Reduction cannot exceed the current value; the resulting value must be non-negative.");
      if (input.inputType === "ATTENDANCE") {
        const count = Math.round((Date.parse(input.effectiveTo) - Date.parse(input.effectiveFrom)) / 86400000) + 1;
        if (value > count * (input.fieldCode === "WORK_HOURS" ? 24 : 1)) throw Error("The resulting attendance exceeds the selected date range.");
      }
      return { ...input, action: "UPSERT", requestedAction: input.action, previousValue: previous, enteredValue: entered,
        numericValue: value, rateValue, workDays: input.fieldCode === "WORK_DAYS" ? value : input.workDays,
        workHours: input.fieldCode === "WORK_HOURS" ? value : input.workHours,
        workMinutes: input.fieldCode === "WORK_HOURS" ? Math.round(value * 60) : input.workMinutes };
    } catch (error) {
      issues.push({ rowNumber: input.rowNumber, dropxId: input.dropxId, message: error instanceof Error ? error.message : "Unable to calculate the relative change." });
      return input;
    }
  });
  return { rows, issues };
}
