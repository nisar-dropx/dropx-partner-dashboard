/** After punch-in, DropX One only stores GPS heartbeats for this window (matches attendance-gps). */
export const TRACE_DIAG_TRACKING_MS = 9 * 60 * 60 * 1000;

export type ChecklistStatus = "ok" | "fail" | "warn" | "info" | "unknown";

export type TraceDiagnosticReasonCode =
  | "person_not_found"
  | "feature_disabled"
  | "assigned_station_missing"
  | "location_tracking_disabled"
  | "no_enrolment"
  | "no_punch_in"
  | "tracking_window_elapsed"
  | "outside_station_tracking_disabled"
  | "no_samples"
  | "invalid_date"
  | "trace_found";

export type DiagnosticCheck = {
  code: string;
  label: string;
  status: ChecklistStatus;
  detail: string;
};

export type DiagnosticSample = {
  lat: number | null;
  lng: number | null;
  outsideZone: boolean | null;
  distanceM: number | null;
  serverReceivedAt: string;
  enrolmentId?: string | null;
};

export type DiagnosticPerson = {
  key: string;
  name: string;
  personCode: string;
  /** Employees, DropX One workforce FE, and HRMS contractors. */
  profileType: "employee" | "field_executive" | "contractor";
  profileId: string;
  biometricId: string | null;
  locationId: string | null;
  locationCode: string | null;
  locationName: string | null;
};

export type LocationTraceDiagnosticInput = {
  businessDate: string;
  includeWithoutPunch: boolean;
  /** Wall clock for tracking-window checks (defaults to Date.now()). */
  nowMs?: number;
  featureEnabled: boolean;
  companyOutsideTrackingEnabled: boolean;
  person: DiagnosticPerson | null;
  /** null when no assigned station. */
  stationTrackingEnabled: boolean | null;
  enrolmentIds: string[];
  /** Punch times ISO for the selected business date (ordered ascending). */
  punchTimes: string[];
  samples: DiagnosticSample[];
  openOutsideFlagCount: number;
};

export type LocationTraceDiagnosticResult = {
  rootCause: { code: TraceDiagnosticReasonCode; message: string } | null;
  checks: DiagnosticCheck[];
  samplesVisible: DiagnosticSample[];
  samplesHiddenReason: string | null;
  summary: string;
  hasPunchIn: boolean;
  punchInAt: string | null;
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isValidBusinessDate(value: string) {
  if (!DATE_RE.test(String(value ?? "").trim())) return false;
  const bounds = istDayBounds(String(value).trim());
  return Number.isFinite(bounds.startMs) && Number.isFinite(bounds.endMs);
}

function istDayBounds(businessDate: string) {
  const start = new Date(`${businessDate}T00:00:00+05:30`);
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return { startMs: start.getTime(), endMs: end.getTime(), startIso: start.toISOString(), endIso: end.toISOString() };
}

function isSameIstBusinessDate(iso: string, businessDate: string) {
  try {
    const parsed = Date.parse(iso);
    if (!Number.isFinite(parsed)) return false;
    return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date(parsed)) === businessDate;
  } catch {
    return false;
  }
}

