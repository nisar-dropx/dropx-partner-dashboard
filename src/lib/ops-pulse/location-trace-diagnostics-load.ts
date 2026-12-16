import "server-only";

import { resolveStationAttendanceSettings } from "@/lib/biometric/station-attendance-settings";
import { supabaseAdmin } from "@/lib/supabase-admin";
import {
  biometricIdVariantsForDiagnostics,
  evaluateLocationTraceDiagnostics,
  isValidBusinessDate,
  locationTraceDayBounds,
  type DiagnosticPerson,
  type DiagnosticSample,
  type LocationTraceDiagnosticResult
} from "@/lib/ops-pulse/location-trace-diagnostics";

const MAX_ENROLMENT_LOOKUP_IDS = 30;

export type DiagnosticPersonOption = {
  value: string;
  label: string;
  helper?: string;
};

function parsePersonKey(value: string) {
  const match = String(value ?? "").trim().match(/^(employee|field_executive|contractor):([0-9a-f-]{36})$/i);
  if (!match) return null;
  return {
    profileType: match[1].toLowerCase() as "employee" | "field_executive" | "contractor",
    profileId: match[2]
  };
}

export async function searchLocationTracePeople(
  companyId: string,
  query: string,
  selectedKey?: string
): Promise<DiagnosticPersonOption[]> {
  if (!supabaseAdmin) return [];
  const term = String(query ?? "").trim().replace(/[%(),]/g, " ").replace(/\s+/g, " ").trim();
  const selected = selectedKey ? parsePersonKey(selectedKey) : null;
  const options: DiagnosticPersonOption[] = [];
  const seen = new Set<string>();

  async function pushEmployee(row: {
    id: string;
    full_name: string | null;
    employee_code: string | null;
    biometric_id: string | null;
  }) {
    const value = `employee:${row.id}`;
    if (seen.has(value)) return;
    seen.add(value);
    options.push({
      value,
      label: String(row.full_name || row.employee_code || row.id),
      helper: [row.employee_code, row.biometric_id ? `bio ${row.biometric_id}` : null].filter(Boolean).join(" · ") || undefined
    });
  }

  async function pushWorkforce(row: {
    id: string;
    full_name: string | null;
    dropx_id: string | null;
    biometric_id: string | null;
  }) {
    const value = `field_executive:${row.id}`;
    if (seen.has(value)) return;
    seen.add(value);
    options.push({
      value,
      label: String(row.full_name || row.dropx_id || row.id),
      helper: [row.dropx_id, row.biometric_id ? `bio ${row.biometric_id}` : null].filter(Boolean).join(" · ") || undefined
    });
  }

  async function pushContractor(row: {
    id: string;
    full_name: string | null;
    dropx_id: string | null;
    biometric_id: string | null;
  }) {
    const value = `contractor:${row.id}`;
    if (seen.has(value)) return;
    seen.add(value);
    options.push({
      value,
      label: String(row.full_name || row.dropx_id || row.id),
      helper: [row.dropx_id, row.biometric_id ? `bio ${row.biometric_id}` : null].filter(Boolean).join(" · ") || undefined
    });
  }

  if (selected?.profileType === "employee") {
    const res = await supabaseAdmin
      .from("employees")
      .select("id, full_name, employee_code, biometric_id")
      .eq("company_id", companyId)
      .eq("id", selected.profileId)
      .maybeSingle();
    if (res.data) await pushEmployee(res.data);
  }
  if (selected?.profileType === "field_executive") {
    const res = await supabaseAdmin
      .from("workforce")
      .select("id, full_name, dropx_id, biometric_id")
      .eq("company_id", companyId)
      .eq("id", selected.profileId)
      .maybeSingle();
    if (res.data) await pushWorkforce(res.data);
  }
  if (selected?.profileType === "contractor") {
    const res = await supabaseAdmin
      .from("contractors")
      .select("id, full_name, dropx_id, biometric_id")
      .eq("company_id", companyId)
      .eq("id", selected.profileId)
      .maybeSingle();
    if (res.data) await pushContractor(res.data);
  }

  if (term.length >= 2) {
    // Quote values so spaces in names don't break PostgREST `or=` parsing.
    // `*` is the PostgREST wildcard for SQL `%`.
    const like = `"*${term.replace(/"/g, "")}*"`;
    const [empRes, wfRes, contractorRes] = await Promise.all([
      supabaseAdmin
        .from("employees")
        .select("id, full_name, employee_code, biometric_id")
        .eq("company_id", companyId)
        .or(`full_name.ilike.${like},employee_code.ilike.${like},biometric_id.ilike.${like}`)
        .limit(25),
      supabaseAdmin
        .from("workforce")
        .select("id, full_name, dropx_id, biometric_id")
        .eq("company_id", companyId)
        .or(`full_name.ilike.${like},dropx_id.ilike.${like},biometric_id.ilike.${like}`)
        .limit(25),
      supabaseAdmin
        .from("contractors")
        .select("id, full_name, dropx_id, biometric_id")
        .eq("company_id", companyId)
        .or(`full_name.ilike.${like},dropx_id.ilike.${like},biometric_id.ilike.${like}`)
        .limit(25)
    ]);
    for (const row of empRes.data ?? []) await pushEmployee(row);
    for (const row of wfRes.data ?? []) await pushWorkforce(row);
    for (const row of contractorRes.data ?? []) await pushContractor(row);
  }

  return options.slice(0, 40);
}

