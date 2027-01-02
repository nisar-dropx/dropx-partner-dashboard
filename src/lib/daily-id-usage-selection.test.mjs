import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import * as history from "./worked-id-history.ts";
import * as daily from "./daily-id-usage.ts";
import * as selection from "./daily-id-usage-selection.ts";

const { dailyIdAvailableDays, dailyIdChooseStation, dailyIdDay } = selection;
function row(station, date = "2026-12-07", workerId = "w") {
  return {
    key: history.workedIdHistoryKey(station, workerId, date),
    workerId, date, stationCode: station, stationId: station, name: "Test DA",
    hasPaySetup: true, hasStationDeliveryData: true, decision: "pending",
    punches: 3, ownDeliveries: 0,
  };
}
const a = row("KGQA"), c = row("KGQC"), single = row("KGQA", "2026-12-08");

test("one choice per associate and date across station and provider groups", () => {
  const another = row("KGQA", a.date, "other");
  const first = dailyIdChooseStation(dailyIdChooseStation({}, a, true), another, true);
  const changed = dailyIdChooseStation(first, c, true);
  assert.equal(first[dailyIdDay(a)], a.key);
  assert.deepEqual(changed, { [dailyIdDay(c)]: c.key, [dailyIdDay(another)]: another.key });
  assert.deepEqual(dailyIdChooseStation(changed, c, false), { [dailyIdDay(another)]: another.key });
});

test("bulk select skips ambiguous dates until a station is chosen and drops stale choices", () => {
  const rows = [a, c, single];
  assert.deepEqual(dailyIdAvailableDays(rows, {}), { [dailyIdDay(single)]: single.key });
  const chosen = dailyIdChooseStation({}, c, true);
  assert.deepEqual(dailyIdAvailableDays(rows, chosen), { ...chosen, [dailyIdDay(single)]: single.key });
  assert.deepEqual(dailyIdAvailableDays([], chosen), {});
  for (const flag of [{ multipleFixedStations: true }, { linkedPayConflict: true }]) {
    assert.deepEqual(dailyIdAvailableDays([{ ...a, ...flag }], {}), {});
  }
  for (const flag of [{ lockReason: "Paid" }, { reviewElsewhere: "another location" }, { hasPaySetup: false }]) {
    assert.deepEqual(dailyIdAvailableDays([{ ...c, ...flag }], chosen), {});
    assert.deepEqual(dailyIdChooseStation({}, { ...c, ...flag }, true), {});
  }
});

test("Daily ID usage counts gap and payment-locked days once without hiding stations", () => {
  const source = readFileSync(new URL("../components/daily-id-usage-table.tsx", import.meta.url), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: {
    jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  }}).outputText;
  const require = createRequire(import.meta.url);
  const mocks = {
    "./worked-id-case-history": {}, "./daily-id-usage-table.module.css": { default: {} },
    "@/lib/worked-id-history": history, "@/lib/daily-id-usage": daily,
    "@/lib/daily-id-usage-selection": selection,
  };
  const component = {};
  new Function("require", "exports", code)((name) => mocks[name] || require(name), component);
  const locked = [single, row("KGQC", single.date)].map((r) => ({
    ...r, paymentLocked: true, lockReason: "Paid",
  }));
  const html = renderToStaticMarkup(createElement(component.DailyIdUsageTable, { rows: [a, c, ...locked] }));
  assert.match(html, /2 associate days/);
  assert.match(html, /2 stations/);
  assert.match(html, /2<\/strong><span>Days with biometric punch/);
  assert.match(html, /1<\/strong><span>Attendance \/ delivery gaps/);
  assert.match(html, /1<\/strong><span>Payment-locked days/);
  assert.match(html, /1 gap/);
  assert.match(html, /1 locked/);
});
