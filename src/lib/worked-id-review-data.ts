import "server-only";
import { stationAttendanceLinks } from "./linked-station-attendance";
import { indexPayoutNilMaps } from "./workforce-payout-nil-map";
import {workedIdPaymentLocks,workedIdLockOn} from './worked-id-locks';
import { dailyUsageDates, dailyUsageShares } from "./daily-id-usage";
import { loadPeopleOperationalHierarchy } from "./people-operational-hierarchy";
import { nlPeopleClusters } from "./ops-pulse/nl-loss-clusters";
import { supabaseAdmin } from "./supabase-admin";
import { readAllRows } from "./supabase-pagination";
import { readWorkedIdRows, workedIdReadBatches } from "./worked-id-read";
import {
  workedIdCounts,
  workedIdMetrics,
  workedIdKey,
  workedIdDeliveryRoles,
  hasWorkedIdFixedSalary,
  workedIdSalaryCodes,
} from "./worked-id-review";
import { workedIdTrainingRouting } from "./worked-id-training-routing";
import { workedIdPayoutStatus } from "./worked-id-payout-status";
import { unpunchedDeliveryDays } from "./worked-id-delivery-gap";
import { workedIdReportDates, missingWorkedIdHistoryDays, workedIdHistoryKey, workedIdRowVisible, workedIdReviewByDay, workedIdAllocationState } from "./worked-id-history";
import { compareBulkAttendancePeriod } from "./worked-id-bulk-period";
import { todayKolkata } from "./ops-pulse/cod";
import {
  normalizePayoutIdentity,
  resolveShipmentPayoutMapping,
} from "./workforce-payout-population";
export async function loadWorkedIdReview(
  company: string,
  stationIds: string[],
  from: string,
  to: string,
  viewerId: string,
  evidenceWorker?: string,
  dailyUsage = false,
  deliveriesWithoutPunch = false,
  lowDelivery = false,
  includeSources = false,
) {
  if (!supabaseAdmin) throw Error("Database is unavailable.");
  const db = supabaseAdmin;
  const st = await db
    .from("stations")
    .select("id,station_code,station_name,region")
    .eq("company_id", company)
    .in("id", stationIds);
  if (st.error || st.data.length !== stationIds.length)
    throw Error("Location unavailable.");
  const hierarchy = await loadPeopleOperationalHierarchy(company, stationIds);
  if (hierarchy.error)
    throw Error("Current People ownership unavailable. Please retry.");
  const owners = nlPeopleClusters(st.data, hierarchy.byLocation);
  const selectedStations = new Map(
    st.data.map((s) => [s.id, { ...s, ...owners.byStation.get(s.id)! }]),
  );
  const selectedCodes = st.data.map((s) => s.station_code);
  const bulkResult = await readAllRows(
    db
      .from("workforce_reviewed_attendance_values")
      .select(
        "id,workforce_id,station_id,effective_from,effective_to,attendance_basis,quantity,original_quantity,source_type,source_batch_id,source_row_id,updated_at",
      )
      .eq("company_id", company)
      .in("station_id", stationIds)
      .lte("effective_from", to)
      .gte("effective_to", from)
      .order("id"),
  );
  if (bulkResult.error) throw Error(bulkResult.error.message);
  const bulkInputs = bulkResult.data || [];
  // Compare the entire uploaded period, even when it crosses the selected month.
  const evidenceFrom = [
    from,
    ...bulkInputs.map((p) => p.effective_from),
  ].sort()[0];
  const evidenceTo = [to, ...bulkInputs.map((p) => p.effective_to)]
    .sort()
    .at(-1)!;
  const snapshotPromise = (async () => {
    const result = await db.rpc("worked_id_read_snapshot", {p_company: company, p_from: evidenceFrom, p_to: evidenceTo, p_stations: stationIds});
    if (result.error || !result.data) throw Error("Monthly evidence could not be loaded. Please retry.");
    return result.data as {mappings:any[];punches:any[];shipments:any[]};
  })();
  const results = await Promise.all([
    readWorkedIdRows(() =>
      db
        .from("workforce")
        .select(
          "id,source_profile_id,full_name,dropx_id,created_at,date_of_join,last_working_date,designation,location_id,designations(code,name)",
        )
        .eq("company_id", company)
        .order("id"),
    ),
    snapshotPromise.then(data=>({data:data.mappings,error:null})),
    snapshotPromise.then(data=>({data:data.punches.filter(p=>stationIds.includes(p.location_id)),error:null})),
    snapshotPromise.then(data=>({data:data.shipments.filter(s=>selectedCodes.includes(s.station_code)),error:null})),
    readAllRows(
      db
        .from("workforce_worked_id_reviews")
        .select("*,workforce_worked_id_shares(*)")
        .eq("company_id", company)
        .in("station_id", stationIds)
        .gte("work_date", from)
        .lte("work_date", to)
        .order("id"),
    ),
    readAllRows(
      db
        .from("workforce_payment_allocations")
        .select(
          "workforce_id,station_id,effective_from,effective_to,payment_values,payment_components,payment_methods:payment_methods!workforce_payment_allocations_method_company_fk(name)",
        )
        .eq("company_id", company)
        .in("station_id", stationIds)
        .in("status", ["active", "closed"])
        .lte("effective_from", evidenceTo)
        .or(`effective_to.is.null,effective_to.gte.${evidenceFrom}`)
        .order("id"),
    ),
    readAllRows(
      db
        .from("stations")
        .select("id,station_code,provider_id,parent_station_id,is_active,location_models(code)")
        .eq("company_id", company)
        .order("id"),
    ),
    readAllRows(db.from("provider_member_nil_maps")
      .select("provider_id,station_id,provider_member_id,effective_from,effective_to")
      .eq("company_id",company).in("station_id",stationIds)
      .lte("effective_from",evidenceTo).or(`effective_to.is.null,effective_to.gte.${evidenceFrom}`).order("id")),
    db.rpc("worked_id_station_checks",{p_company:company,p_from:from,p_to:to,p_stations:stationIds}),
  ]);
  for (const r of results) if (r.error) throw Error(r.error.message);
  const [
    workers,
    mappings,
    punches,
    shipments,
    reviews,
    allocations,
    stations,
    nilPeriods,
    stationChecks,
  ] = results.map((r) => r.data ?? []) as any[][];
  if (!Array.isArray(results.at(-1)?.data)) throw Error("Unable to verify cross-station attendance.");
  const stationCheckByDay = new Map(stationChecks.map(c=>[workedIdHistoryKey(c.station_id,c.worker,c.day),c]));
  const crossDays = new Set(stationChecks.map(c=>workedIdKey(c.worker,c.day)));
  const first = (x: any) => (Array.isArray(x) ? x[0] : x);
  const wm = new Map<string, any>();
  for (const w of workers)
    for (const id of [w.id, w.source_profile_id].filter(Boolean)) wm.set(id, w);
  const stationCodes = new Map(stations.map((s) => [s.id, s.station_code]));
  const links = stationAttendanceLinks(stations);
  const stationByCode = new Map(stations.map(s=>[s.station_code,s]));
  const isNil = indexPayoutNilMaps(nilPeriods);
  const isNilReport = (s:any) => {
    const st = stationByCode.get(s.station_code);
    return !!st && isNil(st.id,st.provider_id,String(s.provider_employee_id || ""),s.work_date);
  };
  const active = (m: any, d: string) =>
    m.effective_from <= d && (!m.effective_to || m.effective_to >= d);
  const mids = mappings.map((m) => ({
    id: m.id,
    workforceId:
      wm.get(
        m.workforce_id ||
          m.contractor_id ||
          m.employee_id ||
          m.field_executive_id,
      )?.id || "",
    stationCode: stationCodes.get(m.station_id) || "",
    providerIdentity: `${first(m.providers)?.code} ${first(m.providers)?.name}`,
    providerMemberId: m.provider_member_id,
    effectiveFrom: m.effective_from,
    effectiveTo: m.effective_to,
    paymentMethodId: "",
  }));
  const byId = new Map<string, typeof mids>();
  for (const m of mids) {
    let k = normalizePayoutIdentity(m.providerMemberId);
    byId.set(k, [...(byId.get(k) || []), m]);
  }
  const resolveUncached = (s: any) => {
    // Ownership is dated and client-specific, just like the database guard.
    // A matching local row must not hide a second owner at a different station.
    const matches = (byId.get(normalizePayoutIdentity(s.provider_employee_id)) || []).filter(m =>
      String(m.providerMemberId).trim().toUpperCase() === String(s.provider_employee_id).trim().toUpperCase()
      && m.providerIdentity.toUpperCase().includes(String(s.client).toUpperCase()));
    if (!s.client || !normalizePayoutIdentity(s.provider_employee_id)) {
      return {kind:"unmapped" as const,workforceId:"",matches:[]};
    }
    const resolution = resolveShipmentPayoutMapping(s,matches.map(m=>({...m,stationCode:""})));
    const ids = new Set(resolution.matches.map(m=>m.id));
    return {...resolution,matches:matches.filter(m=>ids.has(m.id))};
  };
  const resolved = new Map<any, ReturnType<typeof resolveUncached>>();
  const resolve = (s:any) => {
    let result=resolved.get(s);
    if(!result){result=resolveUncached(s);resolved.set(s,result);}
    return result;
  };
  // Check the candidate's IDs across stations privately. A transfer or report station
  // mismatch must not manufacture a "no delivery" attendance exception.
  const candidateIds = new Set([
    ...stationChecks.map(c=>c.worker),
    ...reviews.map(r => r.workforce_id),
    ...((dailyUsage || deliveriesWithoutPunch || lowDelivery || evidenceWorker || includeSources) ? shipments.map(s=>resolve(s).workforceId).filter(Boolean) : []),
    ...(dailyUsage ? allocations.map(a => a.workforce_id) : []),
    ...((dailyUsage || deliveriesWithoutPunch || lowDelivery)
      ? mids.filter(m => selectedCodes.includes(m.stationCode)).map(m => m.workforceId) : []),
    ...bulkInputs.map((p) => p.workforce_id),
    ...punches
      .map(
        (p) =>
          wm.get(
            p.account_id ||
              p.field_executive_id ||
              p.contractor_id ||
              p.employee_id,
          )?.id,
      )
      .filter(Boolean),
  ]);
  const memberIds = [
    ...new Set(
      mids
        .filter((m) => candidateIds.has(m.workforceId))
        .map((m) => m.providerMemberId),
    ),
  ];
  // Selected-station reports are already loaded. Only read the remaining
  // stations for whole-day verification, avoiding a second copy of the month.
  const evidence: any[] = [...shipments];
  const punchIdentities = [...new Set([...candidateIds].flatMap(id=>{
    const w=wm.get(id);
    return w?[w.id,w.source_profile_id].filter(Boolean):[];
  }))];
  const outsideResult = await db.rpc('worked_id_outside_evidence',{p_company:company,p_from:evidenceFrom,p_to:evidenceTo,p_stations:stationIds,p_members:memberIds,p_identities:punchIdentities});
  if(outsideResult.error||!outsideResult.data)throw Error('Cross-station evidence could not be verified. Please retry.');
  const outside=outsideResult.data as {shipments:any[];punches:any[]};
  evidence.push(...outside.shipments);
  const ownDelivery = new Map<string, number>();
  const ownCounts = new Map<string, ReturnType<typeof workedIdCounts>>();
  const periodDeliveryEvidence: {
    workerId: string;
    date: string;
    count: number;
    providerId: string;
    name: string;
    visible: boolean;
  }[] = [];
  const conflictingEvidence: { workerId: string; date: string }[] = [];
  for (const s of evidence) {
    const a = resolve(s);
    if (a.kind === "mapped") {
      const key=workedIdKey(a.workforceId,s.work_date),counts=ownCounts.get(key)||workedIdCounts({});
      for(const metric of Object.keys(counts) as (keyof typeof counts)[]) counts[metric]+=Number(s[metric]||0);
      ownCounts.set(key,counts);
      periodDeliveryEvidence.push({
        workerId: a.workforceId,
        date: s.work_date,
        count: Number(s.total_delivery || 0),
        providerId: s.provider_employee_id,
        name: s.provider_employee_name || "",
        visible: selectedCodes.includes(s.station_code),
      });
      ownDelivery.set(
        workedIdKey(a.workforceId, s.work_date),
        (ownDelivery.get(workedIdKey(a.workforceId, s.work_date)) || 0) +
          Number(s.total_delivery || 0),
      );
    } else if (a.kind === "conflict") {
      for (const m of a.matches)
        conflictingEvidence.push({
          workerId: m.workforceId,
          date: s.work_date,
        });
    }
  }
  const conflictingDays = new Set(conflictingEvidence.map(d=>workedIdKey(d.workerId,d.date)));
  const fixed = (m: any) =>
    hasWorkedIdFixedSalary(
      first(m.payment_methods)?.payment_method_components || [],
      m.payment_values || {},
    );
  const rows = new Map<string, any>();
  const reportDays = new Set(
    shipments.map((s) => `${s.station_code}|${s.work_date}`),
  );
  const reportRows = new Map<string,any[]>();
  for (const s of shipments) {
    const owner=resolve(s);
    if (owner.kind!=="mapped" || Number(s.total_delivery)<=0) continue;
    const key=workedIdHistoryKey(s.station_code, owner.workforceId, s.work_date);
    if (!reportRows.has(key)) reportRows.set(key,[]);
    reportRows.get(key)!.push(s);
  }
  // Keep the physical event at its recorded location. Cross-site evidence
  // can explain a gap but must not manufacture another attendance record.
  const punchLocations = new Map<string,Set<string>>();
  const punchCounts = new Map<string, Map<string,number>>();
  const allPunches = [...punches,...outside.punches];
  for (const punch of allPunches) {
    const worker = wm.get(punch.account_id || punch.field_executive_id || punch.contractor_id || punch.employee_id);
    if (!worker || !punch.punch_time) continue;
    const key=workedIdKey(worker.id,punch.punch_date);
    if (!punchLocations.has(key)) punchLocations.set(key,new Set());
    punchLocations.get(key)!.add(punch.location_id || "");
    if (selectedStations.has(punch.location_id)) {
      if (!punchCounts.has(key)) punchCounts.set(key,new Map());
      const counts=punchCounts.get(key)!;
      counts.set(punch.location_id,(counts.get(punch.location_id)||0)+1);
    }
  }
  const dayEvidence = [...punches];
  const savedDayKeys = new Set(reviews.map(r => workedIdHistoryKey(r.station_id, r.workforce_id, r.work_date)));
  if (!deliveriesWithoutPunch && !lowDelivery) dayEvidence.push(...missingWorkedIdHistoryDays(reviews, dayEvidence, wm));
  if (!dailyUsage && !deliveriesWithoutPunch && !lowDelivery) {
    // Queue a pay-station review even when the only evidence is outside
    // the selection. Never copy a punch time or create a second fact.
    const seen = new Set(dayEvidence.map(p => workedIdHistoryKey(p.location_id,
      wm.get(p.account_id || p.field_executive_id || p.contractor_id || p.employee_id)?.id || "",p.punch_date)));
    for (const c of stationChecks) {
      if (!selectedStations.has(c.station_id) || seen.has(workedIdHistoryKey(c.station_id,c.worker,c.day))) continue;
      dayEvidence.push({account_id:c.worker,location_id:c.station_id,punch_date:c.day,punch_time:null,synthetic:true});
    }
  }
  if (deliveriesWithoutPunch || lowDelivery) {
    // A single biometric punch on the person's work date is sufficient, even
    // at a linked parent/XPT or another station. Only the presence flag is used.
    const delivered = shipments.flatMap(s => {
      const owner = resolve(s);
      return Number(s.total_delivery) > 0 && owner.kind === "mapped"
        ? [{ workerId: owner.workforceId, date: s.work_date, stationCode: s.station_code }] : [];
    });
    const identities = [...new Set(delivered.flatMap(d => {
      const w = wm.get(d.workerId); return w ? [w.id, w.source_profile_id].filter(Boolean) : [];
    }))];
    const present = new Set<string>();
    const candidatePunches: any[] = punches.filter(p=>p.punch_date>=from && p.punch_date<=to);
    const identitySet = new Set(identities);
    const extraPunches = outside.punches.filter(p=>p.punch_date>=from&&p.punch_date<=to&&!stationIds.includes(p.location_id)&&
      [p.account_id,p.employee_id,p.contractor_id,p.field_executive_id].some(id=>identitySet.has(id)));
    const seenPunches = new Set(candidatePunches.map(p=>p.id));
    for(const p of extraPunches)if(!seenPunches.has(p.id)){seenPunches.add(p.id);candidatePunches.push(p);}
    const punchesByDay = new Map<string, any[]>();
      for (const p of candidatePunches) {
        const w = wm.get(p.account_id || p.field_executive_id || p.contractor_id || p.employee_id);
        if (w) {const key=workedIdKey(w.id,p.punch_date);present.add(key);const group=punchesByDay.get(key)||[];group.push(p);punchesByDay.set(key,group);}
      }
    dayEvidence.length = 0;
    for (const d of unpunchedDeliveryDays(delivered, lowDelivery ? new Set() : present)) {
      const station = st.data.find(s => s.station_code === d.stationCode);
      if (!station) continue;
      const matching = punchesByDay.get(workedIdKey(d.workerId,d.date)) || [];
      if (lowDelivery && matching.length) dayEvidence.push(...matching.map(p => ({...p, privatePunch:!selectedStations.has(p.location_id), account_id:d.workerId, location_id:station.id})));
      else dayEvidence.push({ account_id: d.workerId, location_id: station.id, punch_date: d.date, punch_time: null, synthetic: true });
    }
    for (const day of missingWorkedIdHistoryDays(reviews, dayEvidence, wm)) {
      const matching = punchesByDay.get(workedIdKey(day.account_id, day.punch_date)) || [];
      dayEvidence.push(...(matching.length ? matching.map(p => ({ ...p, privatePunch:!selectedStations.has(p.location_id), account_id: day.account_id, location_id: day.location_id })) : [day]));
    }
  }
  if (dailyUsage) {
    const existing = new Set(
      punches.map(
        (p) =>
          `${p.location_id}|${wm.get(p.account_id || p.field_executive_id || p.contractor_id || p.employee_id)?.id}|${p.punch_date}`,
      ),
    );
    for (const s of shipments) {
      const owner=resolve(s),station=st.data.find(st=>st.station_code===s.station_code);
      if(owner.kind!=="mapped"||!station||Number(s.total_delivery)<=0)continue;
      const key=`${station.id}|${owner.workforceId}|${s.work_date}`;
      if(existing.has(key))continue;
      existing.add(key);dayEvidence.push({account_id:owner.workforceId,location_id:station.id,punch_date:s.work_date,punch_time:null,synthetic:true});
    }
    for (const m of [...mappings, ...allocations]) {
      const worker = wm.get(
        m.workforce_id ||
          m.contractor_id ||
          m.employee_id ||
          m.field_executive_id,
      );
      if (
        !worker ||
        !selectedStations.has(m.station_id) ||
        (evidenceWorker && worker.id !== evidenceWorker)
      )
        continue;
      for (const date of dailyUsageDates(
        from,
        [to, todayKolkata()].sort()[0],
      )) {
        const key = `${m.station_id}|${worker.id}|${date}`;
        if (!active(m, date) || existing.has(key)) continue;
        existing.add(key);
        dayEvidence.push({
          account_id: worker.id,
          location_id: m.station_id,
          punch_date: date,
          punch_time: null,
          synthetic: true,
        });
      }
    }
  }
  for (const p of dayEvidence) {
    if (p.punch_date < from || p.punch_date > to) continue;
    let w = wm.get(
      p.account_id || p.field_executive_id || p.contractor_id || p.employee_id,
    );
    const savedDay = savedDayKeys.has(workedIdHistoryKey(p.location_id, w?.id || '', p.punch_date));
    if (
      !w ||
      (!savedDay &&
        ((!dailyUsage &&
          !workedIdDeliveryRoles.includes(
            first(w.designations)?.code || w.designation,
          )) ||
          (w.date_of_join && p.punch_date < w.date_of_join) ||
          (w.last_working_date && p.punch_date > w.last_working_date)))
    )
      continue;
    const stationId = p.location_id;
    const location = selectedStations.get(stationId)!;
    const dayKey = workedIdKey(w.id, p.punch_date);
    let k = `${stationId}|${dayKey}`,
      r = rows.get(k) || {
        key: k,
        workerId: w.id,
        stationId,
        stationCode: location.station_code,
        stationName: location.station_name,
        region: location.region || "Unassigned",
        cluster: location.cluster || "Unassigned",
        name: w.full_name,
        dropxId: w.dropx_id,
        role: first(w.designations)?.name || w.designation,
        date: p.punch_date,
        punches: 0,
        punchTimes: [],
        registeredAt: w.created_at,
        ownDeliveries: ownDelivery.get(dayKey) || 0,
        sourceCounts: ownCounts.get(dayKey) || workedIdCounts({}),
        hasStationDeliveryData: reportDays.has(
          `${location.station_code}|${p.punch_date}`,
        ),
        payPlans: [
          ...mappings
            .filter(
              (m) =>
                m.station_id === stationId &&
                active(m, p.punch_date) &&
                wm.get(
                  m.workforce_id ||
                    m.contractor_id ||
                    m.employee_id ||
                    m.field_executive_id,
                )?.id === w.id,
            )
            .map((m) => ({
              name: first(m.payment_methods)?.name || "Mapped payment",
              providerId: m.provider_member_id,
              client:
                first(m.providers)?.name || first(m.providers)?.code || "",
              from: m.effective_from,
              to: m.effective_to,
              values: m.payment_values || {},
              components: (
                first(m.payment_methods)?.payment_method_components || []
              )
                .filter((c: any) => c.is_active)
                .map((c: any) => ({
                  code: c.component_code,
                  label: c.label,
                  type: c.component_type,
                  schedule: c.pay_schedule,
                })),
              threshold: m.production_threshold_config,
            })),
          ...allocations
            .filter(
              (a) =>
                a.workforce_id === w.id &&
                a.station_id === stationId &&
                active(a, p.punch_date),
            )
            .map((a) => ({
              name: first(a.payment_methods)?.name || "Direct workforce pay",
              providerId: null,
              from: a.effective_from,
              to: a.effective_to,
              values: a.payment_values || {},
              components: (a.payment_components || []).filter((c: any) => c.active !== false && c.is_active !== false).map((c: any) => ({
                code: c.code || c.component_code,
                label: c.label,
                type: c.type || c.component_type,
                schedule: c.schedule || c.pay_schedule,
              })),
            })),
        ],
        providerIds: mappings
          .filter(
            (m) =>
              wm.get(
                m.workforce_id ||
                  m.contractor_id ||
                  m.employee_id ||
                  m.field_executive_id,
              )?.id === w.id && active(m, p.punch_date),
          )
          .map((m) => m.provider_member_id),
        hasPaySetup:
          mappings.some(
            (m) =>
              fixed(m) &&
              m.station_id === stationId &&
              wm.get(
                m.workforce_id ||
                  m.contractor_id ||
                  m.employee_id ||
                  m.field_executive_id,
              )?.id === w.id &&
              active(m, p.punch_date),
          ) ||
          allocations.some(
            (a) =>
              a.workforce_id === w.id &&
              a.station_id === stationId &&
              active(a, p.punch_date) &&
              hasWorkedIdFixedSalary(
                a.payment_components || [],
                a.payment_values || {},
              ),
          ),
        decision: "pending",
        version: 0,
        reason: "",
        shares: [],
      };
    if (!(p as any).synthetic) {
      r.punches++;
      if (!p.privatePunch) r.punchTimes.push(p.punch_time);
    }
    const check = stationCheckByDay.get(k);
    r.crossStationPunch = !!check?.other_punch;
    r.crossStationReport = !!check?.other_report;
    r.crossStationReview = !!check && r.hasPaySetup;
    r.crossStationPending = r.crossStationReview && check.pending !== false;
    r.crossStationDay = crossDays.has(dayKey);
    r.hasFixedPay = r.hasFixedPay ?? r.hasPaySetup;
    const reported = reportRows.get(workedIdHistoryKey(r.stationCode,w.id,r.date)) || [];
    const locations = punchLocations.get(dayKey);
    const linked = links.get(stationId);
    r.linkedPunchStations = [...(locations || [])].filter(id=>linked?.has(id))
      .map(id=>selectedStations.has(id) ? stationCodes.get(id) : "linked station");
    r.unlocatedPunch = locations?.has("") || false;
    if (check) {
      r.providerIds=[...new Set(r.providerIds)];
      r.punchBreakdown=[...(punchCounts.get(dayKey)||[])].map(([id,count])=>stationCodes.get(id)+" · "+count);
      r.profileStation=selectedStations.has(w.location_id) ? stationCodes.get(w.location_id) : null;
      r.fixedTerms=r.payPlans.flatMap((plan:any)=>plan.components.filter((c:any)=>
        c.type==="amount" && workedIdSalaryCodes.includes(c.code) && Number(plan.values[c.code])>0
      ).map((c:any)=>({name:plan.name,code:c.code,rate:Number(plan.values[c.code]),from:plan.from,to:plan.to})));
      r.punchSites = [...new Set([...(locations || [])].map(id=>!id ? "Unlocated" :
        selectedStations.has(id) ? stationCodes.get(id) : "Other station"))];
      r.workReports = selectedCodes.flatMap(code => {
        const sources=reportRows.get(workedIdHistoryKey(code,w.id,r.date)) || [];
        const station=stationByCode.get(code);
        return station && sources.length ? [{stationId:station.id,stationCode:code,
          deliveries:sources.reduce((n,s)=>n+Number(s.total_delivery),0),
          nil:sources.filter(isNilReport).map(s=>s.provider_employee_id)}] : [];
      });
      r.reportSites = r.workReports.map((report:any)=>report.stationCode + " · " + report.deliveries);
      if (check.other_report && !r.reportSites.some((name:string)=>!name.startsWith(r.stationCode+" · ")))
        r.reportSites.push("Other station");
    }
    r.nilReports = check ? r.workReports.flatMap((report:any)=>report.nil) : reported.filter(isNilReport).map(s=>s.provider_employee_id);
    r.dayDeliveries = r.ownDeliveries;
    r.reportDeliveries = reported.reduce((sum,s)=>sum+Number(s.total_delivery),0);
    if ((deliveriesWithoutPunch || lowDelivery) && reported.length) {
      r.providerIds = [...new Set(reported.map(s=>s.provider_employee_id))];
    }
    if (!r.hasPaySetup && reported.length) {
      const ids = new Set(reported.flatMap(s=>resolve(s).matches.map(m=>m.id)));
      const payStations=[...new Set(mappings.filter(m=>ids.has(m.id)&&fixed(m)).map(m=>m.station_id))];
      if(payStations.length===1){r.hasPaySetup=true;r.hasFixedPay=true;r.payrollStationId=payStations[0];r.payrollStationCode=stationCodes.get(payStations[0]);}
    }
    if (dailyUsage) r.hasPaySetup = r.payPlans.some((plan: any) => plan.components.length > 0) || r.hasFixedPay;
    r.bulkPeriods = bulkInputs.filter(
      (a) =>
        a.workforce_id === w.id &&
        a.station_id === stationId &&
        active(a, p.punch_date),
    );
    rows.set(k, r);
  }
  const fixedSites=new Map<string,Set<string>>();
  for(const r of rows.values()) if(r.crossStationReview && r.hasFixedPay){
    const key=workedIdKey(r.workerId,r.date);
    if(!fixedSites.has(key))fixedSites.set(key,new Set());
    fixedSites.get(key)!.add(r.stationId);
  }
  for(const r of rows.values()) if(r.crossStationReview)
    r.multipleFixedStations=(fixedSites.get(workedIdKey(r.workerId,r.date))?.size||0)>1;
  if (dailyUsage) {
    for (const r of rows.values()) {
      if (!r.hasFixedPay || !(r.punches || r.reportDeliveries)) continue;
      for (const peer of links.get(r.stationId) || []) {
        const other = rows.get(workedIdHistoryKey(peer,r.workerId,r.date));
        if (other?.hasFixedPay && !other.payrollStationId && !r.payrollStationId &&
            (other.punches || other.reportDeliveries)) {
          r.linkedPayConflict = true;
          other.linkedPayConflict = true;
        }
      }
    }
  }
  const [mappingLocks,lockResult] = await Promise.all([db.rpc("worked_id_mapping_locks", {
    p_company: company, p_workers: [...new Set([
      ...[...rows.values()].filter(r => dailyUsage || r.hasPaySetup || savedDayKeys.has(r.key)).map(r => r.workerId),
      ...(evidenceWorker || includeSources ? shipments.map(s=>resolve(s).workforceId).filter(Boolean) : []),
    ])], p_from: from, p_to: to,
  }),readAllRows(db.rpc("daily_id_usage_locks",{p_company:company,p_from:from,p_to:to})
    .order("workforce_id").order("from_date").order("to_date").order("reason"))]);
  if (mappingLocks.error) throw Error("Mapping locks could not be checked. Please retry.");
  if (lockResult.error) throw Error("Payment locks could not be checked. Retry before editing.");
  const locksByWorker=workedIdPaymentLocks(mappingLocks.data||[],lockResult.data||[],from,to);
  for (const r of rows.values()) {
    const lock = workedIdLockOn(locksByWorker,r.workerId,r.date);
    if (lock) { r.paymentLocked = true; r.lockReason = lock.reason; }
  }
  // Company-wide day decisions prevent a station transfer from creating a
  // second pending review. Read only candidate identities; outside-scope notes,
  // reviewer identities and allocation details are never returned to the UI.
  const candidateWorkers = [...new Set([
    ...[...rows.values()].map(r => r.workerId),
    ...(evidenceWorker || includeSources ? shipments.map(s => resolve(s).workforceId).filter(Boolean) : []),
  ])];
  const sharedPages = await workedIdReadBatches(candidateWorkers, 100, ids => readAllRows(db.from('workforce_worked_id_reviews')
    .select('id,workforce_id,station_id,work_date,decision,version,updated_at,payroll_station_id,workforce_worked_id_shares(owner_worked,owner_absence_confirmed)')
    .eq('company_id', company).in('workforce_id', ids).gte('work_date', from).lte('work_date', to).order('id')));
  if (sharedPages.some(p => p.error)) throw Error('Saved day decisions could not be verified. Please retry.');
  const scopedReviews = new Map(reviews.map(r => [r.id, r]));
  const sharedReviews = sharedPages.flatMap(p => p.data || []).map(r => {
    const scoped = scopedReviews.get(r.id);
    if (selectedStations.has(r.station_id) && (!scoped || scoped.version !== r.version))
      throw Error('A saved decision changed while loading. Refresh to see the latest update.');
    return scoped || r;
  });
  const reviewByDay = workedIdReviewByDay(sharedReviews);
  const reviewerIds = [...new Set(reviews.map((r) => r.updated_by))],
    reviewers = new Map<string, string>();
  // Read compact publication metadata in batches; never calculate payroll for the list.
  const publicationsByWorker = new Map<string, any[]>();
  const jobsByWorker = new Map<string, any[]>();
  let publicationStatusAvailable = true;
  const reviewedWorkerIds = [...new Set(sharedReviews.map(r => r.workforce_id))];
  if (!dailyUsage) for (let i = 0; i < reviewedWorkerIds.length; i += 100) {
    const ids = reviewedWorkerIds.slice(i, i + 100);
    const [published, jobs] = await Promise.all([
      readAllRows(db.from("workforce_payout_publications")
        .select("id,workforce_id,station_id,period_start,period_end,source_calculated_at,published_at")
        .eq("company_id", company).eq("publication_kind", "worksheet")
        .in("workforce_id", ids)
        .lte("period_start", to).gte("period_end", from).order("id")),
      readAllRows(db.from("workforce_payout_publication_refresh_jobs")
        .select("id,workforce_id,station_id,period_start,period_end,status,created_at")
        .eq("company_id", company).in("workforce_id", ids)
        .lte("period_start", to).gte("period_end", from)
        .in("status", ["pending", "processing", "failed"]).order("id")),
    ]);
    if (published.error || jobs.error) publicationStatusAvailable = false;
    for (const p of published.data || []) publicationsByWorker.set(p.workforce_id, [...(publicationsByWorker.get(p.workforce_id) || []), p]);
    for (const j of jobs.data || []) jobsByWorker.set(j.workforce_id, [...(jobsByWorker.get(j.workforce_id) || []), j]);
  }
  for (let i = 0; i < reviewerIds.length; i += 100) {
    const result = await db
      .from("profiles")
      .select("id,full_name")
      .eq("company_id", company)
      .in("id", reviewerIds.slice(i, i + 100));
    if (result.error) throw Error(result.error.message);
    for (const p of result.data || []) reviewers.set(p.id, p.full_name || p.id);
  }
  for (const r of rows.values()) {
    const review = reviewByDay.get(workedIdKey(r.workerId, r.date));
    if (review) {
      const visible = scopedReviews.has(review.id);
      Object.assign(r, {
        decision: review.decision,
        version: review.version,
        reason: visible ? review.reason : '',
        reviewId: visible ? review.id : undefined,
        attendanceAdjustments: visible ? review.attendance_adjustments || [] : [],
        updatedAt: review.updated_at,
        updatedBy: visible ? reviewers.get(review.updated_by) || review.updated_by : 'Saved at another location',
        reviewElsewhere: review.station_id !== r.stationId ? (selectedStations.has(review.station_id) ? stationCodes.get(review.station_id) : 'another location') : null,
        reviewStationId: visible ? review.station_id : undefined,
        payoutStatus: dailyUsage ? undefined : workedIdPayoutStatus(review,
          publicationsByWorker.get(review.workforce_id) || [], jobsByWorker.get(review.workforce_id) || [], publicationStatusAvailable),
        shares: visible ? review.workforce_worked_id_shares || [] : [],
        ownerAbsenceNeedsReview: review.decision === 'worked' && (review.workforce_worked_id_shares || []).some((s: any) => s.owner_worked === false && !s.owner_absence_confirmed),
      });
    }
  }
  // Count all committed assignments against the same shipment, including work
  // paid at another station. Only return totals on already permitted reports.
  const trainingResult = await readAllRows(
    db
      .from("workforce_buddy_training_requests")
      .select("*")
      .eq("company_id", company)
      .order("id"),
  );
  if (trainingResult.error) throw Error(trainingResult.error.message);
  const training = trainingResult.data || [];
  // Training can set a provisional absence without an attendance decision.
  const pendingTrainingDays = new Set(training.filter(t => t.status === "pending")
    .map(t => workedIdKey(t.workforce_id, t.work_date)));
  const trainingAbsences = new Set(training.filter(t => t.status === "pending" ||
    (t.status === "rejected" && t.review_version === reviewByDay.get(workedIdKey(t.workforce_id,t.work_date))?.version))
    .map(t => workedIdKey(t.workforce_id,t.work_date)));
  const needsOwnerReview = (key:string) => punchLocations.has(key) &&
    (reviewByDay.get(key)?.decision !== "not_worked" || trainingAbsences.has(key));
  const punchedExclusions = new Set<string>();
  const assigned = new Map<string, number>();
  const allocatedCounts = new Map<string, ReturnType<typeof workedIdCounts>>();
  const absentOwners = new Set<string>();
  if (dailyUsage || deliveriesWithoutPunch || lowDelivery || evidenceWorker || includeSources) {
    const sourceIds = new Set(evidence.filter(s => Number(s.total_delivery) > 0).map(s => s.id));
    if (sourceIds.size) {
      const result = await readAllRows(db.from("workforce_worked_id_shares")
        .select("id,source_shipment_id,owner_workforce_id,owner_worked,owner_absence_confirmed,quantities,workforce_worked_id_reviews!inner(decision,work_date)")
        .eq("company_id",company).eq("workforce_worked_id_reviews.decision","worked")
        .gte("workforce_worked_id_reviews.work_date",evidenceFrom).lte("workforce_worked_id_reviews.work_date",evidenceTo).order("id"));
      if (result.error) throw Error("Delivery allocations could not be checked. Please retry.");
      for (const sh of result.data || []) {
        const id = sh.source_shipment_id;
        if (!sourceIds.has(id)) continue;
        const totals = allocatedCounts.get(id) || workedIdCounts({});
        for (const k of workedIdMetrics) totals[k] += Number(sh.quantities?.[k] || 0);
        allocatedCounts.set(id, totals);
        assigned.set(id, totals.total_delivery);
        if (sh.owner_worked === false && sh.owner_absence_confirmed) {
          absentOwners.add(id);
          const key = workedIdKey(sh.owner_workforce_id, first(sh.workforce_worked_id_reviews)?.work_date);
          if (needsOwnerReview(key))
            punchedExclusions.add(key);
        }
      }
    }
  }
  if (dailyUsage) {
    const { incoming } = dailyUsageShares(shipments, reviews, wm);
    const sourcesByDay = new Map<string, any[]>();
    for (const shipment of shipments) {
      const workerId = resolve(shipment).workforceId;
      const key = `${shipment.station_code}|${workerId}|${shipment.work_date}`;
      sourcesByDay.set(key, [...(sourcesByDay.get(key) || []), shipment]);
    }
    for (const r of rows.values()) {
      const ownSources =
        sourcesByDay.get(`${r.stationCode}|${r.workerId}|${r.date}`) || [];
      // Reference counters also include pickup-only rows with zero deliveries.
      r.sourceCounts = workedIdCounts({});
      for (const source of ownSources) for (const metric of Object.keys(r.sourceCounts))
        r.sourceCounts[metric] += Number(source[metric] || 0);
      r.dailyUsage = true;
      const received = incoming.get(r.key) || [];
      r.ownDeliveries = ownSources.reduce(
        (sum, s) => sum + Number(s.total_delivery || 0),
        0,
      );
      r.receivedDeliveries = received.reduce((sum, s) => sum + s.deliveries, 0);
      r.givenDeliveries = ownSources.reduce(
        (sum, s) => sum + (assigned.get(s.id) || 0),
        0,
      );
      r.adjustedDeliveries =
        r.ownDeliveries + r.receivedDeliveries - r.givenDeliveries;
      r.ownerExcluded = ownSources.some(s => absentOwners.has(s.id));
      r.payMethod = [...new Set(r.payPlans.map((p: any) => p.name))].join(
        " / ",
      );
      r.usages = [
        // An imported ID can have no local pay plan. Show actual usage
        // at the reporting station exactly once, including borrowed IDs.
        ...ownSources.filter(s=>Number(s.total_delivery)>0 || Number(s.c_return)>0 || Number(s.mfn)>0 || Number(s.mfn_return)>0)
          .map(s=>({
            providerId:s.provider_employee_id,providerName:s.provider_employee_name || "",
            client:s.client,ownerName:r.name,ownerDropxId:r.dropxId,borrowed:false,
            deliveries:Number(s.total_delivery || 0) - (assigned.get(s.id) || 0),
          })),
        ...received.map((s) => ({ ...s, borrowed: true })),
      ];
      const lock = workedIdLockOn(locksByWorker,r.workerId,r.date);
      r.paymentLocked = Boolean(lock);
      r.lockReason = lock?.reason || "";
      r.canAllocate = workedIdDeliveryRoles.includes(
        first(wm.get(r.workerId)?.designations)?.code ||
          wm.get(r.workerId)?.designation,
      );
      if (!r.canAllocate && !r.lockReason)
        r.lockReason =
          "Delivery allocation is available for DA, DCD, ODCD and Wish Master only.";
    }
  }
  for (const r of rows.values()) {
    if (!r.lockReason && conflictingDays.has(workedIdKey(r.workerId,r.date)))
      r.lockReason="More than one owner matches a reported ID on this date. Resolve the mapping before reviewing attendance.";
  }
  for (const r of rows.values()) {
    if (dailyUsage && punchedExclusions.has(workedIdKey(r.workerId, r.date))) {
      r.excludedWithPunch = true;
      r.ownerExcluded = true;
    }
    r.ownerAbsenceNeedsReview ||= r.decision === 'worked' && r.shares.some(
      (s: any) => s.owner_worked === false && !s.owner_absence_confirmed,
    );
  }
  // Only include a paired correction if both reviews are in the caller's
  // station scope. Do not send the other worker's notes or private details.
  const pairs = new Map<string, any[]>();
  for (const review of reviews) {
    const allocations = review.workforce_worked_id_shares || [];
    const share = allocations[0];
    if (review.decision !== "worked" || allocations.length !== 1 ||
        share.owner_worked !== false || !share.owner_absence_confirmed) continue;
    const key = share.source_shipment_id;
    const worker = wm.get(review.workforce_id);
    pairs.set(key,[...(pairs.get(key)||[]),{
      workerId:review.workforce_id,stationId:review.station_id,version:review.version,
      name:[worker?.full_name,worker?.dropx_id].filter(Boolean).join(" · "),
    }]);
  }
  const sources = (evidenceWorker || includeSources ? shipments : [])
    .filter((s) => Number(s.total_delivery) > 0)
    .map((s) => {
      const rr = resolve(s),
        owner = wm.get(rr.workforceId);
      const sourceMappings = rr.matches.map((m) =>
        mappings.find((x) => x.id === m.id),
      );
      const allocated = allocatedCounts.get(s.id) || workedIdCounts({});
      return {
        ...s,
        stationId: st.data.find((x) => x.station_code === s.station_code)?.id,
        counts: workedIdCounts(s),
        pair: pairs.get(s.id)?.length===2 ? pairs.get(s.id) : undefined,
        allocated,
        ownerId: owner?.id || "",
        ownerName: owner?.full_name || "Mapping unresolved",
        ownerDropxId: owner?.dropx_id || "",
        mappedStations: [...new Set(rr.matches.map(m=>m.stationCode).filter(Boolean))].join(" / "),
        ownerTrainingPending: !!owner && pendingTrainingDays.has(workedIdKey(owner.id, s.work_date)),
        ownerMarkedAbsent: !!owner && reviewByDay.get(workedIdKey(owner.id, s.work_date))?.decision === "not_worked",
        ownerPunchNeedsReview: !!owner && needsOwnerReview(workedIdKey(owner.id, s.work_date)),
        ownerPunches: owner
          ? punches.filter(
              (p) =>
                p.punch_date === s.work_date &&
                stationCodes.get(p.location_id) === s.station_code &&
                wm.get(
                  p.account_id ||
                    p.field_executive_id ||
                    p.contractor_id ||
                    p.employee_id,
                )?.id === owner.id,
            ).length
          : 0,
        payMethod: [
          ...new Set(
            sourceMappings.filter(m=>selectedStations.has(m?.station_id)).map(
              (m) => first(m?.payment_methods)?.name || "Not configured",
            ),
          ),
        ].join(", ") || (owner ? "Mapped at another station" : ""),
        nilMapped: isNilReport(s),
        mappingIssue: rr.kind !== "mapped" || isNilReport(s),
        lockReason: workedIdLockOn(locksByWorker, owner?.id, s.work_date)?.reason || "",
      };
    });
  // Read the same allocation ledger used by Punch · no deliveries. A resolved
  // source must not appear as fresh, unassigned work in the reverse queue.
  if (deliveriesWithoutPunch || lowDelivery) {
    const sourcesByWorkerDay = new Map<string, any[]>();
    for(const s of evidence){const key=workedIdKey(resolve(s).workforceId,s.work_date);const list=sourcesByWorkerDay.get(key)||[];list.push(s);sourcesByWorkerDay.set(key,list);}
    for (const r of rows.values()) {
      const own = sourcesByWorkerDay.get(workedIdKey(r.workerId,r.date)) || [];
      Object.assign(r, workedIdAllocationState(own, assigned, absentOwners));
    }
  }
  const route = await workedIdTrainingRouting(company, stationIds, hierarchy);
  const registeredFormatter = new Intl.DateTimeFormat("en-CA", {timeZone:"Asia/Kolkata",year:"numeric",month:"2-digit",day:"2-digit"});
  for (const r of rows.values()) {
    const t = training.find(
      (x) =>
        x.workforce_id === r.workerId &&
        x.work_date === r.date &&
        x.station_id === (reviewByDay.get(workedIdKey(r.workerId, r.date))?.station_id || r.stationId),
    );
    r.trainingUsed = training.filter(
      (x) =>
        x.workforce_id === r.workerId &&
        ["pending", "approved"].includes(x.status),
    ).length;
    const buddySource = sources.find((s) => s.id === t?.buddy_source_id);
    r.training = t && !selectedStations.has(t.station_id)
      ? { status: t.status, approver_names: [], canApprove: false }
      : t
      ? {
          ...t,
          buddyName: buddySource?.ownerName,
          buddyDropxId: buddySource?.ownerDropxId,
          buddyProviderId: buddySource?.provider_employee_id,
          buddyDeliveries: buddySource?.counts.total_delivery,
          buddyPunches: buddySource?.ownerPunches,
          canApprove:
            !r.reviewElsewhere &&
            t.status === "pending" &&
            t.requested_by !== viewerId &&
            t.approver_ids.includes(viewerId) &&
            route(r.stationId, t.requested_by).userIds.includes(viewerId),
        }
      : null;
    r.trainingRoute = route(r.stationId, viewerId).names;
    const registered = r.registeredAt
      ? registeredFormatter.format(new Date(r.registeredAt))
      : "";
    r.registeredDate = registered;
    r.trainingEligible =
      r.payPlans.some((p: any) =>
        hasWorkedIdFixedSalary(p.components, p.values),
      ) &&
      !!registered &&
      !!r.dropxId &&
      registered.slice(0, 7) === r.date.slice(0, 7) &&
      registered <= r.date &&
      r.trainingUsed < 2;
  }
  const batchIds = [
    ...new Set(bulkInputs.map((p) => p.source_batch_id).filter(Boolean)),
  ];
  const importRows = bulkInputs.map((p) => p.source_row_id).filter(Boolean);
  const files = new Map<string, any>(),
    rowNumbers = new Map<string, number>();
  for (let i = 0; i < batchIds.length; i += 100) {
    const result = await db
      .from("workforce_payout_import_batches")
      .select("id,file_name,committed_at")
      .eq("company_id", company)
      .in("id", batchIds.slice(i, i + 100));
    if (result.error) throw Error(result.error.message);
    for (const b of result.data || []) files.set(b.id, b);
  }
  for (let i = 0; i < importRows.length; i += 100) {
    const result = await db
      .from("workforce_payout_import_rows")
      .select("id,row_number")
      .eq("company_id", company)
      .in("id", importRows.slice(i, i + 100));
    if (result.error) throw Error(result.error.message);
    for (const r of result.data || []) rowNumbers.set(r.id, r.row_number);
  }
  const bulkPeriods = bulkInputs.flatMap((p) => {
    const w = wm.get(p.workforce_id),
      location = selectedStations.get(p.station_id);
    if (
      !w ||
      !location ||
      (evidenceWorker && w.id !== evidenceWorker) ||
      !workedIdDeliveryRoles.includes(
        first(w.designations)?.code || w.designation,
      )
    )
      return [];
    const overlaps = (m: any) =>
      m.effective_from <= p.effective_to &&
      (!m.effective_to || m.effective_to >= p.effective_from);
    const plans = mappings.filter(
      (m) =>
        m.station_id === p.station_id &&
        overlaps(m) &&
        wm.get(
          m.workforce_id ||
            m.contractor_id ||
            m.employee_id ||
            m.field_executive_id,
        )?.id === w.id,
    );
    if (
      !plans.some(fixed) &&
      !allocations.some(
        (a) =>
          a.workforce_id === w.id &&
          a.station_id === p.station_id &&
          overlaps(a) &&
          hasWorkedIdFixedSalary(
            a.payment_components || [],
            a.payment_values || {},
          ),
      )
    )
      return [];
    const deliveries = periodDeliveryEvidence.filter(
      (d) =>
        d.workerId === w.id &&
        d.date >= p.effective_from &&
        d.date <= p.effective_to,
    );
    const biometricDates = punches
      .filter(
        (a) =>
          a.location_id === p.station_id &&
          wm.get(
            a.account_id ||
              a.field_executive_id ||
              a.contractor_id ||
              a.employee_id,
          )?.id === w.id,
      )
      .map((a) => a.punch_date);
    const comparison = compareBulkAttendancePeriod({
      from: p.effective_from,
      to: p.effective_to,
      quantity: Number(p.quantity),
      basis: p.attendance_basis,
      today: todayKolkata(),
      deliveries,
      biometricDates,
      reportDates: shipments
        .filter((s) => s.station_code === location.station_code)
        .map((s) => s.work_date),
      mappingConflict: conflictingEvidence.some(
        (d) =>
          d.workerId === w.id &&
          d.date >= p.effective_from &&
          d.date <= p.effective_to,
      ),
    });
    return [
      {
        ...p,
        ...comparison,
        workerId: w.id,
        stationId: p.station_id,
        stationCode: location.station_code,
        name: w.full_name,
        dropxId: w.dropx_id,
        providerIds: [...new Set(plans.map((m) => m.provider_member_id))],
        deliveries: deliveries
          .filter((d) => d.visible)
          .map(({ visible, workerId, ...d }) => d),
        file: files.get(p.source_batch_id)?.file_name,
        uploadedAt: files.get(p.source_batch_id)?.committed_at || p.updated_at,
        sourceRow: rowNumbers.get(p.source_row_id),
      },
    ];
  });
  const providerNames = new Map<string, string>();
  for (const s of shipments) if (s.provider_employee_name) providerNames.set(`${s.station_code}|${s.provider_employee_id}`, s.provider_employee_name);
  for (const r of rows.values()) r.providerNames = Object.fromEntries(r.providerIds.map((id: string) => [id, providerNames.get(`${r.stationCode}|${id}`) || r.name]));
  return {
    stations: st.data,
    reportDates: workedIdReportDates(shipments, stationByCode, from, to),
    bulkPeriods,
    rows: [...rows.values()]
      .filter(
        (r) =>
          (!evidenceWorker || r.workerId === evidenceWorker) &&
          workedIdRowVisible(r, dailyUsage, deliveriesWithoutPunch, lowDelivery),
      )
      .sort(
        (a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name),
      )
      .map((r) =>
        evidenceWorker || includeSources
          ? r
          : { ...r, payPlans: undefined, punchTimes: undefined, fixedTerms:r.fixedTerms?.map(({name,code}:any)=>({name,code})) },
      ),
    sources,
  };
}