async function loadPerson(companyId: string, key: string): Promise<DiagnosticPerson | null> {
  if (!supabaseAdmin) return null;
  const parsed = parsePersonKey(key);
  if (!parsed) return null;

  if (parsed.profileType === "employee") {
    const res = await supabaseAdmin
      .from("employees")
      .select("id, full_name, employee_code, biometric_id, location_id")
      .eq("company_id", companyId)
      .eq("id", parsed.profileId)
      .maybeSingle();
    if (res.error || !res.data) return null;
    let locationCode: string | null = null;
    let locationName: string | null = null;
    if (res.data.location_id) {
      const st = await supabaseAdmin
        .from("stations")
        .select("station_code, station_name")
        .eq("id", res.data.location_id)
        .maybeSingle();
      locationCode = (st.data?.station_code as string | null) ?? null;
      locationName = (st.data?.station_name as string | null) ?? null;
    }
    return {
      key,
      name: String(res.data.full_name || res.data.employee_code || res.data.id),
      personCode: String(res.data.employee_code || "—"),
      profileType: "employee",
      profileId: String(res.data.id),
      biometricId: (res.data.biometric_id as string | null) ?? null,
      locationId: (res.data.location_id as string | null) ?? null,
      locationCode,
      locationName
    };
  }

  if (parsed.profileType === "contractor") {
    const res = await supabaseAdmin
      .from("contractors")
      .select("id, full_name, dropx_id, biometric_id, location_id")
      .eq("company_id", companyId)
      .eq("id", parsed.profileId)
      .maybeSingle();
    if (res.error || !res.data) return null;
    let locationCode: string | null = null;
    let locationName: string | null = null;
    if (res.data.location_id) {
      const st = await supabaseAdmin
        .from("stations")
        .select("station_code, station_name")
        .eq("id", res.data.location_id)
        .maybeSingle();
      locationCode = (st.data?.station_code as string | null) ?? null;
      locationName = (st.data?.station_name as string | null) ?? null;
    }
    return {
      key,
      name: String(res.data.full_name || res.data.dropx_id || res.data.id),
      personCode: String(res.data.dropx_id || "—"),
      profileType: "contractor",
      profileId: String(res.data.id),
      biometricId: (res.data.biometric_id as string | null) ?? null,
      locationId: (res.data.location_id as string | null) ?? null,
      locationCode,
      locationName
    };
  }

  const res = await supabaseAdmin
    .from("workforce")
    .select("id, full_name, dropx_id, biometric_id, location_id")
    .eq("company_id", companyId)
    .eq("id", parsed.profileId)
    .maybeSingle();
  if (res.error || !res.data) return null;
  let locationCode: string | null = null;
  let locationName: string | null = null;
  if (res.data.location_id) {
    const st = await supabaseAdmin
      .from("stations")
      .select("station_code, station_name")
      .eq("id", res.data.location_id)
      .maybeSingle();
    locationCode = (st.data?.station_code as string | null) ?? null;
    locationName = (st.data?.station_name as string | null) ?? null;
  }
  return {
    key,
    name: String(res.data.full_name || res.data.dropx_id || res.data.id),
    personCode: String(res.data.dropx_id || "—"),
    profileType: "field_executive",
    profileId: String(res.data.id),
    biometricId: (res.data.biometric_id as string | null) ?? null,
    locationId: (res.data.location_id as string | null) ?? null,
    locationCode,
    locationName
  };
}

