import "server-only";

import { AppShell } from "@/components/app-shell";
import { PageHead } from "@/components/page-head";
import { ReportTable } from "@/components/report-table";
import { StatusPill } from "@/components/status-pill";
import { SubmitButton } from "@/components/submit-button";
import { SearchableSelect } from "@/components/searchable-select";
import { getAuthorization, hasPermission } from "@/lib/authorization";
import { requireCompanyId } from "@/lib/company-scope";
import { isSupabaseAdminConfigured, supabaseAdmin } from "@/lib/supabase-admin";
import { redirect } from "next/navigation";
import { saveLocationIntegrityEnabled, saveStationLocationTracking } from "./actions";
import { loadCompanyStationAttendanceSettings } from "@/lib/biometric/station-attendance-settings";
import {
  loadLocationTraceDiagnostics,
  searchLocationTracePeople
} from "@/lib/ops-pulse/location-trace-diagnostics-load";
import { isValidBusinessDate } from "@/lib/ops-pulse/location-trace-diagnostics";

export const dynamic = "force-dynamic";

// ── helpers ──────────────────────────────────────────────────────────────────

function todayIST() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
}

function mapsUrl(lat: number, lng: number) {
  return `https://www.google.com/maps?q=${encodeURIComponent(`${lat},${lng}`)}`;
}

