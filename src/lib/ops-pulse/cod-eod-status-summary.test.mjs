import test from "node:test";
import assert from "node:assert/strict";
import {
  applyLiveCashOverlays,
  applyLiveDayClosureOverlays,
  mergeCashOnlyStations,
  summarizeCodEodAlertState,
  summarizeCodEodNetworkTotals,
  toneForCodEodStation,
} from "./cod-eod-status-summary.ts";

const now = Date.parse("2026-12-08T18:00:00+05:30");

test("incomplete and grace pending clear after cash sheet submit; stage pending takes over", () => {
  const before = summarizeCodEodAlertState([
    {
      location_id: "loc",
      station_code: "KTUO",
      driver_id: "",
      rts_pending_count: 2,
      rts_complete: false,
      driver_check_status: "Not run",
      deposit_check_status: "Locked",
      final_submitted: false,
    },
    {
      location_id: "loc",
      station_code: "KTUO",
      driver_id: "DA1",
      driver_name: "Asha",
      expected_amount: 100,
      ops_pulse_status: "Missing",
      route_completed_at: "2026-12-08T10:00:00+05:30",
      grace_ends_at: "2026-12-08T11:00:00+05:30",
      scc_status: "Cash recon",
    },
  ], now);

  assert.equal(before[0].incomplete, 1);
  assert.equal(before[0].drivers[0].opsPulseLabel, "Pending");
  assert.equal(before[0].cashSubmitted, false);
  assert.equal(before[0].driverValidationPending, false);
  assert.equal(toneForCodEodStation(before[0]), "attention");

  const afterCash = summarizeCodEodAlertState([
    {
      location_id: "loc",
      station_code: "KTUO",
      driver_id: "",
      cash_submitted_at: "2026-12-08T12:00:00+05:30",
      cash_submission_status: "Submitted",
      rts_pending_count: 2,
      rts_complete: false,
      driver_check_status: "Pending",
      deposit_check_status: "Locked",
      final_submitted: false,
    },
    {
      location_id: "loc",
      station_code: "KTUO",
      driver_id: "DA1",
      driver_name: "Asha",
      expected_amount: 100,
      ops_pulse_status: "Pending",
      route_completed_at: "2026-12-08T10:00:00+05:30",
      grace_ends_at: "2026-12-08T11:00:00+05:30",
      scc_status: "Cash recon",
    },
  ], now);

  assert.equal(afterCash[0].incomplete, 0, "cash submit clears incomplete KPI");
  assert.equal(afterCash[0].waitingGrace, 0);
  assert.equal(afterCash[0].cashSubmitted, true);
  assert.equal(afterCash[0].driverValidationPending, true);
  assert.equal(afterCash[0].depositSummaryPending, false);
  assert.equal(afterCash[0].drivers[0].opsPulseLabel, "Pending");
  assert.equal(afterCash[0].drivers[0].cashSheetPending, true);
  assert.equal(toneForCodEodStation(afterCash[0]), "attention", "RTS still pending keeps Needs action");
});

test("driver clear moves pending to deposit & summary until final submit", () => {
  const rows = summarizeCodEodAlertState([
    {
      location_id: "loc",
      station_code: "TIRC",
      driver_id: "",
      cash_submitted_at: "2026-12-08T12:00:00+05:30",
      driver_cleared_at: "2026-12-08T13:00:00+05:30",
      driver_check_status: "Passed",
      deposit_check_status: "Not run",
      rts_pending_count: 0,
      rts_complete: true,
      final_submitted: false,
    },
  ], now);

  assert.equal(rows[0].driverValidationPending, false);
  assert.equal(rows[0].depositSummaryPending, true);
  assert.equal(toneForCodEodStation(rows[0]), "waiting");

  const closed = summarizeCodEodAlertState([
    {
      location_id: "loc",
      station_code: "TIRC",
      driver_id: "",
      cash_submitted_at: "2026-12-08T12:00:00+05:30",
      driver_cleared_at: "2026-12-08T13:00:00+05:30",
      driver_check_status: "Passed",
      deposit_check_status: "Passed",
      rts_pending_count: 0,
      rts_complete: true,
      final_submitted: true,
      final_submitted_at: "2026-12-08T14:00:00+05:30",
      eod_certificate_sent_at: "2026-12-08T21:00:00+05:30",
      last_evaluated_at: "2026-12-08T21:00:00+05:30",
    },
  ], now);

  assert.equal(closed[0].depositSummaryPending, false);
  assert.equal(closed[0].finalSubmitted, true);
  assert.equal(toneForCodEodStation(closed[0]), "clear");
});