async function resolveEnrolmentIds(companyId: string, person: DiagnosticPerson) {
  if (!supabaseAdmin) return [] as string[];
  const ids = new Set<string>();
  for (const variant of biometricIdVariantsForDiagnostics(person.biometricId)) ids.add(variant);

  const byProfile = person.profileType === "employee"
    ? await supabaseAdmin
        .from("biometric_enrolments")
        .select("enrolment_id, employee_id, account_id, field_executive_id")
        .eq("company_id", companyId)
        .or(`employee_id.eq.${person.profileId},account_id.eq.${person.profileId}`)
        .limit(20)
    : await supabaseAdmin
        .from("biometric_enrolments")
        .select("enrolment_id, employee_id, account_id, field_executive_id")
        .eq("company_id", companyId)
        .or(
          person.profileType === "contractor"
            ? `account_id.eq.${person.profileId},field_executive_id.eq.${person.profileId}`
            : `field_executive_id.eq.${person.profileId},account_id.eq.${person.profileId}`
        )
        .limit(20);

  if (!byProfile.error) {
    for (const row of byProfile.data ?? []) {
      const enrolmentId = String(row.enrolment_id ?? "").trim();
      if (enrolmentId) ids.add(enrolmentId);
    }
  }

  if (person.biometricId) {
    const byBio = await supabaseAdmin
      .from("biometric_enrolments")
      .select("enrolment_id")
      .eq("company_id", companyId)
      .in("enrolment_id", biometricIdVariantsForDiagnostics(person.biometricId))
      .limit(20);
    if (!byBio.error) {
      for (const row of byBio.data ?? []) {
        const enrolmentId = String(row.enrolment_id ?? "").trim();
        if (enrolmentId) ids.add(enrolmentId);
      }
    }
  }

  return Array.from(ids).filter(Boolean).slice(0, MAX_ENROLMENT_LOOKUP_IDS);
}