export function evaluateLocationTraceDiagnostics(
  input: LocationTraceDiagnosticInput
): LocationTraceDiagnosticResult {
  const nowMs = Number.isFinite(input.nowMs) ? Number(input.nowMs) : Date.now();
  const checks: DiagnosticCheck[] = [];
  const punchTimes = [...input.punchTimes]
    .map((value) => String(value ?? "").trim())
    .filter((value) => value && Number.isFinite(Date.parse(value)))
    .sort((a, b) => Date.parse(a) - Date.parse(b));
  const hasPunchIn = punchTimes.length > 0;
  const punchInAt = hasPunchIn ? punchTimes[0] : null;
  const punchInMs = punchInAt ? Date.parse(punchInAt) : NaN;

  const businessDate = String(input.businessDate ?? "").trim();
  if (!isValidBusinessDate(businessDate)) {
    return {
      rootCause: {
        code: "invalid_date",
        message: "Business date must be a valid YYYY-MM-DD value."
      },
      checks: [{
        code: "date",
        label: "Business date",
        status: "fail",
        detail: `Invalid date “${businessDate || "—"}”.`
      }],
      samplesVisible: [],
      samplesHiddenReason: null,
      summary: "Invalid business date.",
      hasPunchIn: false,
      punchInAt: null
    };
  }

  const samplesForDay = input.samples.filter((sample) =>
    sample.serverReceivedAt ? isSameIstBusinessDate(sample.serverReceivedAt, businessDate) : false
  );

  const showSamples = hasPunchIn || input.includeWithoutPunch;
  const samplesVisible = showSamples ? samplesForDay : [];
  const samplesHiddenReason = !showSamples && samplesForDay.length
    ? "GPS samples exist for this date, but punch-in is missing. Enable “Include samples without punch-in” to inspect them."
    : !showSamples
      ? "Punch-in is required before live GPS heartbeats are stored. Enable “Include samples without punch-in” to inspect any orphan samples."
      : null;

  checks.push({
    code: "feature",
    label: "Location Integrity monitoring",
    status: input.featureEnabled ? "ok" : "warn",
    detail: input.featureEnabled
      ? "Master switch is Enabled."
      : "Master switch is Disabled — diagnostics still run, but the outside-premises dashboard stays hidden."
  });

  if (!input.person) {
    checks.push({
      code: "person",
      label: "Person",
      status: "fail",
      detail: "No person selected or match found."
    });
    return {
      rootCause: {
        code: "person_not_found",
        message: "Select a person (name or employee code) to diagnose missing GPS trace."
      },
      checks,
      samplesVisible: [],
      samplesHiddenReason: null,
      summary: "Person not found.",
      hasPunchIn: false,
      punchInAt: null
    };
  }

  checks.push({
    code: "person",
    label: "Person",
    status: "ok",
    detail: `${input.person.name} · ${input.person.personCode}${input.person.biometricId ? ` · biometric ${input.person.biometricId}` : ""}`
  });

  let assignedStationOk = true;
  if (!input.person.locationId) {
    assignedStationOk = false;
    checks.push({
      code: "assigned_station",
      label: "Assigned station",
      status: "fail",
      detail: "No assigned station on the people profile — heartbeats skip with assigned_station_missing."
    });
  } else {
    checks.push({
      code: "assigned_station",
      label: "Assigned station",
      status: "ok",
      detail: `${input.person.locationCode || input.person.locationId}${input.person.locationName ? ` · ${input.person.locationName}` : ""}`
    });
  }

  let stationTrackingOk = assignedStationOk && input.stationTrackingEnabled === true;
  if (!assignedStationOk) {
    checks.push({
      code: "station_tracking",
      label: "Station location tracking",
      status: "unknown",
      detail: "Skipped — assigned station is missing."
    });
  } else if (input.stationTrackingEnabled !== true) {
    checks.push({
      code: "station_tracking",
      label: "Station location tracking",
      status: "fail",
      detail: "Tracking is OFF for this station — heartbeats skip with location_tracking_disabled."
    });
  } else {
    checks.push({
      code: "station_tracking",
      label: "Station location tracking",
      status: "ok",
      detail: "Tracking is ON for the assigned station."
    });
  }

  let enrolmentOk = input.enrolmentIds.length > 0;
  if (!enrolmentOk) {
    checks.push({
      code: "enrolment",
      label: "Biometric enrolment",
      status: "fail",
      detail: "No biometric enrolment / biometric id mapped — punches and GPS samples cannot be linked."
    });
  } else {
    const shown = input.enrolmentIds.slice(0, 8).join(", ");
    const more = input.enrolmentIds.length > 8 ? ` (+${input.enrolmentIds.length - 8} more)` : "";
    checks.push({
      code: "enrolment",
      label: "Biometric enrolment",
      status: "ok",
      detail: `Lookup id(s): ${shown}${more}`
    });
  }

  let punchOk = hasPunchIn || input.includeWithoutPunch;
  if (!hasPunchIn) {
    checks.push({
      code: "punch_in",
      label: "Punch-in",
      status: input.includeWithoutPunch ? "warn" : "fail",
      detail: input.includeWithoutPunch
        ? "No punch-in on this date. Override enabled — inspecting any stored samples anyway."
        : "No punch-in on this date — heartbeats skip with no_punch_in."
    });
  } else {
    checks.push({
      code: "punch_in",
      label: "Punch-in",
      status: "ok",
      detail: `First punch ${punchInAt}${punchTimes.length > 1 ? ` · ${punchTimes.length} punches` : ""}`
    });
  }

  const todayIst = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date(nowMs));
  const isSelectedToday = businessDate === todayIst;
  if (hasPunchIn && Number.isFinite(punchInMs)) {
    const elapsed = nowMs - punchInMs;
    if (elapsed < 0) {
      checks.push({
        code: "tracking_window",
        label: "9-hour tracking window",
        status: "warn",
        detail: "Punch-in timestamp is in the future relative to now — check device/server clock."
      });
    } else if (isSelectedToday && elapsed > TRACE_DIAG_TRACKING_MS) {
      checks.push({
        code: "tracking_window",
        label: "9-hour tracking window",
        status: samplesForDay.length ? "warn" : "fail",
        detail: "Punch-in was more than 9 hours ago — live heartbeats are skipped (tracking_window_elapsed)."
      });
    } else if (isSelectedToday) {
      checks.push({
        code: "tracking_window",
        label: "9-hour tracking window",
        status: "ok",
        detail: `Within window (${Math.max(0, Math.round((TRACE_DIAG_TRACKING_MS - elapsed) / 60000))} min remaining).`
      });
    } else {
      checks.push({
        code: "tracking_window",
        label: "9-hour tracking window",
        status: "info",
        detail: "Historical date — window applied only while the shift was open that day."
      });
    }
  } else if (hasPunchIn) {
    checks.push({
      code: "tracking_window",
      label: "9-hour tracking window",
      status: "warn",
      detail: "Punch-in time could not be parsed."
    });
  } else {
    checks.push({
      code: "tracking_window",
      label: "9-hour tracking window",
      status: "info",
      detail: "Skipped — no punch-in to start the window."
    });
  }

  const companyPolicyOk = input.companyOutsideTrackingEnabled;
  checks.push({
    code: "company_policy",
    label: "Company outside-station tracking",
    status: companyPolicyOk ? "ok" : "fail",
    detail: companyPolicyOk
      ? "Company policy is ON."
      : "Company policy is OFF — heartbeats skip with outside_station_tracking_disabled."
  });

  checks.push({
    code: "samples",
    label: "GPS samples",
    status: samplesForDay.length ? "ok" : (showSamples ? "fail" : "warn"),
    detail: samplesForDay.length
      ? `${samplesForDay.length} sample(s) on ${businessDate}${showSamples ? "" : " (hidden until no-punch override)"}.`
      : "No GPS samples stored for this date."
  });

  checks.push({
    code: "flags",
    label: "Open outside flags",
    status: input.openOutsideFlagCount > 0 ? "warn" : "ok",
    detail: input.openOutsideFlagCount > 0
      ? `${input.openOutsideFlagCount} open outside-premises flag(s).`
      : "No open outside-premises flags."
  });

  // If samples are visible, the person has a trace — blockers are warnings for live collection only.
  if (samplesVisible.length) {
    return {
      rootCause: null,
      checks,
      samplesVisible,
      samplesHiddenReason: null,
      summary: `Trace found — ${samplesVisible.length} GPS sample(s).`,
      hasPunchIn,
      punchInAt
    };
  }

  const blockers: Array<{ code: TraceDiagnosticReasonCode; message: string; active: boolean }> = [
    {
      code: "assigned_station_missing",
      message: "No assigned station on the profile. DropX One will not store GPS heartbeats.",
      active: !assignedStationOk
    },
    {
      code: "location_tracking_disabled",
      message: "Station location tracking is OFF. Turn it on under Location Integrity or Masters → Location.",
      active: assignedStationOk && !stationTrackingOk
    },
    {
      code: "no_enrolment",
      message: "No biometric enrolment is mapped for this person.",
      active: !enrolmentOk
    },
    {
      code: "no_punch_in",
      message: samplesForDay.length
        ? "Samples exist but punch-in is missing. Enable “Include samples without punch-in” to view them."
        : "No punch-in marked for this date. Live GPS is only stored after punch-in. Use “Include samples without punch-in” to check for orphan samples.",
      active: !punchOk
    },
    {
      code: "tracking_window_elapsed",
      message: "The 9-hour post punch-in GPS window has ended, and no samples were stored earlier.",
      active: hasPunchIn && Number.isFinite(punchInMs) && isSelectedToday
        && (nowMs - punchInMs) > TRACE_DIAG_TRACKING_MS && !samplesForDay.length
    },
    {
      code: "outside_station_tracking_disabled",
      message: "Company outside-station tracking policy is disabled.",
      active: !companyPolicyOk
    },
    {
      code: "no_samples",
      message: hasPunchIn
        ? "Punch-in exists and tracking gates are clear, but DropX One stored no GPS samples (app closed, location permission off, or offline)."
        : "No GPS samples stored. With override on and no punch-in, this usually means DropX One never sent location.",
      active: true
    }
  ];

  const root = blockers.find((row) => row.active) ?? blockers[blockers.length - 1];

  return {
    rootCause: { code: root.code, message: root.message },
    checks,
    samplesVisible: [],
    samplesHiddenReason,
    summary: root.code === "no_punch_in" && samplesForDay.length
      ? "Samples hidden until no-punch override is enabled."
      : root.code === "no_samples"
        ? "No GPS trace samples found."
        : root.message,
    hasPunchIn,
    punchInAt
  };
}

/** Exported for loaders/tests that need IST day bounds. */
export function locationTraceDayBounds(businessDate: string) {
  if (!isValidBusinessDate(businessDate)) {
    throw new Error(`Invalid business date: ${businessDate}`);
  }
  return istDayBounds(businessDate);
}

export function biometricIdVariantsForDiagnostics(value: string | null | undefined) {
  const raw = String(value ?? "").trim();
  if (!raw) return [] as string[];
  const digits = raw.replace(/\D/g, "");
  const variants = new Set<string>([raw]);
  if (digits) {
    variants.add(digits);
    variants.add(digits.replace(/^0+/, "") || "0");
    if (digits.length < 8) variants.add(digits.padStart(8, "0"));
    if (digits.length <= 8) variants.add(digits.padStart(8, "0"));
  }
  return Array.from(variants);
}