test("missing SCC KPI follows live status, not the once-alerted stamp", () => {
  const rows = summarizeCodEodAlertState([
    {
      location_id: "loc",
      station_code: "TIRC",
      driver_id: "",
      rts_complete: true,
      rts_pending_count: 0,
      final_submitted: false,
    },
    {
      location_id: "loc",
      station_code: "TIRC",
      driver_id: "DA1",
      scc_status: "Cash recon",
      missing_scc_alerted_at: "2026-12-08T10:00:00+05:30",
      ops_pulse_status: "Completed",
    },
  ], now);
  assert.equal(rows[0].missingScc, 0);
});

test("station and DA rows can arrive in any order without wrong incomplete counts", () => {
  const driversFirst = summarizeCodEodAlertState([
    {
      location_id: "loc",
      station_code: "NLRF",
      driver_id: "DA9",
      ops_pulse_status: "Missing",
      route_completed_at: "2026-12-08T10:00:00+05:30",
      grace_ends_at: "2026-12-08T11:00:00+05:30",
    },
    {
      location_id: "loc",
      station_code: "NLRF",
      driver_id: "",
      cash_submitted_at: "2026-12-08T12:00:00+05:30",
      driver_check_status: "Pending",
      final_submitted: false,
      rts_complete: true,
      rts_pending_count: 0,
    },
  ], now);

  assert.equal(driversFirst[0].incomplete, 0);
  assert.equal(driversFirst[0].cashSubmitted, true);
  assert.equal(driversFirst[0].driverValidationPending, true);
});

test("live day-closure overlay advances pending before cron alert_state catches up", () => {
  const stale = summarizeCodEodAlertState([
    {
      location_id: "loc",
      station_code: "KTUO",
      driver_id: "",
      rts_pending_count: 0,
      rts_complete: true,
      driver_check_status: "Not run",
      deposit_check_status: "Locked",
      final_submitted: false,
    },
    {
      location_id: "loc",
      station_code: "KTUO",
      driver_id: "DA1",
      ops_pulse_status: "Missing",
      route_completed_at: "2026-12-08T10:00:00+05:30",
      grace_ends_at: "2026-12-08T11:00:00+05:30",
    },
  ], now);

  assert.equal(stale[0].incomplete, 1);
  assert.equal(stale[0].driverValidationPending, false);

  const afterCash = applyLiveDayClosureOverlays(stale, [{
    locationId: "loc",
    submissionStatus: "Submitted",
    cashSubmittedAtLive: Date.parse("2026-12-08T12:00:00+05:30"),
    driverCheckStatus: "Pending",
    depositCheckStatus: "Locked",
    finalSubmitted: false,
  }]);
  assert.equal(afterCash[0].incomplete, 0);
  assert.equal(afterCash[0].cashSubmitted, true);
  assert.equal(afterCash[0].driverValidationPending, true);
  assert.equal(afterCash[0].depositSummaryPending, false);

  const afterDriver = applyLiveDayClosureOverlays(stale, [{
    locationId: "loc",
    submissionStatus: "Submitted",
    cashSubmittedAtLive: Date.parse("2026-12-08T12:00:00+05:30"),
    driverCheckStatus: "Passed",
    depositCheckStatus: "Passed",
    finalSubmitted: false,
  }]);
  assert.equal(afterDriver[0].driverValidationPending, false);
  assert.equal(afterDriver[0].depositSummaryPending, true);
  assert.equal(afterDriver[0].depositCheckStatus, "Passed");

  const afterFinal = applyLiveDayClosureOverlays(afterDriver, [{
    locationId: "loc",
    submissionStatus: "Submitted",
    cashSubmittedAtLive: Date.parse("2026-12-08T12:00:00+05:30"),
    driverCheckStatus: "Passed",
    depositCheckStatus: "Passed",
    finalSubmitted: true,
  }]);
  assert.equal(afterFinal[0].depositSummaryPending, false);
  assert.equal(afterFinal[0].finalSubmitted, true);
});

