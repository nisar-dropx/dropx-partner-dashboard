import assert from "node:assert/strict";
import { test } from "node:test";
import ExcelJS from "exceljs";
import { planLscSubmissions, buildLscSubmissionWorkbook } from "../src/lib/ops-pulse/lsc-submission.ts";
import { readShipmentFile } from "../src/lib/ops-pulse/lsc-evidence.ts";

function fixture(i, kind = "nl", station = "TEST", month = "2026-10") {
  const tid = String(1000000 + i).padStart(12, "0");
  const key = { month, case_key: kind === "slp" ? "slp:Sep-Oct|" + tid : tid };
  const row = {
    ...key, station_code: station, report: kind, amount: 999, source_present: true,
    source_status: kind === "slp" ? "SLP Final" : "Recoverable",
    final_seen_at: "2026-11-01", source_file: "internal-only.csv",
    details: { tid, category: "Package loss", case_status: "resolved", da_name: "internal-only" },
  };
  const window = {
    ...key, enabled: true, workflow_status: "approved", version: 3, followup_status: "preparing",
    submitted_by: "internal-only", tt_reference: null, tt_url: null,
    response_details: {
      reason: "Receipt confirmed", note: "The station recorded the receipt and shared a scan.",
      tt_reference: "Cloak-" + i, evidence_url: "https://example.org/proof/" + i,
      cctv_url: "https://example.org/cctv/" + i,
    },
  };
  return { row, window };
}

const arrange = (cases, shown = cases) => planLscSubmissions(
  shown.map(c => c.window), cases.map(c => c.row), cases.map(c => c.window),
);

test("seven NL rows in one attachment, three SLP rows in three separate attachments", async () => {
  const cases = Array.from({ length: 10 }, (_, i) => fixture(i, i < 7 ? "nl" : "slp"));
  const original = structuredClone(cases);
  const { plans, held } = arrange(cases);
  assert.deepEqual(held, []);
  assert.deepEqual(plans.map(p => [p.kind, p.rows.length]), [["nl", 7], ["slp", 1], ["slp", 1], ["slp", 1]]);
  assert.equal(new Set(plans.map(p => p.filename)).size, 4);
  for (const plan of plans) {
    const file = await buildLscSubmissionWorkbook(plan);
    assert.deepEqual(await readShipmentFile(Buffer.from(file)), plan.rows.map(r =>
      ({ tid: r.tid, station: "TEST", month: "2026-10", hidden: false })));
    const copy = new ExcelJS.Workbook();
    await copy.xlsx.load(file);
    assert.equal(copy.worksheets.length, 1);
    const sheet = copy.worksheets[0];
    assert.deepEqual(sheet.getRow(1).values.slice(1), ["Tracking Id:", "Loss Month:", "Station Code:",
      "Loss bucket:", "Link to dispute TT raised:", "Reason for re-dispute", "CCTV LINK", "Additional link"]);
    assert.equal(sheet.rowCount, plan.rows.length + 1);
    assert.doesNotMatch(JSON.stringify(sheet.getSheetValues()), /internal-only/);
    plan.rows.forEach((r, i) => {
      const [, tid, date, station, bucket, cloak, remarks, footage, evidence] = sheet.getRow(i + 2).values;
      assert.equal(tid, r.tid);
      assert.equal(date.toISOString().slice(0, 7), r.month);
      assert.deepEqual([station, bucket, cloak, remarks, footage, evidence],
        [r.station, r.bucket, r.cloakReference, r.reason + "\n" + r.note, r.cctvUrl, r.evidenceUrl]);
    });
  }
  assert.deepEqual(cases, original);
});

test("only the filtered approved rows are prepared, grouped by original month and station", () => {
  const items = [fixture(1), fixture(2, "nl", "USA1"), fixture(3, "nl", "TEST", "2026-09"), fixture(4)];
  for (const status of ["awaiting_station", "awaiting_review", "returned", "with_vendor", "won", "lost"]) {
    const item = fixture(items.length + 1);
    item.window.workflow_status = status;
    items.push(item);
  }
  const { plans, held } = arrange(items, items.filter((_, i) => i !== 3));
  assert.deepEqual(held, []);
  assert.deepEqual(plans.map(p => [p.station, p.month, p.rows.length]),
    [["TEST", "2026-10", 1], ["USA1", "2026-10", 1], ["TEST", "2026-09", 1]]);
});

