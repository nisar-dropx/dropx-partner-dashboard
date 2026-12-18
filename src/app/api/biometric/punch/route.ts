import { NextRequest } from "next/server";
import { createAttendancePunchNotification } from "@/lib/app-notifications";
import { istDate, punchLabel, rebuildAttendanceDay, resolveAttendanceWorkDate } from "@/lib/biometric/attendance";
import { checkBiometricPhoneMismatch } from "@/lib/biometric/attendance-gps";
import {
  biometricEnrolmentIdCandidates,
  hasSameCategoryBiometricDuplicate as hasSameCategoryDuplicate,
  pickPreferredBiometricCandidate
} from "@/lib/biometric/enrolment-resolution";
import { supabaseAdmin } from "@/lib/supabase-admin";

export const dynamic = "force-dynamic";

type BiometricPunchPayload = {
  raw_event_id?: number | string;
  received_at?: string;
  event_type?: string;
  device_serial?: string;
  terminal_id?: string;
  trans_id?: string;
  enrolment_id?: string;
  punch_time?: string;
  source_ip?: string;
  payload?: Record<string, unknown>;
};

type DeviceRow = {
  id: string;
  company_id: string;
  location_id: string | null;
  is_active: boolean;
  model: string | null;
  status: string | null;
  last_seen_at: string | null;
};

type EnrolmentRow = {
  id: string;
  enrolment_id: string;
  worker_type: string;
  employee_id: string | null;
  effective_from: string | null;
  effective_to: string | null;
  field_executive_id: string | null;
  profile_type: "employee" | "field_executive" | "contractor" | "vendor" | "worker" | null;
  account_id: string | null;
  location_id: string | null;
  status: string;
};

type WorkerMatch = {
  workerType: "employee" | "individual_contract";
  profileType: "employee" | "field_executive" | "contractor" | "vendor" | "worker";
  accountId: string;
  employeeId: string | null;
  fieldExecutiveId: string | null;
  locationId: string | null;
  isActive: boolean;
  dateOfJoin: string | null;
  code: string | null;
  name: string | null;
};

type RawBiometricEventPayload = {
  company_id: string;
  device_id: string;
  middleware_raw_event_id: number | null;
  received_at: string;
  event_type: string;
  device_serial: string;
  terminal_id: string | null;
  trans_id: string | null;
  enrolment_id: string | null;
  punch_time: string | null;
  source_ip: string | null;
  payload: unknown;
};

function bearerToken(request: NextRequest) {
  const header = request.headers.get("authorization") ?? "";
  return header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
}

/**
 * biometric_enrolments.status is set to "Inactive" the moment an offboarding
 * profile save runs (People edit-page -> syncEmployeeBiometricEnrolment/
 * syncContractorBiometricEnrolment), which can happen well before the worker's
 * confirmed last working day (LWD) — the same "cut off too early" problem the
 * clearance-aware access-cutoff model (hr_exit_cases.access_cutoff_at) already
 * solves for web/app login. Without this check, a punch during that gap is
 * captured into attendance_punches but never materialized into attendance_daily
 * (see the `!active` early-return below), silently losing attendance for days the
 * worker genuinely worked. This looks up whether the worker still has an open
 * exit case whose confirmed LWD (end of day, IST) hasn't passed yet — if so, the
 * punch counts as active regardless of what biometric_enrolments.status says.
 * Scoped to employee/contractor only, since hr_exit_cases only models those two
 * worker types. This result now controls the status-mismatch alert and live app
 * notification only; every resolved current mapping is still calculated.
 */