function formatDuration(ms: number) {
  const totalMins = Math.round(ms / 60000);
  if (totalMins < 60) return `${totalMins} min`;
  const h = Math.floor(totalMins / 60);
  const m = totalMins % 60;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

function asNumber(v: unknown) {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

// ── types ─────────────────────────────────────────────────────────────────────

type FlagRow = {
  id: string;
  enrolment_id: string;
  profile_type: string | null;
  profile_id: string | null;
  punch_date: string;
  flag_type: string;
  severity: string;
  message: string;
  status: string;
  created_at: string;
  details: Record<string, unknown> | null;
  location_id: string | null;
};

type SampleRow = {
  enrolment_id: string;
  lat: number;
  lng: number;
  outside_zone: boolean;
  distance_m: number | null;
  server_received_at: string;
};

type StationRow = {
  latitude: number | null; longitude: number | null; geofence_radius_m: number | null;
  id: string;
  station_name: string | null;
  station_code: string | null;
};

type EmployeeName = { enrolment_id: string; name: string; station: string | null };

// ── data loading ──────────────────────────────────────────────────────────────

async function loadEmployeeNames(
  companyId: string,
  profileIds: Array<{ id: string | null; type: string | null; enrolmentId: string }>
): Promise<Map<string, EmployeeName>> {
  const result = new Map<string, EmployeeName>();
  if (!supabaseAdmin || !profileIds.length) return result;

  const empIds = [...new Set(profileIds.filter((r) => r.type === "employee" && r.id).map((r) => r.id as string))];
  const wfIds = [...new Set(profileIds.filter((r) => r.type === "field_executive" && r.id).map((r) => r.id as string))];

  const [empRes, wfRes] = await Promise.all([
    empIds.length
      ? supabaseAdmin
          .from("employees")
          .select("id, full_name, employee_code, location_id")
          .eq("company_id", companyId)
          .in("id", empIds)
      : Promise.resolve({ data: [], error: null }),
    wfIds.length
      ? supabaseAdmin
          .from("workforce")
          .select("id, full_name, dropx_id, location_id")
          .eq("company_id", companyId)
          .in("id", wfIds)
      : Promise.resolve({ data: [], error: null })
  ]);

  const locationIds = new Set<string>();
  for (const r of empRes.data ?? []) {
    if (r.location_id) locationIds.add(String(r.location_id));
  }
  for (const r of wfRes.data ?? []) {
    if (r.location_id) locationIds.add(String(r.location_id));
  }

  const stationNames = new Map<string, string>();
  if (locationIds.size) {
    const stationsRes = await supabaseAdmin
      .from("stations")
      .select("id, station_name, station_code, latitude, longitude, geofence_radius_m")
      .in("id", Array.from(locationIds));
    for (const s of (stationsRes.data ?? []) as StationRow[]) {
      stationNames.set(String(s.id), s.station_name || s.station_code || "");
    }
  }

  const empById = new Map((empRes.data ?? []).map((r) => [String(r.id), r]));
  const wfById = new Map((wfRes.data ?? []).map((r) => [String(r.id), r]));

  for (const p of profileIds) {
    const enrolId = p.enrolmentId;
    if (p.type === "employee" && p.id) {
      const emp = empById.get(p.id);
      if (emp) {
        result.set(enrolId, {
          enrolment_id: enrolId,
          name: String(emp.full_name || enrolId),
          station: emp.location_id ? (stationNames.get(String(emp.location_id)) ?? null) : null
        });
      }
    } else if (p.type === "field_executive" && p.id) {
      const wf = wfById.get(p.id);
      if (wf) {
        result.set(enrolId, {
          enrolment_id: enrolId,
          name: String(wf.full_name || enrolId),
          station: wf.location_id ? (stationNames.get(String(wf.location_id)) ?? null) : null
        });
      }
    }
    if (!result.has(enrolId)) {
      result.set(enrolId, { enrolment_id: enrolId, name: enrolId, station: null });
    }
  }

  return result;
}

// ── page ──────────────────────────────────────────────────────────────────────

export default async function LocationIntegrityPage({
  searchParams
}: {
  searchParams?: {
    date?: string;
    station?: string;
    error?: string;
    notice?: string;
    diag_person?: string;
    diag_q?: string;
    diag_override?: string;
    diag?: string;
  };
}) {
  const authorization = await getAuthorization();
  if (!authorization) redirect("/login");
  const companyId = requireCompanyId(authorization);

  if (!hasPermission(authorization, "location_integrity", "view")) {
    redirect("/unauthorized?page=location_integrity&action=view");
  }

  const canEdit = hasPermission(authorization, "location_integrity", "edit");
  const rawDate = String(searchParams?.date ?? "").trim();
  const selectedDate = isValidBusinessDate(rawDate) ? rawDate : todayIST();
  const selectedStation = searchParams?.station || "";
  const diagPersonKey = String(searchParams?.diag_person ?? "").trim();
  const diagQuery = String(searchParams?.diag_q ?? "").trim();
  // Default ON so No Trace people can be diagnosed without punch-in.
  // Explicit diag_override=0 turns the orphan-sample override off.
  const overrideRaw = searchParams?.diag_override;
  const overrideValues = (Array.isArray(overrideRaw) ? overrideRaw : overrideRaw ? [overrideRaw] : [])
    .flatMap((value) => String(value).split(","))
    .map((value) => value.trim())
    .filter(Boolean);
  const diagOverride = overrideValues.length === 0
    ? true
    : overrideValues.some((value) => value === "1" || value.toLowerCase() === "true");
  const diagOpen = searchParams?.diag === "1" || Boolean(diagPersonKey) || Boolean(diagQuery) || overrideValues.length > 0;

  let loadError = "";
  let featureEnabled = false;
  let flags: FlagRow[] = [];
  let latestSamples = new Map<string, SampleRow>();
  let employeeNames = new Map<string, EmployeeName>();
  let allStations: StationRow[] = [];
  let stationTrackingRows: Awaited<ReturnType<typeof loadCompanyStationAttendanceSettings>>["rows"] = [];
  let stationTrackingSetupPending = false;

  if (!isSupabaseAdminConfigured || !supabaseAdmin) {
    loadError = "Supabase service role key is not configured.";
  } else {
    const settingsRes = await supabaseAdmin
      .from("hr_company_settings")
      .select("location_integrity_enabled")
      .eq("company_id", companyId)
      .maybeSingle();

    if (settingsRes.error && /column.*does not exist|schema cache/i.test(settingsRes.error.message)) {
      loadError = "Run the location_integrity migration in Supabase before using this page.";
    } else if (settingsRes.error) {
      loadError = settingsRes.error.message;
    } else {
      featureEnabled = settingsRes.data?.location_integrity_enabled === true;
    }

    const stationsRes = await supabaseAdmin
      .from("stations")
      .select("id, station_name, station_code, latitude, longitude, geofence_radius_m")
      .eq("company_id", companyId)
      .order("station_name");
    allStations = (stationsRes.data ?? []) as StationRow[];

    if (canEdit) {
      const stationSettings = await loadCompanyStationAttendanceSettings(companyId);
      stationTrackingRows = stationSettings.rows;
      stationTrackingSetupPending = stationSettings.setupPending;
    }

    if (featureEnabled && !loadError) {
      let flagQuery = supabaseAdmin
        .from("attendance_integrity_flags")
        .select("id, enrolment_id, profile_type, profile_id, punch_date, flag_type, severity, message, status, created_at, details, location_id")
        .eq("company_id", companyId)
        .eq("punch_date", selectedDate)
        .in("flag_type", ["outside_geofence_gt_2h", "outside_geofence_punch", "outside_station_over_limit"])
        .order("created_at", { ascending: false })
        .limit(300);

      if (selectedStation) {
        // Filter by exact station ID. If the param doesn't match any known station,
        // force a no-match condition rather than silently showing all stations.
        const matchStation = allStations.find((s) => s.id === selectedStation);
        if (matchStation) {
          flagQuery = flagQuery.eq("location_id", matchStation.id);
        } else {
          // Unknown station param — return empty rather than leaking all data.
          flagQuery = flagQuery.eq("location_id", "00000000-0000-0000-0000-000000000000");
        }
      }

      const flagsRes = await flagQuery;
      if (flagsRes.error) {
        loadError = /does not exist|schema cache/i.test(flagsRes.error.message)
          ? "Run scripts/attendance_gps_integrity_v1.sql in Supabase first."
          : flagsRes.error.message;
      } else {
        flags = (flagsRes.data ?? []) as FlagRow[];

        // Load latest location sample for each unique enrolment to show last known coords.
        const enrolments = Array.from(new Set(flags.map((f) => f.enrolment_id)));
        if (enrolments.length) {
          const samplesRes = await supabaseAdmin
            .from("attendance_location_samples")
            .select("enrolment_id, lat, lng, outside_zone, distance_m, server_received_at")
            .eq("company_id", companyId)
            .in("enrolment_id", enrolments)
            .gte(
              "server_received_at",
              new Date(new Date(selectedDate + "T00:00:00+05:30").getTime()).toISOString()
            )
            .order("server_received_at", { ascending: false });

          if (!samplesRes.error) {
            for (const s of samplesRes.data ?? []) {
              const row = s as SampleRow;
              if (!latestSamples.has(row.enrolment_id)) {
                latestSamples.set(row.enrolment_id, row);
              }
            }
          }
        }

        // Resolve display names
        const profileRefs = flags.map((f) => ({
          id: f.profile_id,
          type: f.profile_type,
          enrolmentId: f.enrolment_id
        }));
        employeeNames = await loadEmployeeNames(companyId, profileRefs);
      }
    }
  }

  // Deduplicate flags: show only the worst flag per enrolment (outside_geofence_gt_2h beats punch).
  const continuousFlag = new Set(["outside_geofence_gt_2h", "outside_station_over_limit"]);
  const deduped = new Map<string, FlagRow>();
  for (const f of flags) {
    const existing = deduped.get(f.enrolment_id);
    if (!existing || continuousFlag.has(f.flag_type)) {
      deduped.set(f.enrolment_id, f);
    }
  }
  const displayRows = Array.from(deduped.values());

  const stationOptions = [
    { value: "", label: "All stations" },
    ...allStations.map((s) => ({ value: s.id, label: s.station_name || s.station_code || s.id }))
  ];

  const diagPeopleOptions = !loadError
    ? await searchLocationTracePeople(companyId, diagQuery, diagPersonKey)
    : [];
  const effectiveDiagPerson = diagPersonKey
    || (diagPeopleOptions.length === 1 ? diagPeopleOptions[0].value : "");
  const diagLoad = effectiveDiagPerson && !loadError
    ? await loadLocationTraceDiagnostics({
        companyId,
        businessDate: selectedDate,
        personKey: effectiveDiagPerson,
        includeWithoutPunch: diagOverride,
        featureEnabled
      })
    : null;

  return (
    <AppShell active="onboard" pageCode="location_integrity">
      <PageHead
        title="Location Integrity"
        subtitle="Visibility dashboard: employees outside station premises beyond the threshold. HR / leadership only. Operates silently — no employee notifications."
      />

      {searchParams?.error ? (
        <div className="panel">
          <p style={{ color: "var(--danger, #b42318)" }}>{searchParams.error}</p>
        </div>
      ) : null}
      {searchParams?.notice ? (
        <div className="panel">
          <p>{searchParams.notice}</p>
        </div>
      ) : null}
      {loadError ? (
        <div className="panel">
          <p className="subtle">{loadError}</p>
        </div>
      ) : null}

      {/* ── Feature toggle ──────────────────────────────────────────────── */}
      {!loadError ? (
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>Location Integrity monitoring</h2>
              <p className="subtle">
                Review cumulative time outside in <a href="https://people.dropxlogistics.com/attendance/location-compliance">People · Location trace</a>.
                Over 30 minutes per workday is marked for review. No employee alerts or automatic attendance changes.
              </p>
            </div>
          </div>
          <form action={saveLocationIntegrityEnabled} className="form-grid two">
            <label>
              Monitoring status
              <SearchableSelect
                name="location_integrity_enabled"
                options={[
                  { value: "true", label: "Enabled" },
                  { value: "false", label: "Disabled" }
                ]}
                defaultValue={String(featureEnabled)}
                placeholder="Select"
                required
                disabled={!canEdit}
              />
              <span className="subtle">Default: Disabled. Only HR / designated leadership can change this.</span>
            </label>
            <div className="form-actions align-right" style={{ alignSelf: "flex-end" }}>
              <SubmitButton disabled={!canEdit} disabledText="View only">
                Save
              </SubmitButton>
            </div>
          </form>

        </section>
      ) : null}

      {/* ── Trace diagnostics ─────────────────────────────────────────── */}
      {!loadError ? (
        <details className="panel" open={diagOpen}>
          <summary style={{ cursor: "pointer", listStyle: "none" }}>
            <div className="panel-head" style={{ marginBottom: 0 }}>
              <div>
                <h2>Trace diagnostics (why no GPS?)</h2>
                <p className="subtle">
                  Optional check for a person and date. Explains why Location Trace shows No Trace.
                  Read-only — does not change live heartbeat rules or notify employees.
                </p>
              </div>
            </div>
          </summary>
          <div style={{ paddingTop: 12 }}>
            <form method="GET" className="form-grid two">
              <input type="hidden" name="diag" value="1" />
              {selectedStation ? <input type="hidden" name="station" value={selectedStation} /> : null}
              <label>
                Date
                <input className="field" type="date" name="date" defaultValue={selectedDate} />
              </label>
              <label>
                Search name / code
                <input
                  className="field"
                  name="diag_q"
                  defaultValue={diagQuery}
                  placeholder="Type at least 2 characters, then Check trace"
                />
              </label>
              <label>
                Person
                <SearchableSelect
                  name="diag_person"
                  options={diagPeopleOptions}
                  defaultValue={effectiveDiagPerson}
                  placeholder={diagPeopleOptions.length ? "Select person" : "Search first, then select"}
                  allowClear
                />
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 24 }}>
                <input type="hidden" name="diag_override" value="0" />
                <input
                  type="checkbox"
                  name="diag_override"
                  value="1"
                  defaultChecked={diagOverride}
                />
                <span>
                  Include samples without punch-in
                  <span className="subtle" style={{ display: "block" }}>
                    Default on — inspect orphan GPS samples even when no punches were marked.
                  </span>
                </span>
              </label>
              <div className="form-actions span-2 align-right">
                <button className="button" type="submit">
                  Check trace
                </button>
              </div>
            </form>

            {diagLoad?.error ? (
              <p className="subtle" style={{ marginTop: 12, color: "var(--danger, #b42318)" }}>
                {diagLoad.error}
              </p>
            ) : null}

            {diagLoad?.result ? (
              <div style={{ marginTop: 16 }}>
                <div
                  className="panel"
                  style={{
                    marginBottom: 12,
                    borderColor: diagLoad.result.rootCause ? "var(--warn, #b54708)" : "var(--success, #027a48)"
                  }}
                >
                  <strong>{diagLoad.result.summary}</strong>
                  {diagLoad.result.rootCause ? (
                    <p className="subtle" style={{ marginTop: 6 }}>
                      Root cause: {diagLoad.result.rootCause.message}
                    </p>
                  ) : (
                    <p className="subtle" style={{ marginTop: 6 }}>
                      GPS samples are present for this person and date.
                    </p>
                  )}
                  {diagLoad.result.samplesHiddenReason ? (
                    <p className="subtle" style={{ marginTop: 6 }}>
                      {diagLoad.result.samplesHiddenReason}
                    </p>
                  ) : null}
                </div>

                <div className="table-wrap">
                  <ReportTable className="data-table">
                    <thead>
                      <tr>
                        <th>Check</th>
                        <th>Status</th>
                        <th>Detail</th>
                      </tr>
                    </thead>
                    <tbody>
                      {diagLoad.result.checks.map((check) => (
                        <tr key={check.code}>
                          <td><strong>{check.label}</strong></td>
                          <td><StatusPill status={check.status} /></td>
                          <td>{check.detail}</td>
                        </tr>
                      ))}
                    </tbody>
                  </ReportTable>
                </div>

                {diagLoad.result.samplesVisible.length ? (
                  <div style={{ marginTop: 16 }}>
                    <h3 style={{ marginBottom: 8 }}>GPS samples ({diagLoad.result.samplesVisible.length})</h3>
                    <div className="table-wrap">
                      <ReportTable className="data-table">
                        <thead>
                          <tr>
                            <th>Time</th>
                            <th>Location</th>
                            <th>Outside</th>
                            <th>Distance</th>
                          </tr>
                        </thead>
                        <tbody>
                          {diagLoad.result.samplesVisible.map((sample, index) => {
                            const lat = sample.lat;
                            const lng = sample.lng;
                            return (
                              <tr key={`${sample.serverReceivedAt}-${index}`}>
                                <td>{new Date(sample.serverReceivedAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}</td>
                                <td>
                                  {lat != null && lng != null ? (
                                    <div>
                                      <div className="subtle">{lat.toFixed(5)}, {lng.toFixed(5)}</div>
                                      <a href={mapsUrl(lat, lng)} target="_blank" rel="noreferrer">Open map</a>
                                    </div>
                                  ) : (
                                    <span className="subtle">—</span>
                                  )}
                                </td>
                                <td>{sample.outsideZone == null ? "—" : sample.outsideZone ? "Yes" : "No"}</td>
                                <td>{sample.distanceM != null ? `${Math.round(sample.distanceM)}m` : "—"}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </ReportTable>
                    </div>
                  </div>
                ) : effectiveDiagPerson ? (
                  <p className="subtle" style={{ marginTop: 12 }}>
                    No GPS samples to display for this selection.
                  </p>
                ) : null}
              </div>
            ) : diagOpen && !effectiveDiagPerson ? (
              <p className="subtle" style={{ marginTop: 12 }}>
                Search for a person, select them, then click Check trace.
              </p>
            ) : null}
          </div>
        </details>
      ) : null}

      {/* ── Per-station tracking toggles ───────────────────────────────── */}
      {!loadError && canEdit ? (
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>Per-station location tracking</h2>
              <p className="subtle">
                Location tracking must be enabled per station for GPS heartbeats to be recorded.
                {stationTrackingSetupPending
                  ? " Run attendance_gps_integrity_v1.sql in Supabase to activate this feature."
                  : " Active enables mobile readings during duty. A valid station pin and radius are required."}
              </p>
            </div>
          </div>
          {stationTrackingSetupPending ? (
            <p className="subtle">Setup pending — run the GPS integrity migration first.</p>
          ) : stationTrackingRows.length === 0 ? (
            <p className="subtle">No active stations found.</p>
          ) : (
            <div className="table-wrap">
              <ReportTable className="data-table">
                <thead>
                  <tr>
                    <th>Station</th>
                    <th>Code</th>
                    <th>City</th>
                    <th>Location tracking</th><th>Boundary</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {stationTrackingRows.map((s) => (
                    <tr key={s.locationId}>
                      <td><strong>{s.stationName ?? s.stationCode}</strong></td>
                      <td>{s.stationCode}</td>
                      <td>{s.city ?? <span className="subtle">—</span>}</td>
                      <td>
                        <StatusPill status={s.locationTrackingEnabled ? "active" : "inactive"} />
                      </td>
                      <td>{(() => {
                        const pin = allStations.find(row=>row.id===s.locationId);
                        return pin && Number(pin.latitude) && Number(pin.longitude) && Number(pin.geofence_radius_m)>0 ?
                          String(pin.geofence_radius_m)+" m" : <strong style={{color:"#a44c06"}}>Check pin / radius</strong>;
                      })()}</td>
                      <td>
                        <form action={saveStationLocationTracking}>
                          <input type="hidden" name="station_id" value={s.locationId} />
                          <input type="hidden" name="tracking_enabled" value={s.locationTrackingEnabled ? "false" : "true"} />
                          <input type="hidden" name="return_path" value="/attendance/location-integrity" />
                          <SubmitButton className={s.locationTrackingEnabled ? "button secondary" : "button"}>
                            {s.locationTrackingEnabled ? "Turn off" : "Turn on"}
                          </SubmitButton>
                        </form>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </ReportTable>
            </div>
          )}
        </section>
      ) : null}

      {/* ── Dashboard ───────────────────────────────────────────────────── */}
      {featureEnabled && !loadError ? (
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>Outside premises — {selectedDate}</h2>
              <p className="subtle">
                Employees flagged as outside the station geofence for more than the allowed duration.
                One row per employee. Use date and station filters to narrow the view.
              </p>
            </div>
          </div>

          {/* Filters */}
          <form method="GET" className="form-grid two" style={{ marginBottom: 16 }}>
            <label>
              Date
              <input
                className="field"
                type="date"
                name="date"
                defaultValue={selectedDate}
              />
            </label>
            <label>
              Station
              <SearchableSelect
                name="station"
                options={stationOptions}
                defaultValue={selectedStation}
                placeholder="All stations"
              />
            </label>
            <div className="form-actions span-2 align-right">
              <button className="button secondary" type="submit">
                Apply filters
              </button>
            </div>
          </form>

          <div className="table-wrap">
            <ReportTable className="data-table">
              <thead>
                <tr>
                  <th>Employee</th>
                  <th>Station</th>
                  <th>Flag type</th>
                  <th>Severity</th>
                  <th>Last known location</th>
                  <th>Distance from station</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {displayRows.length ? (
                  displayRows.map((row) => {
                    const emp = employeeNames.get(row.enrolment_id);
                    const sample = latestSamples.get(row.enrolment_id);
                    const details = row.details ?? {};
                    const detailLat = asNumber(details.lat);
                    const detailLng = asNumber(details.lng);
                    const distanceM = asNumber(details.distanceM) ?? asNumber(sample?.distance_m);
                    const outsideMs = asNumber(details.outsideMs);
                    const lat = asNumber(sample?.lat) ?? detailLat;
                    const lng = asNumber(sample?.lng) ?? detailLng;

                    return (
                      <tr key={row.id}>
                        <td>
                          <strong>{emp?.name ?? row.enrolment_id}</strong>
                          <div className="subtle">{row.enrolment_id}</div>
                        </td>
                        <td>
                          {emp?.station ? (
                            <span>{emp.station}</span>
                          ) : (
                            <span className="subtle">—</span>
                          )}
                        </td>
                        <td>
                          <span>
                            {row.flag_type === "outside_geofence_gt_2h" || row.flag_type === "outside_station_over_limit"
                              ? "Outside > allowance"
                              : "Outside at punch"}
                          </span>
                        </td>
                        <td>
                          <StatusPill status={row.severity} />
                        </td>
                        <td>
                          {lat != null && lng != null ? (
                            <div>
                              <div className="subtle">
                                {lat.toFixed(5)}, {lng.toFixed(5)}
                              </div>
                              <a href={mapsUrl(lat, lng)} target="_blank" rel="noreferrer">
                                Open map
                              </a>
                            </div>
                          ) : (
                            <span className="subtle">No GPS sample</span>
                          )}
                        </td>
                        <td>
                          {distanceM != null ? (
                            <span>{Math.round(distanceM)}m away</span>
                          ) : (
                            <span className="subtle">—</span>
                          )}
                          {outsideMs != null ? (
                            <div className="subtle">{formatDuration(outsideMs)} at flag time</div>
                          ) : null}
                        </td>
                        <td>
                          <StatusPill status={row.status} />
                        </td>
                      </tr>
                    );
                  })
                ) : (
                  <tr>
                    <td colSpan={7} className="empty-cell">
                      {flags.length === 0
                        ? `No outside-geofence flags for ${selectedDate}${selectedStation ? " at the selected station" : ""}.`
                        : "No data to display."}
                    </td>
                  </tr>
                )}
              </tbody>
            </ReportTable>
          </div>

          <p className="subtle" style={{ marginTop: 10 }}>
            Showing {displayRows.length} employee{displayRows.length !== 1 ? "s" : ""} outside premises on {selectedDate}.
            Data updates as GPS heartbeats arrive from the DropX One app.
          </p>
        </section>
      ) : null}

      {/* Show a nudge when feature is off */}
      {!featureEnabled && !loadError ? (
        <div className="panel">
          <p className="subtle">
            Location Integrity monitoring is currently <strong>disabled</strong>.
            {canEdit
              ? " Enable it above to start seeing which employees are outside station premises."
              : " Contact HR to enable it."}
          </p>
        </div>
      ) : null}
    </AppShell>
  );
}