test("missing, stale, conflicting, non-final and already filed records stay out", () => {
  const good = fixture(1);
  const check = (shown, rows, current) => {
    const { plans, held } = planLscSubmissions(shown, rows, current);
    assert.equal(plans.length, 0);
    assert.ok(held.length);
  };
  check([good.window], [], [good.window]);
  check([good.window], [good.row, good.row], [good.window]);
  check([good.window], [good.row], [good.window, good.window]);
  check([good.window, good.window], [good.row], [good.window]);
  check([good.window], [good.row], [{ ...good.window, version: 4 }]);
  const other = fixture(1, "slp", "TEST", "2026-09");
  other.window.workflow_status = "with_vendor";
  check([good.window], [other.row, good.row], [other.window, good.window]);
  const cases = [
    ["nl", { source_present: false }], ["nl", { source_status: "Non-recoverable" }],
    ["nl", { source_final_nonrecoverable: true }], ["nl", { station_code: "" }],
    ["nl", { report: "station" }], ["nl", { amount: 0 }],
    ["slp", { final_seen_at: null }], ["slp", { source_status: "SLP Initial" }],
  ];
  for (const [kind, patch] of cases) {
    const { row, window } = fixture(1, kind);
    check([window], [{ ...row, ...patch }], [window]);
  }
  for (const patch of [{ tid_approximate: true }, { tid: "1.0E+12" }, { tid: "999991000000" },
    { category: "SLP investigation" }, { case_status: "not_started", extra: { current_sla_stage: "NL1" } }]) {
    check([good.window], [{ ...good.row, details: { ...good.row.details, ...patch } }], [good.window]);
  }
  for (const patch of [{ tt_reference: "12345678" }, { tt_url: "https://example.org/ticket" },
    { final_note: "Approved" }, { followup_status: "with_vendor" }, { submitted_by: null }]) {
    const w = { ...good.window, ...patch };
    check([w], [good.row], [w]);
  }
});

test("a CCTV waiver applies only to NL and never replaces other evidence", async () => {
  for (const patch of [{ note: "" }, { reason: "SLP footage" }, { tt_reference: "" },
    { evidence_url: "http://example.org" }, { cctv_url: "https://user:pw@example.org" },
    { cctv_url: "", cctv_not_required: "true" }, { evidence_url: "", cctv_not_required: true }]) {
    const c = fixture(2);
    Object.assign(c.window.response_details, patch);
    assert.equal(arrange([c]).plans.length, 0);
  }
  const nl = fixture(1), slp = fixture(2, "slp");
  for (const c of [nl, slp]) c.window.response_details.cctv_not_required = true;
  nl.window.response_details.reason = "=1+1+123";
  const { plans, held } = arrange([nl, slp]);
  assert.equal(plans.length, 1);
  assert.equal(held.length, 1);
  assert.match(held[0].reason, /CCTV/);
  assert.equal(plans[0].rows[0].cctvUrl, "");
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(await buildLscSubmissionWorkbook(plans[0]));
  const sheet = book.worksheets[0];
  assert.match(sheet.getCell("F2").text, /^=1\+1/);
  assert.equal(sheet.getCell("F2").formula, undefined);
  assert.equal(sheet.getCell("G2").text, "");
});

test("the attachment writer rejects cross-group combinations, duplicates and missing footage", async () => {
  const { plans: [p, s, s2] } = arrange([fixture(1), fixture(2, "slp"), fixture(3, "slp")]);
  for (const bad of [{ ...p, station: "OTHER" }, { ...p, month: "2026-11" },
    { ...s, rows: s.rows.concat(s2.rows) }, { ...p, rows: p.rows.concat(p.rows) },
    { ...p, rows: p.rows.concat(s.rows) }, { ...s, rows: [{ ...s.rows[0], cctvUrl: "" }] }]) {
    await assert.rejects(buildLscSubmissionWorkbook(bad));
  }
  const wide = arrange(Array.from({ length: 501 }, (_, i) => fixture(i)));
  assert.equal(wide.plans.length, 0);
  assert.equal(wide.held.length, 501);
});