async function isWithinConfirmedLastWorkingDay(companyId: string, profileType: string | null, employeeId: string | null, contractorId: string | null) {
  if (!supabaseAdmin) return false;
  const workerType = profileType === "employee" ? "employee" : profileType === "contractor" ? "contractor" : null;
  const workerId = workerType === "employee" ? employeeId : workerType === "contractor" ? contractorId : null;
  if (!workerType || !workerId) return false;
  const result = await supabaseAdmin
    .from("hr_exit_cases")
    .select("access_cutoff_at, approved_last_working_date, effective_date, requested_last_working_date")
    .eq("company_id", companyId)
    .eq("worker_type", workerType)
    .eq(workerType === "employee" ? "employee_id" : "contractor_id", workerId)
    .not("status", "in", '("closed","rejected","withdrawn","cancelled")')
    .order("submitted_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (result.error || !result.data) return false;
  // access_cutoff_at is the authoritative cutoff once it's set (applyAccessCutoffForExitCase
  // sets it whenever a case reaches approved/notice_period/clearance with a known last
  // working date) — but a case can end up in one of those statuses with access_cutoff_at
  // still null if that confirmation step was ever skipped (a data-integrity gap, not
  // something this webhook can fix). Falling back to the same
  // approved_last_working_date/effective_date/requested_last_working_date chain used
  // elsewhere in this codebase means a genuinely open, in-progress exit still protects
  // the worker's pre-LWD attendance even when access_cutoff_at itself is missing.
  if (result.data.access_cutoff_at) return Date.parse(result.data.access_cutoff_at) > Date.now();
  const lastWorkingDate = result.data.approved_last_working_date ?? result.data.effective_date ?? result.data.requested_last_working_date;
  // No confirmed date of any kind yet: this worker's LWD hasn't passed, so their
  // attendance should keep counting.
  if (!lastWorkingDate) return true;
  // Mirrors dropx-hrms's computeAccessCutoff (worker-lifecycle.ts) — end of the last
  // working date, IST, expressed as 18:30 UTC on that same calendar date — since this
  // is a fallback for access_cutoff_at itself being unexpectedly missing, not something
  // this webhook can import cross-repo.
  const [year, month, day] = lastWorkingDate.split("-").map(Number);
  const cutoffUtcMillis = Date.UTC(year, month - 1, day, 18, 30, 0);
  return cutoffUtcMillis > Date.now();
}

function clean(value: unknown) {
  return String(value ?? "").trim();
}

function enrolmentIdCandidates(value: unknown) {
  return biometricEnrolmentIdCandidates(value);
}

function cleanEnrolmentId(value: unknown) {
  return enrolmentIdCandidates(value)[0] ?? "";
}

function pickPreferredEnrolment(rows: EnrolmentRow[]) {
  return pickPreferredBiometricCandidate(rows);
}

function pickPreferredWorker(rows: WorkerMatch[]) {
  return pickPreferredBiometricCandidate(rows);
}

function jsonError(message: string, status = 400) {
  return Response.json({ error: message }, { status });
}

function parseDeviceDateTime(value: unknown) {
  const text = clean(value);
  if (!text) return null;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(text)) {
    return new Date(`${text.replace(" ", "T")}+05:30`);
  }
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

async function resolveDevice(payload: BiometricPunchPayload, sourceIp: string) {
  if (!supabaseAdmin) throw new Error("Supabase service role key is not configured.");
  const deviceSerial = clean(payload.device_serial);
  const existing = await supabaseAdmin
    .from("biometric_devices")
    .select("id, company_id, location_id, is_active, model, status, last_seen_at")
    .eq("device_serial", deviceSerial)
    .limit(2);
  if (existing.error) throw new Error(existing.error.message);

  if ((existing.data ?? []).length > 1) {
    throw new Error("Device serial is mapped under more than one company. Use company-specific biometric webhook routing.");
  }

  const now = new Date().toISOString();
  if (existing.data?.[0]) {
    const device = existing.data[0] as DeviceRow;
    const observedAt = parseDeviceDateTime(payload.received_at) ?? new Date();
    const observedAtIso = observedAt.toISOString();
    const eventType = clean(payload.event_type).toLowerCase();
    const isD01Heartbeat = clean(device.model).toUpperCase() === "D01" && eventType !== "timelog";
    let deviceStatus = "Connected";
    if (isD01Heartbeat) {
      const priorTimeLog = await supabaseAdmin
        .from("biometric_raw_events")
        .select("id")
        .eq("device_id", device.id)
        .ilike("event_type", "TimeLog")
        .limit(1)
        .maybeSingle();
      if (priorTimeLog.error) throw new Error(priorTimeLog.error.message);
      deviceStatus = priorTimeLog.data ? "Connected" : "Heartbeat only";
    }
    const { error } = await supabaseAdmin
      .from("biometric_devices")
      .update({
        terminal_id: clean(payload.terminal_id) || null,
        // A D01 heartbeat proves network reachability only. Do not claim the
        // terminal is reporting attendance until a real TimeLog is received.
        status: deviceStatus,
        // Use the device event's actual middleware receipt time. Historical
        // retries must never make an offline terminal appear connected now.
        last_seen_at: observedAtIso,
        last_source_ip: sourceIp || null,
        updated_at: now
      })
      .eq("id", device.id)
      .eq("company_id", device.company_id)
      // Prevent an out-of-order or retried event from moving last_seen_at
      // backwards after a newer live event has already arrived.
      .or(`last_seen_at.is.null,last_seen_at.lte.${observedAtIso}`);
    if (error) throw new Error(error.message);
    return device;
  }

  throw new Error("Device is not mapped in Device Master.");
}

async function createAlert({
  alertType,
  companyId,
  device,
  enrolment,
  message,
  payload,
  rawEventId,
  severity
}: {
  alertType: string;
  companyId: string;
  device: DeviceRow;
  enrolment?: EnrolmentRow | null;
  message: string;
  payload: BiometricPunchPayload;
  rawEventId?: string | null;
  severity?: string;
}) {
  if (!supabaseAdmin) return;
  await supabaseAdmin.from("biometric_alerts").insert({
    company_id: companyId,
    alert_type: alertType,
    severity: severity ?? "medium",
    enrolment_id: cleanEnrolmentId(payload.enrolment_id) || null,
    employee_id: enrolment?.employee_id ?? null,
    field_executive_id: enrolment?.field_executive_id ?? null,
    device_id: device.id,
    device_serial: clean(payload.device_serial) || null,
    punch_time: parseDeviceDateTime(payload.punch_time)?.toISOString() ?? null,
    message,
    raw_event_id: rawEventId ?? null
  });
}

async function findEffectiveEnrolments(companyId: string, enrolmentId: string, effectiveDate: string) {
  if (!supabaseAdmin) throw new Error("Supabase service role key is not configured.");
  const candidates = enrolmentIdCandidates(enrolmentId);
  if (!candidates.length) return [];

  const result = await supabaseAdmin
    .from("biometric_enrolments")
    .select("id, enrolment_id, worker_type, employee_id, field_executive_id, profile_type, account_id, location_id, status, effective_from, effective_to")
    .eq("company_id", companyId)
    .in("enrolment_id", candidates)
    .lte("effective_from", effectiveDate)
    .or(`effective_to.is.null,effective_to.gte.${effectiveDate}`)
    .limit(20);
  if (result.error) throw new Error(result.error.message);
  return (result.data ?? []) as EnrolmentRow[];
}

async function findWorkerMatches(companyId: string, enrolmentId: string) {
  if (!supabaseAdmin) throw new Error("Supabase service role key is not configured.");
  const admin = supabaseAdmin;
  const normalizedEnrolmentId = cleanEnrolmentId(enrolmentId);
  if (!normalizedEnrolmentId) return [];
  const candidates = enrolmentIdCandidates(enrolmentId);

  const nonEmployeeTables = [
    ["field_executive", "workforce"],
    ["contractor", "contractors"],
    ["vendor", "vendors"],
    ["worker", "helpers"],
    ["worker", "workforce_helpers"],
    ["worker", "workforce_pickers"]
  ] as const;
  const [employeeResult, ...nonEmployeeResults] = await Promise.all([
    admin
      .from("employees")
      .select("id, employee_code, full_name, biometric_id, location_id, is_active, date_of_join")
      .eq("company_id", companyId)
      .in("biometric_id", candidates)
      .limit(20),
    ...nonEmployeeTables.map(([, table]) => admin
      .from(table)
      .select("id, dropx_id, full_name, biometric_id, location_id, is_active, date_of_join")
      .eq("company_id", companyId)
      .in("biometric_id", candidates)
      .limit(20))
  ]);

  if (employeeResult.error) throw new Error(employeeResult.error.message);
  const nonEmployeeError = nonEmployeeResults.find((result) => result.error)?.error;
  if (nonEmployeeError) throw new Error(nonEmployeeError.message);

  const employees = (employeeResult.data ?? [])
    .filter((employee) => cleanEnrolmentId(employee.biometric_id) === normalizedEnrolmentId)
    .map((employee) => ({
    workerType: "employee" as const,
    profileType: "employee" as const,
    accountId: employee.id as string,
    employeeId: employee.id as string,
    fieldExecutiveId: null,
    locationId: employee.location_id as string | null,
    isActive: employee.is_active !== false,
    dateOfJoin: employee.date_of_join as string | null,
    code: employee.employee_code as string | null,
    name: employee.full_name as string | null
  }));

  const nonEmployees = nonEmployeeResults.flatMap((result, index) => {
    const [profileType] = nonEmployeeTables[index];
    return (result.data ?? [])
      .filter((profile) => cleanEnrolmentId(profile.biometric_id) === normalizedEnrolmentId)
      .map((profile) => ({
        workerType: "individual_contract" as const,
        profileType,
        accountId: profile.id as string,
        employeeId: null,
        fieldExecutiveId: profileType === "field_executive" ? profile.id as string : null,
        locationId: profile.location_id as string | null,
        isActive: profile.is_active !== false,
        dateOfJoin: profile.date_of_join as string | null,
        code: profile.dropx_id as string | null,
        name: profile.full_name as string | null
      }));
  });

  return [...employees, ...nonEmployees] satisfies WorkerMatch[];
}

async function storeReviewPunch({
  device,
  deviceSerial,
  enrolment,
  enrolmentId,
  punchTime,
  rawEventId
}: {
  device: DeviceRow;
  deviceSerial: string;
  enrolment?: EnrolmentRow | null;
  enrolmentId: string;
  punchTime: Date;
  rawEventId: string;
}) {
  if (!supabaseAdmin) throw new Error("Supabase service role key is not configured.");
  const punchPayload = {
    company_id: device.company_id,
    raw_event_id: rawEventId,
    device_id: device.id,
    enrolment_id: cleanEnrolmentId(enrolmentId),
    worker_type: enrolment?.worker_type ?? "unmapped",
    profile_type: enrolment?.profile_type ?? null,
    account_id: enrolment?.account_id ?? null,
    employee_id: enrolment?.employee_id ?? null,
    field_executive_id: enrolment?.field_executive_id ?? null,
    location_id: device.location_id ?? enrolment?.location_id,
    device_serial: deviceSerial,
    punch_time: punchTime.toISOString(),
    punch_date: istDate(punchTime),
    punch_order: 1,
    punch_label: punchLabel(1),
    worker_status: enrolment?.status ?? "Review",
    calculated: false,
    source: "biometric",
    server_received_at: new Date().toISOString()
  };
  const result = await supabaseAdmin
    .from("attendance_punches")
    .upsert(punchPayload, { onConflict: "company_id,device_serial,enrolment_id,punch_time" })
    .select("id")
    .single();
  if (result.error) throw new Error(result.error.message);
  return result.data.id as string;
}

async function persistRawEvent(rawPayload: RawBiometricEventPayload) {
  if (!supabaseAdmin) throw new Error("Supabase service role key is not configured.");

  // The table carries two independent unique indexes: (company_id,
  // middleware_raw_event_id) and (company_id, device_serial, trans_id). When
  // both ids are present, upserting against only one target still throws a
  // plain duplicate-key error if the OTHER index is the one that collides
  // (Postgres only resolves the exact conflict target named in ON CONFLICT).
  // Picking the trans_id target whenever it's available covers the
  // device-retransmission case either id combination can hit; the
  // conflict-target mismatch check below catches whatever the picked target
  // doesn't cover.
  const conflictTarget = rawPayload.trans_id
    ? "company_id,device_serial,trans_id"
    : rawPayload.middleware_raw_event_id
    ? "company_id,middleware_raw_event_id"
    : null;

  const result = conflictTarget
    ? await supabaseAdmin
        .from("biometric_raw_events")
        .upsert(rawPayload, { onConflict: conflictTarget })
        .select("id")
        .single()
    : await supabaseAdmin
        .from("biometric_raw_events")
        .insert(rawPayload)
        .select("id")
        .single();

  if (!result.error) return result.data.id as string;

  // code 23505 = unique_violation. Match on the SQLSTATE code rather than
  // free-text message/constraint-name matching, which silently stops working
  // whenever the constraint is renamed or Postgres phrases the message
  // differently.
  const isTransactionRetransmission = Boolean(
    rawPayload.trans_id && (result.error as { code?: string }).code === "23505"
  );
  if (!isTransactionRetransmission) throw new Error(result.error.message);

  // Some terminals retransmit a TimeLog after the middleware has already
  // assigned it a different local raw ID. Preserve the retransmission in the
  // forensic archive, then continue with the canonical device transaction.
  const canonical = await supabaseAdmin
    .from("biometric_raw_events")
    .select("id")
    .eq("company_id", rawPayload.company_id)
    .eq("device_serial", rawPayload.device_serial)
    .eq("trans_id", rawPayload.trans_id as string)
    .limit(1)
    .maybeSingle();
  if (canonical.error) throw new Error(canonical.error.message);
  if (!canonical.data) throw new Error(result.error.message);

  let alreadyArchived = false;
  if (rawPayload.middleware_raw_event_id) {
    const archiveLookup = await supabaseAdmin
      .from("biometric_raw_event_duplicates_archive")
      .select("id")
      .eq("company_id", rawPayload.company_id)
      .eq("middleware_raw_event_id", rawPayload.middleware_raw_event_id)
      .limit(1)
      .maybeSingle();
    if (archiveLookup.error) throw new Error(archiveLookup.error.message);
    alreadyArchived = Boolean(archiveLookup.data);
  }

  if (!alreadyArchived) {
    const archive = await supabaseAdmin
      .from("biometric_raw_event_duplicates_archive")
      .insert({
        ...rawPayload,
        canonical_raw_event_id: canonical.data.id,
        archived_at: new Date().toISOString()
      });
    if (archive.error) throw new Error(archive.error.message);
  }

  return canonical.data.id as string;
}

async function createEnrolmentFromWorker({
  companyId,
  device,
  enrolmentId,
  worker
}: {
  companyId: string;
  device: DeviceRow;
  enrolmentId: string;
  worker: WorkerMatch;
}) {
  if (!supabaseAdmin) throw new Error("Supabase service role key is not configured.");
  const today = istDate(new Date());
  const desiredOwner = {
    account_id: worker.accountId,
    employee_id: worker.employeeId,
    field_executive_id: worker.fieldExecutiveId,
    profile_type: worker.profileType,
    worker_type: worker.workerType
  };

  const replacement = await supabaseAdmin.rpc("replace_biometric_enrolment_assignment", {
    p_account_id: worker.accountId,
    p_actor_id: null,
    p_company_id: companyId,
    p_fallback_location_id: worker.locationId ?? device.location_id,
    p_profile_type: worker.profileType
  });
  const replacementRows = Array.isArray(replacement.data)
    ? replacement.data
    : replacement.data ? [replacement.data] : [];
  if (!replacement.error && replacementRows[0]) {
    return replacementRows[0] as EnrolmentRow;
  }

  // A concurrent identical webhook may have committed while this request was
  // waiting for the transaction lock. Reuse only that exact owner/location;
  // never accept another worker merely because it now owns the same number.
  const retryRows = await findEffectiveEnrolments(companyId, enrolmentId, today);
  const retry = retryRows.find((row) =>
    row.profile_type === desiredOwner.profile_type
    && row.account_id === desiredOwner.account_id
    && row.employee_id === desiredOwner.employee_id
    && row.field_executive_id === desiredOwner.field_executive_id
    && row.location_id === (worker.locationId ?? device.location_id)
  );
  if (retry) return retry;
  throw new Error(replacement.error?.message ?? "Unable to create biometric enrolment.");
}

async function reconcileLegacyEnrolment(
  companyId: string,
  enrolment: EnrolmentRow
) {
  if (!supabaseAdmin) throw new Error("Supabase service role key is not configured.");
  // Historical ownership is immutable. Legacy repair is only safe for the
  // current open mapping, never for a closed row selected for a delayed punch.
  if (enrolment.effective_to !== null) return enrolment;
  if (enrolment.profile_type && enrolment.profile_type !== "field_executive") return enrolment;

  const matches = await findWorkerMatches(companyId, enrolment.enrolment_id);
  const linkedId = enrolment.account_id ?? enrolment.field_executive_id;
  const linkedContractor = matches.find((match) =>
    match.profileType === "contractor" && Boolean(linkedId) && match.accountId === linkedId
  );
  const contractorMatches = matches.filter((match) => match.profileType === "contractor");
  const fieldExecutiveMatches = matches.filter((match) => match.profileType === "field_executive");
  const contractor = linkedContractor ??
    (!linkedId && contractorMatches.length === 1 && fieldExecutiveMatches.length === 0
      ? contractorMatches[0]
      : null);
  if (!contractor) return enrolment;

  const repaired = {
    worker_type: contractor.workerType,
    profile_type: contractor.profileType,
    account_id: contractor.accountId,
    employee_id: null,
    field_executive_id: null,
    location_id: contractor.locationId ?? enrolment.location_id,
    status: contractor.isActive ? "Active" : "Inactive",
    updated_at: new Date().toISOString()
  };
  const result = await supabaseAdmin
    .from("biometric_enrolments")
    .update(repaired)
    .eq("id", enrolment.id)
    .eq("company_id", companyId)
    .select("id, enrolment_id, worker_type, employee_id, field_executive_id, profile_type, account_id, location_id, status, effective_from, effective_to")
    .single();
  if (result.error) throw new Error(result.error.message);
  return result.data as EnrolmentRow;
}

export async function POST(request: NextRequest) {
  try {
    if (!supabaseAdmin) return jsonError("Supabase service role key is not configured.", 500);
    if (!process.env.BIOMETRIC_WEBHOOK_TOKEN) return jsonError("BIOMETRIC_WEBHOOK_TOKEN is not configured.", 500);
    if (bearerToken(request) !== process.env.BIOMETRIC_WEBHOOK_TOKEN) return jsonError("Unauthorized", 401);

    const body = await request.json().catch(() => null) as BiometricPunchPayload | null;
    if (!body) return jsonError("Invalid JSON.");

    const deviceSerial = clean(body.device_serial);
    const enrolmentId = cleanEnrolmentId(body.enrolment_id);
    const normalizedBody = { ...body, enrolment_id: enrolmentId };
    const eventType = clean(body.event_type || "TimeLog") || "TimeLog";
    const punchTime = parseDeviceDateTime(body.punch_time);
    const receivedAt = parseDeviceDateTime(body.received_at)?.toISOString() || new Date().toISOString();
    const sourceIp = clean(body.source_ip) || request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "";

    if (!deviceSerial) return jsonError("device_serial is required.");

    const device = await resolveDevice(body, sourceIp);
    if (!device.is_active) {
      return jsonError("Device is inactive in Device Master.", 409);
    }

    const rawPayload = {
      company_id: device.company_id,
      device_id: device.id,
      middleware_raw_event_id: body.raw_event_id ? Number(body.raw_event_id) || null : null,
      received_at: receivedAt,
      event_type: eventType,
      device_serial: deviceSerial,
      terminal_id: clean(body.terminal_id) || null,
      trans_id: clean(body.trans_id) || null,
      enrolment_id: enrolmentId || null,
      punch_time: punchTime?.toISOString() ?? null,
      source_ip: sourceIp || null,
      payload: body.payload ?? body
    };

    const rawEventId = await persistRawEvent(rawPayload);

    if (eventType.toLowerCase() !== "timelog") {
      return Response.json({ ok: true, stored: "raw_event", eventType });
    }

    if (!enrolmentId || !punchTime) {
      await createAlert({
        alertType: "bad_timelog",
        companyId: device.company_id,
        device,
        message: `Bad TimeLog received from ${deviceSerial}: missing enrolment ID or punch time.`,
        payload: normalizedBody,
        rawEventId,
        severity: "high"
      });
      return Response.json({ ok: true, stored: "raw_event", alert: "bad_timelog" });
    }

    // Device payloads can arrive late. Resolve the owner that was effective on
    // the punch's IST calendar date rather than today's open mapping.
    const punchCalendarDate = istDate(punchTime);
    const enrolmentRows = await findEffectiveEnrolments(
      device.company_id,
      enrolmentId,
      punchCalendarDate
    );
    if (enrolmentRows.length > 1 && hasSameCategoryDuplicate(enrolmentRows)) {
      await storeReviewPunch({
        device,
        deviceSerial,
        enrolmentId,
        punchTime,
        rawEventId
      });
      await createAlert({
        alertType: "duplicate_enrolment_id",
        companyId: device.company_id,
        device,
        message: `Biometric enrolment ${enrolmentId} is mapped to more than one active worker in the same category. Punch kept raw until mapping is corrected.`,
        payload: normalizedBody,
        rawEventId,
        severity: "high"
      });
      return Response.json({ ok: true, stored: "raw_event", alert: "duplicate_enrolment_id" });
    }

    let enrolment = pickPreferredEnrolment(enrolmentRows);

    if (enrolment) {
      enrolment = await reconcileLegacyEnrolment(device.company_id, enrolment);
    }

    if (!enrolment) {
      const workers = await findWorkerMatches(device.company_id, enrolmentId);
      // Master-data auto-link is only safe for a current-day live event. A
      // delayed historical event without an effective mapping stays in review
      // instead of backdating today's owner into the historical period.
      const canAutoLinkCurrentAssignment = punchCalendarDate === istDate(new Date());
      if (canAutoLinkCurrentAssignment && workers.length && !hasSameCategoryDuplicate(workers)) {
        const worker = pickPreferredWorker(workers);
        if (!worker) return jsonError("Unable to resolve worker for biometric punch.", 500);
        enrolment = await createEnrolmentFromWorker({
          companyId: device.company_id,
          device,
          enrolmentId,
          worker
        });
      } else if (workers.length > 1) {
        await storeReviewPunch({
          device,
          deviceSerial,
          enrolmentId,
          punchTime,
          rawEventId
        });
        await createAlert({
          alertType: "duplicate_enrolment_id",
          companyId: device.company_id,
          device,
          message: `Biometric enrolment ${enrolmentId} exists on multiple workforce records in the same category. Punch kept raw until the duplicate is fixed.`,
          payload: normalizedBody,
          rawEventId,
          severity: "high"
        });
        return Response.json({ ok: true, stored: "raw_event", alert: "duplicate_enrolment_id" });
      } else {
        await storeReviewPunch({
          device,
          deviceSerial,
          enrolmentId,
          punchTime,
          rawEventId
        });
        await createAlert({
          alertType: "unknown_enrolment",
          companyId: device.company_id,
          device,
          message: `Unknown biometric enrolment ${enrolmentId} punched on ${deviceSerial}.`,
          payload: normalizedBody,
          rawEventId,
          severity: "high"
        });
        return Response.json({ ok: true, stored: "raw_event", alert: "unknown_enrolment" });
      }
    }

    const canonicalEnrolmentId = cleanEnrolmentId(enrolment.enrolment_id) || enrolment.enrolment_id;
    const enrolmentVariants = enrolmentIdCandidates(canonicalEnrolmentId);
    const active = enrolment.status === "Active"
      || await isWithinConfirmedLastWorkingDay(device.company_id, enrolment.profile_type, enrolment.employee_id, enrolment.account_id);
    const punchDate = await resolveAttendanceWorkDate({
      biometric: true,
      accountId: enrolment.account_id,
      companyId: device.company_id,
      employeeId: enrolment.employee_id,
      enrolmentId: canonicalEnrolmentId,
      fieldExecutiveId: enrolment.field_executive_id,
      profileType: enrolment.profile_type,
      punchTime
    });
    const existingPunches = await supabaseAdmin
      .from("attendance_punches")
      .select("id, punch_time")
      .eq("company_id", device.company_id)
      .in("enrolment_id", enrolmentVariants.length ? enrolmentVariants : [canonicalEnrolmentId])
      .eq("punch_date", punchDate)
      .eq("calculated", true)
      .order("punch_time", { ascending: true });
    if (existingPunches.error) throw new Error(existingPunches.error.message);
    const punchTimestamp = punchTime.getTime();
    const alreadyStored = (existingPunches.data ?? []).some((row) =>
      new Date(row.punch_time).getTime() === punchTimestamp
    );
    const nextOrder = (existingPunches.data?.length ?? 0) + 1;

    const punchLocationId = device.location_id ?? enrolment.location_id;
    const punchPayload = {
      company_id: device.company_id,
      raw_event_id: rawEventId,
      device_id: device.id,
      enrolment_id: canonicalEnrolmentId,
      worker_type: enrolment.worker_type,
      profile_type: enrolment.profile_type,
      account_id: enrolment.account_id,
      employee_id: enrolment.employee_id,
      field_executive_id: enrolment.field_executive_id,
      location_id: punchLocationId,
      device_serial: deviceSerial,
      punch_time: punchTime.toISOString(),
      punch_date: punchDate,
      punch_order: nextOrder,
      punch_label: punchLabel(nextOrder),
      worker_status: enrolment.status,
      // A current, resolved biometric mapping is sufficient attendance evidence.
      // Profile lifecycle status remains on worker_status for review, but must
      // not silently discard a real punch from attendance calculation.
      calculated: true,
      source: "biometric",
      server_received_at: new Date().toISOString()
    };
    let punchResult = await supabaseAdmin
      .from("attendance_punches")
      .upsert(punchPayload, { onConflict: "company_id,device_serial,enrolment_id,punch_time" })
      .select("id")
      .single();
    if (punchResult.error && /source|server_received_at|does not exist|schema cache/i.test(punchResult.error.message)) {
      const legacyPayload = { ...punchPayload } as Record<string, unknown>;
      delete legacyPayload.source;
      delete legacyPayload.server_received_at;
      punchResult = await supabaseAdmin
        .from("attendance_punches")
        .upsert(legacyPayload, { onConflict: "company_id,device_serial,enrolment_id,punch_time" })
        .select("id")
        .single();
    }
    if (punchResult.error) throw new Error(punchResult.error.message);

    if (!active) {
      await createAlert({
        alertType: "inactive_worker_punched",
        companyId: device.company_id,
        device,
        enrolment,
        message: `${enrolment.status} biometric enrolment ${canonicalEnrolmentId} punched on ${deviceSerial}.`,
        payload: normalizedBody,
        rawEventId,
        severity: "high"
      });
    }

    await rebuildAttendanceDay(device.company_id, canonicalEnrolmentId, punchDate);

    try {
      await checkBiometricPhoneMismatch({
        companyId: device.company_id,
        enrolmentId: canonicalEnrolmentId,
        punchId: String(punchResult.data.id),
        punchDate,
        locationId: punchLocationId,
        profileType: enrolment.profile_type,
        profileId: enrolment.account_id,
        accountId: enrolment.account_id ?? enrolment.employee_id ?? enrolment.field_executive_id
      });
      await rebuildAttendanceDay(device.company_id, canonicalEnrolmentId, punchDate);
    } catch (mismatchError) {
      console.error("Biometric phone geofence check failed:", mismatchError);
    }

    const profileType = enrolment.profile_type ??
      (enrolment.worker_type === "employee" ? "employee" : "contractor");
    const recipientAccountId = enrolment.account_id ??
      (profileType === "employee" ? enrolment.employee_id : enrolment.field_executive_id);
    const punchAgeMs = Date.now() - punchTime.getTime();
    const isRecentLivePunch = punchAgeMs >= -5 * 60_000 && punchAgeMs <= 20 * 60_000;
    if (active && !alreadyStored && recipientAccountId && isRecentLivePunch) {
      await createAttendancePunchNotification({
        accountId: recipientAccountId,
        companyId: device.company_id,
        enrolmentId: canonicalEnrolmentId,
        profileType,
        punchDate,
        punchId: String(punchResult.data.id),
        punchOrder: nextOrder,
        punchTime
      });
    }

    let recordedLabel = punchLabel(nextOrder);
    if (nextOrder === 3 && punchDate !== istDate(punchTime)) {
      const saved = await supabaseAdmin.from("attendance_punches").select("punch_label")
        .eq("company_id", device.company_id).eq("id", punchResult.data.id).maybeSingle();
      recordedLabel = saved.data?.punch_label ?? recordedLabel;
    }
    return Response.json({
      ok: true,
      enrolmentId: canonicalEnrolmentId,
      punchDate,
      punchOrder: nextOrder,
      punchLabel: recordedLabel
    });
  } catch (error) {
    console.error("Biometric punch webhook failed:", error);
    return jsonError(error instanceof Error ? error.message : "Unable to process biometric punch.", 500);
  }
}