export async function loadLocationTraceDiagnostics(params: {
  companyId: string;
  businessDate: string;
  personKey: string;
  includeWithoutPunch: boolean;
  featureEnabled: boolean;
}): Promise<{ result: LocationTraceDiagnosticResult; person: DiagnosticPerson | null; error: string | null }> {
  if (!supabaseAdmin) {
    return {
      person: null,
      error: "Supabase service role key is not configured.",
      result: evaluateLocationTraceDiagnostics({
        businessDate: params.businessDate,
        includeWithoutPunch: params.includeWithoutPunch,
        featureEnabled: params.featureEnabled,
        companyOutsideTrackingEnabled: false,
        person: null,
        stationTrackingEnabled: null,
        enrolmentIds: [],
        punchTimes: [],
        samples: [],
        openOutsideFlagCount: 0
      })
    };
  }

  const businessDate = String(params.businessDate ?? "").trim();
  if (!isValidBusinessDate(businessDate)) {
    return {
      person: null,
      error: "Business date must be YYYY-MM-DD.",
      result: evaluateLocationTraceDiagnostics({
        businessDate,
        includeWithoutPunch: params.includeWithoutPunch,
        featureEnabled: params.featureEnabled,
        companyOutsideTrackingEnabled: true,
        person: null,
        stationTrackingEnabled: null,
        enrolmentIds: [],
        punchTimes: [],
        samples: [],
        openOutsideFlagCount: 0
      })
    };
  }

  const person = params.personKey ? await loadPerson(params.companyId, params.personKey) : null;
  if (!person) {
    return {
      person: null,
      error: params.personKey ? "Person not found in this company." : null,
      result: evaluateLocationTraceDiagnostics({
        businessDate,
        includeWithoutPunch: params.includeWithoutPunch,
        featureEnabled: params.featureEnabled,
        companyOutsideTrackingEnabled: true,
        person: null,
        stationTrackingEnabled: null,
        enrolmentIds: [],
        punchTimes: [],
        samples: [],
        openOutsideFlagCount: 0
      })
    };
  }

  const settingsRes = await supabaseAdmin
    .from("hr_company_settings")
    .select("outside_station_tracking_enabled")
    .eq("company_id", params.companyId)
    .maybeSingle();
  const companyOutsideTrackingEnabled = settingsRes.data?.outside_station_tracking_enabled !== false;

  const stationSettings = person.locationId
    ? await resolveStationAttendanceSettings(person.locationId)
    : null;
  const stationTrackingEnabled = person.locationId
    ? stationSettings?.locationTrackingEnabled === true
    : null;

  const enrolmentIds = await resolveEnrolmentIds(params.companyId, person);
  const bounds = locationTraceDayBounds(businessDate);

  const punchTimeSet = new Set<string>();
  if (enrolmentIds.length) {
    const punchesRes = await supabaseAdmin
      .from("attendance_punches")
      .select("punch_time, enrolment_id")
      .eq("company_id", params.companyId)
      .eq("punch_date", businessDate)
      .in("enrolment_id", enrolmentIds)
      .order("punch_time", { ascending: true })
      .limit(50);
    if (!punchesRes.error) {
      for (const row of punchesRes.data ?? []) {
        const value = String(row.punch_time ?? "").trim();
        if (value && Number.isFinite(Date.parse(value))) punchTimeSet.add(value);
      }
    }
  }

  // Fallback: attendance_daily may have in_time even when enrolment lookup misses.
  const dailyRes = person.profileType === "employee"
    ? await supabaseAdmin
        .from("attendance_daily")
        .select("in_time, out_time")
        .eq("company_id", params.companyId)
        .eq("punch_date", businessDate)
        .eq("employee_id", person.profileId)
        .limit(5)
    : person.profileType === "contractor"
      ? await supabaseAdmin
          .from("attendance_daily")
          .select("in_time, out_time")
          .eq("company_id", params.companyId)
          .eq("punch_date", businessDate)
          .eq("contractor_id", person.profileId)
          .limit(5)
      : await supabaseAdmin
          .from("attendance_daily")
          .select("in_time, out_time")
          .eq("company_id", params.companyId)
          .eq("punch_date", businessDate)
          .or(`contractor_id.eq.${person.profileId},employee_id.eq.${person.profileId}`)
          .limit(5);
  if (!dailyRes.error) {
    for (const row of dailyRes.data ?? []) {
      for (const value of [row.in_time, row.out_time]) {
        const punch = String(value ?? "").trim();
        if (punch && Number.isFinite(Date.parse(punch))) punchTimeSet.add(punch);
      }
    }
  }
  const punchTimes = Array.from(punchTimeSet).sort((a, b) => Date.parse(a) - Date.parse(b));

  const samples: DiagnosticSample[] = [];
  const sampleSelect = "lat, lng, outside_zone, distance_m, server_received_at, enrolment_id, profile_id, profile_type";

  const [byProfile, byEnrolment] = await Promise.all([
    supabaseAdmin
      .from("attendance_location_samples")
      .select(sampleSelect)
      .eq("company_id", params.companyId)
      .eq("profile_id", person.profileId)
      .gte("server_received_at", bounds.startIso)
      .lt("server_received_at", bounds.endIso)
      .order("server_received_at", { ascending: true })
      .limit(200),
    enrolmentIds.length
      ? supabaseAdmin
          .from("attendance_location_samples")
          .select(sampleSelect)
          .eq("company_id", params.companyId)
          .in("enrolment_id", enrolmentIds)
          .gte("server_received_at", bounds.startIso)
          .lt("server_received_at", bounds.endIso)
          .order("server_received_at", { ascending: true })
          .limit(200)
      : Promise.resolve({ data: [], error: null })
  ]);

  const seenSample = new Set<string>();
  for (const row of [...(byProfile.data ?? []), ...(byEnrolment.data ?? [])]) {
    const key = `${row.server_received_at}:${row.enrolment_id ?? ""}:${row.lat ?? ""}:${row.lng ?? ""}`;
    if (seenSample.has(key)) continue;
    seenSample.add(key);
    samples.push({
      lat: row.lat == null ? null : Number(row.lat),
      lng: row.lng == null ? null : Number(row.lng),
      outsideZone: row.outside_zone == null ? null : Boolean(row.outside_zone),
      distanceM: row.distance_m == null ? null : Number(row.distance_m),
      serverReceivedAt: String(row.server_received_at),
      enrolmentId: row.enrolment_id == null ? null : String(row.enrolment_id)
    });
  }
  samples.sort((a, b) => Date.parse(a.serverReceivedAt) - Date.parse(b.serverReceivedAt));

  let openOutsideFlagCount = 0;
  if (enrolmentIds.length || person.profileId) {
    let flagQuery = supabaseAdmin
      .from("attendance_integrity_flags")
      .select("id", { count: "exact", head: true })
      .eq("company_id", params.companyId)
      .eq("punch_date", businessDate)
      .in("flag_type", ["outside_geofence_gt_2h", "outside_geofence_punch", "outside_station_over_limit"])
      .in("status", ["open", "pending"]);
    if (enrolmentIds.length) {
      flagQuery = flagQuery.in("enrolment_id", enrolmentIds);
    } else {
      flagQuery = flagQuery.eq("profile_id", person.profileId);
    }
    const flagsRes = await flagQuery;
    if (!flagsRes.error) openOutsideFlagCount = Number(flagsRes.count ?? 0);
  }

  const result = evaluateLocationTraceDiagnostics({
    businessDate,
    includeWithoutPunch: params.includeWithoutPunch,
    featureEnabled: params.featureEnabled,
    companyOutsideTrackingEnabled,
    person,
    stationTrackingEnabled,
    enrolmentIds,
    punchTimes,
    samples,
    openOutsideFlagCount
  });

  return { person, result, error: null };
}
