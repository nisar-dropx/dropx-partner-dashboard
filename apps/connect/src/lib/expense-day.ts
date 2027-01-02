export const mileageRates = { bike: 3, car: 9 } as const;
export type Vehicle = keyof typeof mileageRates;
export type Mileage = { vehicle: Vehicle; opening: number; closing: number; distance: number; rate: number; amount: number };
export type ProofKind = "bill" | "opening" | "closing";

function metres(value: unknown) {
  const text = String(value ?? "").trim();
  if (!/^\d{1,8}(?:\.\d{1,3})?$/.test(text)) throw new Error("Enter opening and closing odometer readings in km, with up to 3 decimals.");
  return Math.round(Number(text) * 1000);
}

export function calculateMileage(vehicle: Vehicle, opening: unknown, closing: unknown): Mileage {
  const rate = mileageRates[vehicle];
  const start = metres(opening), end = metres(closing);
  if (end <= start) throw new Error("Closing km must be greater than opening km.");
  const distance = (end - start) / 1000;
  const amount = Math.round((end - start) * rate / 10) / 100;
  if (!amount) throw new Error("Check the distance. The calculated claim is less than one paisa.");
  return { opening: start / 1000, closing: end / 1000, distance, vehicle, rate, amount };
}

export function mileageLabel(m: Mileage) {
  return `Own ${m.vehicle} · ${m.opening} → ${m.closing} km · ${m.distance} km × ₹${m.rate}`;
}
export function travelCategory(code?: string) {
  return code === "TRAVEL" || code === "LOCAL_CONVEYANCE" || code === "FUEL";
}

export function validateDays(items: Array<{ expenseDate: string; mileage?: Mileage }>, from?: string | null, to?: string | null) {
  const mileageDates = new Set<string>();
  for (const { expenseDate: date, mileage } of items) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10) !== date)
      throw new Error("Enter a valid date for each expense.");
    if ((from && date < from) || (to && date > to)) throw new Error(`Expense on ${date} falls outside the trip dates.`);
    if (!mileage) continue;
    if (mileageDates.has(date)) throw new Error(`Enter only one opening and closing pair for ${date}.`);
    mileageDates.add(date);
  }
}

export function byExpenseDay<T extends { expense_date: string; amount: number }>(items: T[]) {
  const days = new Map<string, { date: string; lines: T[]; paise: number }>();
  for (const line of items) {
    const date = line.expense_date;
    const day = days.get(date) ?? { date, lines: [], paise: 0 };
    day.lines.push(line);
    day.paise += Math.round(Number(line.amount) * 100);
    days.set(date, day);
  }
  return [...days.values()].sort((a,b) => a.date.localeCompare(b.date));
}

export function proofKind(name: string): ProofKind {
  return name.startsWith("Opening-") ? "opening" : name.startsWith("Closing-") ? "closing" : "bill";
}

export function validProofTarget(kind: string, mileage: boolean) {
  return kind === "bill" || (mileage && (kind === "opening" || kind === "closing"));
}

export function validateTravelMode(code: string, mode: string, canUseCar: boolean) {
  if (code === "OWN_CAR_MILEAGE" || code === "BIKE_MILEAGE") throw new Error("Select Travel and choose your vehicle.");
  if (mode === "car" && !canUseCar) throw new Error("Your current assignment does not allow own-car mileage.");
  if (travelCategory(code) ? !["bike","car","fare"].includes(mode) : !!mode)
    throw new Error("Choose the travel type for each travel entry.");
}