test("cash overlay prefers saved expected when entries exist; falls back to alert-state DA expected", () => {
  const stations = summarizeCodEodAlertState([
    {
      location_id: "loc-a",
      station_code: "TIRC",
      driver_id: "",
      rts_complete: true,
      rts_pending_count: 0,
    },
    {
      location_id: "loc-a",
      station_code: "TIRC",
      driver_id: "DA1",
      expected_amount: 5000,
      ops_pulse_status: "Missing",
    },
    {
      location_id: "loc-b",
      station_code: "KLZA",
      driver_id: "",
      rts_complete: true,
      rts_pending_count: 0,
    },
    {
      location_id: "loc-b",
      station_code: "KLZA",
      driver_id: "DA2",
      expected_amount: 1200,
      ops_pulse_status: "Completed",
    },
  ], now);

  // No cash rows yet — expected comes from alert-state DAs, collected 0.
  const empty = applyLiveCashOverlays(stations, []);
  assert.equal(empty.find((row) => row.stationCode === "TIRC")?.totalExpected, 5000);
  assert.equal(empty.find((row) => row.stationCode === "TIRC")?.totalCollected, 0);
  assert.equal(empty.find((row) => row.stationCode === "TIRC")?.shortExcess, -5000);
  assert.equal(empty.find((row) => row.stationCode === "KLZA")?.totalExpected, 1200);

  const withCash = applyLiveCashOverlays(stations, [
    { location_id: "loc-a", expected_amount: 4800, collected_amount: 4500 },
    { location_id: "loc-a", expected_amount: 200, collected_amount: 200 },
  ]);
  const tirc = withCash.find((row) => row.stationCode === "TIRC");
  assert.equal(tirc?.cashEntryCount, 2);
  assert.equal(tirc?.totalExpected, 5000);
  assert.equal(tirc?.totalCollected, 4700);
  assert.equal(tirc?.shortExcess, -300);
  // KLZA still uses alert-state fallback when it has no cash entries.
  assert.equal(withCash.find((row) => row.stationCode === "KLZA")?.totalExpected, 1200);
  assert.equal(withCash.find((row) => row.stationCode === "KLZA")?.cashEntryCount, 0);

  // Amazon expected (1200) wins over lower saved expected (1000) → excess vs Amazon is 50.
  const excess = applyLiveCashOverlays(stations, [
    { location_id: "loc-b", expected_amount: 1000, collected_amount: 1250 },
  ]);
  assert.equal(excess.find((row) => row.stationCode === "KLZA")?.totalExpected, 1200);
  assert.equal(excess.find((row) => row.stationCode === "KLZA")?.shortExcess, 50);

  // Partial cash entry must not understate remaining Amazon expected.
  const partial = applyLiveCashOverlays(stations, [
    { location_id: "loc-a", expected_amount: 2000, collected_amount: 2000 },
  ]);
  const partialTirc = partial.find((row) => row.stationCode === "TIRC");
  assert.equal(partialTirc?.totalExpected, 5000);
  assert.equal(partialTirc?.totalCollected, 2000);
  assert.equal(partialTirc?.shortExcess, -3000);
  assert.equal(partialTirc?.cashEntryCount, 1);
});

test("mergeCashOnlyStations adds cash-only locations before first EOD evaluation", () => {
  const stations = summarizeCodEodAlertState([
    {
      location_id: "loc-a",
      station_code: "TIRC",
      driver_id: "DA1",
      expected_amount: 1000,
      ops_pulse_status: "Missing",
    },
  ], now);

  const merged = mergeCashOnlyStations(stations, [
    { location_id: "loc-a", station_code: "TIRC", expected_amount: 1000, collected_amount: 900 },
    { location_id: "loc-c", station_code: "GNTF", expected_amount: 2500, collected_amount: 2500 },
  ]);
  assert.equal(merged.length, 2);
  assert.equal(merged.some((row) => row.stationCode === "GNTF"), true);

  const withMoney = applyLiveCashOverlays(merged, [
    { location_id: "loc-c", station_code: "GNTF", expected_amount: 2500, collected_amount: 2500 },
  ]);
  const gntf = withMoney.find((row) => row.stationCode === "GNTF");
  assert.equal(gntf?.totalExpected, 2500);
  assert.equal(gntf?.totalCollected, 2500);
  assert.equal(gntf?.shortExcess, 0);
  assert.equal(gntf?.cashEntryCount, 1);
  assert.equal(toneForCodEodStation(gntf), "unavailable");
});

test("network totals only sum the permission-scoped station list", () => {
  const stations = applyLiveCashOverlays(summarizeCodEodAlertState([
    {
      location_id: "loc-a",
      station_code: "TIRC",
      driver_id: "DA1",
      expected_amount: 1000,
      ops_pulse_status: "Missing",
      route_completed_at: "2026-12-08T10:00:00+05:30",
      grace_ends_at: "2026-12-08T11:00:00+05:30",
    },
    {
      location_id: "loc-b",
      station_code: "KLZA",
      driver_id: "DA2",
      expected_amount: 2000,
      ops_pulse_status: "Missing",
      route_completed_at: "2026-12-08T10:00:00+05:30",
      grace_ends_at: "2026-12-08T11:00:00+05:30",
    },
  ], now), [
    { location_id: "loc-a", expected_amount: 1000, collected_amount: 900 },
    { location_id: "loc-b", expected_amount: 2000, collected_amount: 2000 },
  ]);

  const scoped = stations.filter((row) => row.stationCode === "TIRC");
  const totals = summarizeCodEodNetworkTotals(scoped);
  assert.equal(totals.stationCount, 1);
  assert.equal(totals.totalExpected, 1000);
  assert.equal(totals.totalCollected, 900);
  assert.equal(totals.shortExcess, -100);
  assert.equal(totals.incomplete, 1);
});
