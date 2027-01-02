import assert from "node:assert/strict";
import { test } from "node:test";
import { workedIdCrossPay } from "./worked-id-cross-pay.ts";
import { payoutSubjectLocationKey } from "./workforce-payout-location-groups.ts";

const first = "2026-12-04", second = "2026-12-05", third = "2026-12-06";
const fixed = { componentType: "amount", code: "FIXED_PAY_PER_MONTH", count: 1 / 31, rate: 31000, amount: 1000 };
const delivery = { componentType: "production", code: "DELIVERY", count: 10, rate: 15, amount: 150 };
const day = (date, ...lines) => ({ date, workDayUnits: lines.includes(fixed) ? 1 : 0, lines });
const segment = (stationId, ...dailyBreakdown) => ({
  workerId: "worker", providerId: "505fe945-29ab-44ca-a345-9b939d49281e",
  providerMemberId: "001ab", stationId, dailyBreakdown, deliveryCodes: ["DELIVERY"],
});
const key = station => payoutSubjectLocationKey("worker", station);
const fixedA = segment("A", day(first, fixed));
const packetB = segment("B", day(first, delivery));

test("flags both station rows on common earning dates, preserving all original pay and IDs", () => {
  const rows = [
    { ...segment("B", day(third, delivery), day(first, delivery), day(second, delivery)), providerMemberId: " 001-AB " },
    segment("A", day(third, fixed), day(first, fixed)),
    packetB,
  ];
  const before = structuredClone(rows);
  const flags = workedIdCrossPay(rows);
  assert.equal(flags.size, 2);
  for (const station of ["A", "B"]) assert.deepEqual(flags.get(key(station)), { dates: [first, third], pendingDates: [] });
  assert.deepEqual(rows, before);
});

test("requires one canonical worker, provider, member, date and two distinct stations", () => {
  for (const patch of [
    { workerId: "other" }, { providerId: "another-provider" }, { providerMemberId: "1ab" },
    { stationId: "A" }, { dailyBreakdown: [day(second, delivery)] },
  ]) assert.equal(workedIdCrossPay([fixedA, { ...packetB, ...patch }]).size, 0);
  for (const patch of [{ workerId: "" }, { providerId: "" }, { providerMemberId: "-" }, { stationId: "" }]) {
    assert.equal(workedIdCrossPay([{ ...fixedA, ...patch }, { ...packetB, ...patch }]).size, 0);
  }
  const other = { ...packetB, providerMemberId: "002" };
  const unrelated = { ...fixedA, providerMemberId: "002", dailyBreakdown: [day(second, fixed)] };
  assert.equal(workedIdCrossPay([fixedA, unrelated, other]).size, 0, "never join across different IDs on a consolidated row");
});

test("daily and monthly MG and fixed pay qualify, including half days and mapped delivery field aliases", () => {
  const packets = { ...segment("B", day(first, { ...delivery, code: "AMZ" })), deliveryCodes: [" amz "] };
  for (const code of ["MG_PER_MONTH", "MG_PER_DAY", "FIXED_PAY_PER_DAY", " fixed_pay_per_month "]) {
    const salary = segment("A", { date: first, workDayUnits: 0.5, lines: [{ ...fixed, code }] });
    assert.equal(workedIdCrossPay([salary, packets]).size, 2);
  }
});

test("same-station combined terms and multi-station vehicle rent plus delivery remain unflagged", () => {
  const combined = segment("A", day(first, fixed, delivery));
  const rent = { ...fixed, code: "RENT" };
  const vehicle = { date: first, workDayUnits: 1, lines: [rent, delivery] };
  for (const rows of [[combined], [combined, segment("B", day(second, delivery))],
    [segment("A", vehicle), segment("B", vehicle)], [packetB, segment("C", day(first, delivery))]]) {
    assert.equal(workedIdCrossPay(rows).size, 0);
  }
});

test("requires positive dated attendance and fixed earnings, excluding undated totals and zero or excluded days", () => {
  const salary = day(first, fixed);
  for (const patch of [
    { workDayUnits: 0 }, { exclusion: { reason: "absent" } },
    { attendanceRange: { effectiveFrom: "2026-12-01", effectiveTo: first } },
    { lines: [{ ...fixed, amount: 0 }] }, { lines: [{ ...fixed, rate: 0 }] },
    { lines: [{ ...fixed, componentType: "production" }] },
  ]) assert.equal(workedIdCrossPay([segment("A", { ...salary, ...patch }), packetB]).size, 0);
  const single = { ...salary, attendanceRange: { effectiveFrom: first, effectiveTo: first } };
  assert.equal(workedIdCrossPay([segment("A", single), packetB]).size, 2);
});

test("only payable delivery production qualifies, excluding fuel, returns, manual fields and threshold evidence", () => {
  for (const patch of [
    { code: "KM_RUN" }, { code: "C_RETURN" }, { code: "CUSTOM" }, { componentType: "amount" },
    { amount: 0 }, { count: 0, reportedCount: 10 }, { rate: 0 }, { amount: NaN },
    { amount: -1 }, { thresholdConfigurationMissing: true },
  ]) {
    const other = segment("B", day(first, { ...delivery, ...patch }));
    other.deliveryCodes.push("KM_RUN");
    assert.equal(workedIdCrossPay([fixedA, other]).size, 0);
  }
  const excluded = { ...day(first, delivery), exclusion: { reason: "paid separately" } };
  assert.equal(workedIdCrossPay([fixedA, segment("B", excluded)]).size, 0);
  const included = { ...excluded, lines: [{ ...delivery, inclusionBaseCount: 0 }] };
  assert.equal(workedIdCrossPay([fixedA, segment("B", included)]).size, 2);
});

test("shows only explicitly eligible pending dates, separately from earned overlap on both rows", () => {
  const pending = { ...segment("A", day(first), day(second), day(third)), pendingFixedDates: [first, third, second, first] };
  const packets = segment("B", day(second, delivery), day(first, delivery));
  for (const rows of [[pending, fixedA, packets], [packets, fixedA, pending]]) {
    const flags = workedIdCrossPay(rows);
    for (const station of ["A", "B"]) assert.deepEqual(flags.get(key(station)), { dates: [first], pendingDates: [second] });
  }
  assert.equal(workedIdCrossPay([{ ...pending, pendingFixedDates: [] }, packets]).size, 0);
  assert.equal(workedIdCrossPay([pending, { ...packets, stationId: "A" }]).size, 0);
});

test("three stations flag only the participating rows and prefer earned over pending evidence", () => {
  const pending = { ...segment("C", day(first)), pendingFixedDates: [first] };
  const flags = workedIdCrossPay([pending, packetB, fixedA, segment("D", day(first))]);
  assert.equal(flags.size, 3);
  assert.deepEqual(flags.get(key("C")), { dates: [], pendingDates: [first] });
  for (const station of ["A", "B"]) assert.deepEqual(flags.get(key(station)), { dates: [first], pendingDates: [] });
});
