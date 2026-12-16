import assert from "node:assert/strict";
import test from "node:test";
import {
  biometricIdVariantsForDiagnostics,
  evaluateLocationTraceDiagnostics,
  isValidBusinessDate,
  TRACE_DIAG_TRACKING_MS
} from "./location-trace-diagnostics.ts";

const basePerson = {
  key: "employee:11111111-1111-1111-1111-111111111111",
  name: "ALBIN THOMAS",
  personCode: "D0878",
  profileType: "employee",
  profileId: "11111111-1111-1111-1111-111111111111",
  biometricId: "00230878",
  locationId: "22222222-2222-2222-2222-222222222222",
  locationCode: "HO_CLT",
  locationName: "HO Calicut"
};

const sample = {
  lat: 11.25,
  lng: 75.78,
  outsideZone: false,
  distanceM: 12,
  serverReceivedAt: "2026-12-12T10:00:00+05:30"
};

function run(overrides = {}) {
  return evaluateLocationTraceDiagnostics({
    businessDate: "2026-12-12",
    includeWithoutPunch: false,
    nowMs: Date.parse("2026-12-12T15:00:00+05:30"),
    featureEnabled: true,
    companyOutsideTrackingEnabled: true,
    person: basePerson,
    stationTrackingEnabled: true,
    enrolmentIds: ["00230878"],
    punchTimes: ["2026-12-12T09:00:00+05:30"],
    samples: [],
    openOutsideFlagCount: 0,
    ...overrides
  });
}

test("person not found is the first root cause", () => {
  const result = run({ person: null, punchTimes: [], enrolmentIds: [] });
  assert.equal(result.rootCause?.code, "person_not_found");
});

test("invalid business date fails fast", () => {
  assert.equal(isValidBusinessDate("2026-12-12"), true);
  assert.equal(isValidBusinessDate("12/12/2026"), false);
  const result = run({ businessDate: "not-a-date" });
  assert.equal(result.rootCause?.code, "invalid_date");
});

test("assigned station missing blocks before tracking checks", () => {
  const result = run({
    person: { ...basePerson, locationId: null, locationCode: null, locationName: null },
    stationTrackingEnabled: null,
    samples: []
  });
  assert.equal(result.rootCause?.code, "assigned_station_missing");
});

test("station tracking off is location_tracking_disabled when no samples", () => {
  const result = run({ stationTrackingEnabled: false, samples: [] });
  assert.equal(result.rootCause?.code, "location_tracking_disabled");
});

test("existing samples win over tracking/policy blockers (trace found)", () => {
  const trackingOff = run({ stationTrackingEnabled: false, samples: [sample] });
  assert.equal(trackingOff.rootCause, null);
  assert.equal(trackingOff.samplesVisible.length, 1);

  const policyOff = run({ companyOutsideTrackingEnabled: false, samples: [sample] });
  assert.equal(policyOff.rootCause, null);
  assert.equal(policyOff.samplesVisible.length, 1);
  assert.equal(policyOff.checks.find((row) => row.code === "company_policy")?.status, "fail");
});

test("no enrolment is reported clearly", () => {
  const result = run({ enrolmentIds: [], samples: [] });
  assert.equal(result.rootCause?.code, "no_enrolment");
});

test("no punch-in stops unless override is enabled", () => {
  const blocked = run({ punchTimes: [], samples: [] });
  assert.equal(blocked.rootCause?.code, "no_punch_in");
  assert.equal(blocked.samplesVisible.length, 0);

  const hidden = run({ punchTimes: [], samples: [sample], includeWithoutPunch: false });
  assert.equal(hidden.rootCause?.code, "no_punch_in");
  assert.equal(hidden.samplesVisible.length, 0);
  assert.match(String(hidden.samplesHiddenReason), /Include samples without punch-in/i);

  const shown = run({ punchTimes: [], samples: [sample], includeWithoutPunch: true });
  assert.equal(shown.rootCause, null);
  assert.equal(shown.samplesVisible.length, 1);
});

test("override with no punch and no samples yields no_samples", () => {
  const result = run({ punchTimes: [], samples: [], includeWithoutPunch: true });
  assert.equal(result.rootCause?.code, "no_samples");
});

test("tracking window elapsed today with no samples", () => {
  const punchIn = "2026-12-12T05:00:00+05:30";
  const nowMs = Date.parse(punchIn) + TRACE_DIAG_TRACKING_MS + 60_000;
  const result = run({
    punchTimes: [punchIn],
    samples: [],
    nowMs
  });
  assert.equal(result.rootCause?.code, "tracking_window_elapsed");
});

test("invalid punch timestamps are ignored", () => {
  const result = run({
    punchTimes: ["not-a-time", ""],
    samples: [],
    includeWithoutPunch: false
  });
  assert.equal(result.hasPunchIn, false);
  assert.equal(result.rootCause?.code, "no_punch_in");
});

test("company policy off is outside_station_tracking_disabled when no samples", () => {
  const result = run({ companyOutsideTrackingEnabled: false, samples: [] });
  assert.equal(result.rootCause?.code, "outside_station_tracking_disabled");
});

test("punch present tracking on but no samples => no_samples", () => {
  const result = run({ samples: [] });
  assert.equal(result.rootCause?.code, "no_samples");
  assert.match(result.rootCause.message, /DropX One/i);
});

test("historical date with samples is trace found without window fail", () => {
  const result = run({
    businessDate: "2026-12-10",
    nowMs: Date.parse("2026-12-12T15:00:00+05:30"),
    punchTimes: ["2026-12-10T09:00:00+05:30"],
    samples: [{
      ...sample,
      serverReceivedAt: "2026-12-10T11:00:00+05:30"
    }]
  });
  assert.equal(result.rootCause, null);
  assert.equal(result.checks.find((row) => row.code === "tracking_window")?.status, "info");
});

test("samples from other IST days are excluded", () => {
  const result = run({
    samples: [{
      ...sample,
      serverReceivedAt: "2026-12-11T23:30:00+05:30"
    }]
  });
  assert.equal(result.samplesVisible.length, 0);
  assert.equal(result.rootCause?.code, "no_samples");
});

test("feature disabled is a warn but does not block diagnosis", () => {
  const result = run({
    featureEnabled: false,
    samples: [sample]
  });
  assert.equal(result.rootCause, null);
  assert.equal(result.checks.find((row) => row.code === "feature")?.status, "warn");
});

test("contractor profile type is accepted for diagnostics", () => {
  const result = run({
    person: {
      ...basePerson,
      key: "contractor:33333333-3333-3333-3333-333333333333",
      profileType: "contractor",
      profileId: "33333333-3333-3333-3333-333333333333",
      personCode: "D0905"
    },
    samples: [sample]
  });
  assert.equal(result.rootCause, null);
  assert.equal(result.samplesVisible.length, 1);
});

test("biometric id variants include padded and stripped forms", () => {
  const variants = biometricIdVariantsForDiagnostics("00230878");
  assert.ok(variants.includes("00230878"));
  assert.ok(variants.includes("230878"));
});
