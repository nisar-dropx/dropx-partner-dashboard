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
      .select("id, station_name, station_code")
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
  searchParams?: { date?: string; station?: string; error?: string; notice?: string };
}) {
  const authorization = await getAuthorization();
  if (!authorization) redirect("/login");
  const companyId = requireCompanyId(authorization);

  if (!hasPermission(authorization, "location_integrity", "view")) {
    redirect("/unauthorized?page=location_integrity&action=view");
  }

  const canEdit = hasPermission(authorization, "location_integrity", "edit");
  const selectedDate = searchParams?.date || todayIST();
  const selectedStation = searchParams?.station || "";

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
      .select("id, station_name, station_code")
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
                When enabled, this dashboard shows employees who are outside the station geofence
                beyond the configured allowance. Operates silently — no notifications are sent to
                employees. The data comes from the same GPS heartbeats used by Attendance Integrity.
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
                  : " Toggle each station individually. Only stations with tracking ON will appear in the dashboard above."}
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
                    <th>Location tracking</th>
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
