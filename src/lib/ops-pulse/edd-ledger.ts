import { auditCustodyEvidence } from "./physical-audit-custody-evidence";
import "server-only";
import { randomUUID } from "node:crypto";
import { supabaseAdmin } from "@/lib/supabase-admin";
import type { EddPackage, EddStationResult } from "./edd-worker";
import { canApplyEddSummaryState, eddCanReuseHistory, eddCurrentState, eddHistoryFacts, eddIstDate, eddNextCheckAt, eddVerificationFromLookup, mergeEddVerification, type EddLookupObservation, type EddVerification } from "./edd-verification";
import type { PackageHistoryEvent } from "./tracking-lookup";
import { stationEddToday } from "./station-edd";
import { eddSourceSession, eddSourceSummaries, eddSourceHistory, EddSourceBusyError } from "./edd-source";

type LedgerRow = { station_code: string; tracking_id: string; source: EddPackage; source_at: string; verification: EddVerification | null; verified_at: string | null };
export async function rememberEddLookup(stationCode:string,trackingId:string,body:EddLookupObservation) {
  if (!supabaseAdmin) return;
  const {data:prior,error:readError}=await supabaseAdmin.from("edd_package_ledger").select("verification").eq("station_code",stationCode).eq("tracking_id",trackingId).maybeSingle();
  if(readError)throw new Error(readError.message);
  const verification = mergeEddVerification(prior?.verification,eddVerificationFromLookup(body));
  const now=new Date();
  const {error}=await supabaseAdmin.from("edd_package_ledger").update({verification,verified_at:now.toISOString(),next_check_at:eddNextCheckAt(verification.state,now.getTime())}).eq("station_code",stationCode).eq("tracking_id",trackingId);
  if(error)throw new Error(error.message);
}
export async function ingestEddObservations(codes?: string[]) {
  if (!supabaseAdmin) throw new Error("EDD database is not configured.");
  const { error } = await supabaseAdmin.rpc("edd_ingest_observations", { p_codes: codes ?? null });
  if (error) throw new Error(`EDD observation sync failed: ${error.message}`);
}
/** Wider than the one-minute cron so a skipped or failed run is caught by the next few. */
const NEW_OBSERVATION_WINDOW_MS = 6 * 60 * 1000;
/** Stations whose backlog or performance snapshot was refetched recently. Reads only the code column, never the package lists. */
async function eddStationsWithNewObservations() {
  if (!supabaseAdmin) throw new Error("EDD database is not configured.");
  const since = new Date(Date.now() - NEW_OBSERVATION_WINDOW_MS).toISOString();
  const results = await Promise.all((["edd_station_snapshots", "edd_performance_snapshots"] as const).map(table =>
    supabaseAdmin!.from(table).select("station_code").gte("fetched_at", since)));
  const codes = new Set<string>();
  for (const { data, error } of results) {
    if (error) throw new Error(`EDD observation lookup failed: ${error.message}`);
    for (const row of (data ?? []) as Array<{ station_code: string | null }>) if (row.station_code) codes.add(row.station_code);
  }
  return [...codes];
}
/** Everything the counting rules read, without the ~1 KB of address and order detail in `source`. */
const COUNTING_COLUMNS = ["station_code", "tracking_id", "last_seen_at", "source_at", "verified_at", "verification",
  ...["sourceDirection", "state", "ead", "internalEAD", "promisedDeliveryDate", "packageType", "shipOption", "summaryCheckedAt", "stateUpdatedAt", "driverId", "driverName"]
    .map(field => `${field}:source->${field}`)].join(",");
const quoted = (value: string) => `"${value.replace(/[\\"]/g, "\\$&")}"`;

/** One station's rows seen in the last seven days.
 *
 * Pages follow (last_seen_at, tracking_id) so Postgres walks the
 * (station_code, last_seen_at) index and only touches rows inside the window
 * (~20 ms a page). Walking the primary key instead read and discarded every
 * older row of the station, three of every four: ~4,000 pages from disk and
 * ~800 ms per 1,000 rows returned, for every page of every station (outage
 * 2026-10-08). */
async function readStationLedger(code: string, columns: "full" | "counting", signal?: AbortSignal): Promise<LedgerRow[]> {
  const since = new Date(Date.now()-7*86400000).toISOString();
  const rows = new Map<string, LedgerRow>();
  let after: { seen: string; id: string } | null = null;
  for (;;) {
    let query = supabaseAdmin!.from("edd_package_ledger")
      .select(columns === "full" ? "station_code,tracking_id,last_seen_at,source,source_at,verification,verified_at" : COUNTING_COLUMNS)
      .eq("station_code", code).gte("last_seen_at", after?.seen ?? since)
      .order("last_seen_at").order("tracking_id").limit(1000);
    // The database's own timestamp text keeps microseconds; a JS Date would not.
    if (after) query = query.or(`last_seen_at.gt.${quoted(after.seen)},tracking_id.gt.${quoted(after.id)}`);
    if (signal) query = query.abortSignal(signal);
    const { data, error } = await query;
    if (error) throw new Error(`Unable to load verified EDD records: ${error.message}`);
    const page = (data ?? []) as unknown as Array<Record<string, unknown> & { tracking_id: string; last_seen_at: string }>;
    for (const row of page) {
      const { sourceDirection, state, ead, internalEAD, promisedDeliveryDate, packageType, shipOption, summaryCheckedAt, stateUpdatedAt, driverId, driverName, ...rest } = row;
      // A row re-ingested mid-walk moves later and is read again; the later copy is current.
      rows.set(row.tracking_id, (columns === "full" ? row : { ...rest, source: { sourceDirection, state, ead, internalEAD, promisedDeliveryDate, packageType, shipOption,
        summaryCheckedAt: summaryCheckedAt ?? undefined, stateUpdatedAt, driverId, driverName } }) as unknown as LedgerRow);
    }
    if (page.length < 1000) break;
    const last = page[page.length - 1];
    after = { seen: last.last_seen_at, id: last.tracking_id };
  }
  return [...rows.values()].sort((a, b) => a.tracking_id < b.tracking_id ? -1 : a.tracking_id > b.tracking_id ? 1 : 0);
}
/** `counting` returns only the fields the EDD rules read; use it wherever packages are counted, not listed. */
export async function loadEddLedger(codes: string[], columns: "full" | "counting" = "full", signal?: AbortSignal) {
  if (!supabaseAdmin) throw new Error("EDD database is not configured.");
  const result = new Map<string, { packages: EddPackage[]; fetchedAt: string }>();
  if (!codes.length) return result;
  const rows: LedgerRow[] = [];
  for (const code of [...new Set(codes)]) rows.push(...await readStationLedger(code, columns, signal));
  {
    for (const row of rows) {
      if (!codes.includes(row.station_code)) continue;
      const entry = result.get(row.station_code) ?? { packages: [], fetchedAt: row.source_at };
      const pkg = { ...row.source, observedStationCode: row.station_code, trackingId: row.tracking_id, sourceAt: row.source_at, verifiedAt: row.verified_at, verification: row.verification };
      pkg.state = eddCurrentState(pkg);
      pkg.driverName ||= row.verification?.driverName;
      if (row.verified_at && row.verified_at >= row.source_at && row.verification?.driverId) {
        pkg.driverId = row.verification.driverId;
        pkg.driverName = row.verification.driverName;
      }
      entry.packages.push(pkg);
      entry.fetchedAt = [entry.fetchedAt,row.source_at,row.verified_at || ""].sort().at(-1)!;
      result.set(row.station_code,entry);
    }
  }
  // Names can live on a delivered row whose EDD is not enriched yet. Resolve by
  // exact driver ID across this station's retained records, not just today's cohort.
  for(const entry of result.values()) {
    const names=new Map<string,string>();
    for(const pkg of entry.packages) {
      const id=pkg.driverId?.trim().toUpperCase();
      const name=pkg.driverName?.trim() || pkg.verification?.driverName?.trim();
      if(id && name && name.toUpperCase()!==id)names.set(id,name);
    }
    for(const pkg of entry.packages) {
      const id=pkg.driverId?.trim().toUpperCase();
      if(id && (!pkg.driverName || pkg.driverName.toUpperCase()===id))pkg.driverName=names.get(id)||pkg.driverName;
    }
  }
  return result;
}
export async function loadVerifiedEddStation(stationCode: string): Promise<EddStationResult> {
  const ledger = (await loadEddLedger([stationCode])).get(stationCode);
  if (!ledger) return { status: "no_snapshot", stationCode };
  return { status: "ok", payload: { status: "ok", stationCode, fetchedAt: ledger.fetchedAt, todayYmd: stationEddToday(),
    window: { from: "", to: "" }, totalCount: ledger.packages.length,
    buckets: { overdue: 0, dueToday: 0, dueTomorrow: 0, future: 0, unknown: 0, held: 0, returningToFc: 0 }, byDate: [],
    packages: ledger.packages, sessionSource: null, accountKey: null } };
}

/** Shared lease, max two upstream histories at once, time-bounded batches.
 * Partial/error history NEVER proves the absence of an earlier attempt. */
export async function verifyEddBatch(codes?: string[]) {
  if (!supabaseAdmin) throw new Error("EDD database is not configured.");
  const base = process.env.EDD_WORKER_URL?.trim().replace(/\/$/, "");
  const key = process.env.EDD_WORKER_ADMIN_KEY?.trim();
  if (!base || !key) throw new Error("Tracking connection is not configured.");
  const { data: liveRun, error: liveError } = await supabaseAdmin.from("edd_load_flash_runs")
    .select("id").eq("status", "running").limit(1).maybeSingle();
  if (liveError) throw new Error("Live refresh coordination is unavailable.");
  if (liveRun) return { verified: 0, reused: 0, failed: 0, enriched: 0, enrichmentFailed: 0,
    ingestFailed: 0, paginationKeys: [], checked: 0, busy: true, deferred: "live-refresh" };
  // The every-minute cron passes no codes. Ingesting "all stations" there made
  // Postgres re-scan the whole ~1 GB ledger each minute; overlapping runs then
  // starved every other query until the project fell over (2026-10-06).
  // A station whose snapshots have not changed has nothing to ingest, so the
  // cron only ingests the ones refreshed in the last few minutes.
  // One station per statement: a single large station can no longer push the
  // whole batch past the API statement timeout, which rolled back every
  // station's ingest and retried the same work a minute later (2026-10-08).
  // A station that still fails is retried by the next run; verification goes on.
  let ingestFailed = 0;
  for (const code of codes ?? await eddStationsWithNewObservations()) {
    try { await ingestEddObservations([code]); } catch { ingestFailed++; }
  }
  const token = randomUUID();
  const { data, error } = await supabaseAdmin.rpc("edd_claim_verification", { p_token: token, p_codes: codes ?? null, p_limit: 180 });
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as LedgerRow[];
  const byStation=new Map<string,LedgerRow[]>();
  for(const row of rows){const group=byStation.get(row.station_code)??[];group.push(row);byStation.set(row.station_code,group);}
  const groups=[...byStation.values()];
  for(const group of groups)group.sort((a,b)=>Number(!["INDUCTED","RECEIVED"].includes(a.source.state||""))-Number(!["INDUCTED","RECEIVED"].includes(b.source.state||"")));
  const fairRows=Array.from({length:Math.max(0,...groups.map(g=>g.length))},(_,i)=>groups.flatMap(group=>group[i]?[group[i]]:[])).flat();
  rows.splice(0,rows.length,...fairRows);
  let verified = 0, reused = 0, failed = 0, cursor = 0, enriched = 0, enrichmentFailed = 0;
  const deadline = Date.now()+80000;
  const sessions = new Map<string, Awaited<ReturnType<typeof eddSourceSession>> | null>();
  const freshSummaries = new Set<string>();
  const paginationKeys = new Set<string>();
  try {
    // Recover the EDD dates missing from Performance's delivered rows in bulk.
    // The same private source session and read API used by the worker; no passwords.
    let missingQuery=supabaseAdmin.from("edd_package_ledger").select("station_code,tracking_id")
      .is("source->>ead",null).is("verification->>edd",null).is("source->>summaryCheckedAt",null)
      .gte("last_seen_at",new Date(Date.now()-7*86400000).toISOString()).order("station_code").order("tracking_id").limit(4500);
    if(codes)missingQuery=missingQuery.in("station_code",codes);
    const {data:missing}=rows.length ? await missingQuery : {data:[]};
    const idsByCode=new Map<string,string[]>();
    // Missing-date batches must lead: otherwise the first fifteen station groups
    // can repeatedly consume the bulk budget and starve later locations.
    for(const row of [...(missing??[]),...rows]) {
      const ids=idsByCode.get(row.station_code)??[];
      ids.push(row.tracking_id);idsByCode.set(row.station_code,ids);
    }
    const batches=[...idsByCode].flatMap(([code,values])=>{
      const unique=[...new Set(values)];return Array.from({length:Math.ceil(unique.length/300)},(_,i)=>({code,ids:unique.slice(i*300,(i+1)*300)}));
    });
    for (const {code,ids} of batches.slice(0,15)) {
      if (Date.now() > deadline-50000) break;
      const auth = sessions.has(code) ? sessions.get(code) : await eddSourceSession(code).catch(() => null);
      sessions.set(code, auth??null);
      if (!auth) continue;
      if (!ids.length) continue;
      try {
        const observations = await eddSourceSummaries(code,ids,auth);
        const observedAt=new Date().toISOString();
        const candidates=observations.map(value=>({trackingId:String(value.trackingId),state:value.currentPackageState||null,
          ead: typeof value.estimatedArrivalDate==="number" ? eddIstDate(new Date(value.estimatedArrivalDate).toISOString()) : null,
          promisedDeliveryDate:typeof value.promisedDeliveryDate==="number" ? eddIstDate(new Date(value.promisedDeliveryDate).toISOString()) : null,
          shipOption:value.shipOption||null,summaryCheckedAt:observedAt,
          // Empty string deliberately invalidates any older event clock. The
          // summary RPC strips nulls, which would otherwise retain old proof.
          stateUpdatedAt:typeof value.lastUpdatedTime === "number" && value.lastUpdatedTime > 1e12 && value.lastUpdatedTime <= Date.parse(observedAt) ? new Date(value.lastUpdatedTime).toISOString() : ""}));
        // Compare package-event times, not the time the summary batch was fetched.
        const priorRead=await supabaseAdmin.from("edd_package_ledger")
          .select("tracking_id,state:source->>state,stateUpdatedAt:source->>stateUpdatedAt,sourceDirection:source->>sourceDirection")
          .eq("station_code",code).in("tracking_id",ids);
        if(priorRead.error)throw new Error(priorRead.error.message);
        const previous=new Map((priorRead.data??[]).map(p=>[p.tracking_id,p]));
        const values=candidates.filter(value=>canApplyEddSummaryState(previous.get(value.trackingId)||{},value)).map(value=>{
          const prior=previous.get(value.trackingId);
          const newer=Date.parse(value.stateUpdatedAt)>Date.parse(prior?.stateUpdatedAt||"");
          return {...value,sourceDirection:newer?"":prior?.sourceDirection||""};
        });
        const {error:summaryError}=await supabaseAdmin.rpc("edd_apply_summaries",{p_station:code,p_rows:values,p_observed_at:observedAt});
        if(summaryError)throw new Error(summaryError.message);
        enriched+=values.length;
        for(const row of rows.filter(r=>r.station_code===code)) {
          const value=values.find(v=>v.trackingId===row.tracking_id);
          if(value) { row.source={...row.source,...Object.fromEntries(Object.entries(value).filter(([,v])=>v!=null)),ead:row.source.internalEAD||value.ead||row.source.ead};row.source_at=observedAt;freshSummaries.add(`${code}:${row.tracking_id}`); }
        }
      } catch (error) {
        if (error instanceof EddSourceBusyError) return { verified, reused, failed, enriched, enrichmentFailed,
          ingestFailed, paginationKeys: [...paginationKeys], checked: verified + reused + failed, busy: true, deferred: "live-refresh" };
        enrichmentFailed++;
      }
    }
    await Promise.all([0,1].map(async () => {
      while (cursor < rows.length && Date.now() < deadline) {
        const row = rows[cursor++];
        try {
          const needsCustody = /^(DELIVERY_FAILED|DELIVERY_ATTEMPTED|DELIVERY_REJECTED|REJECTED|UNDELIVERABLE|IN_TRANSIT|DEPARTED|OUT_FOR_DELIVERY|IN_TRANSIT_TO_CUSTOMER|IN_TRANSIT_CUSTOMER_TO_DS|PICKUP_DONE|MFN_PICKUP_DONE)$/.test(row.source.state || "") && row.verification?.auditCustody?.version !== 1;
          if (!needsCustody && eddCanReuseHistory({ ...row.source, verification: row.verification, verifiedAt: row.verified_at })) {
            const { error: reuseError } = await supabaseAdmin!.from("edd_package_ledger")
              .update({ next_check_at: eddNextCheckAt(row.source.state) })
              .eq("station_code", row.station_code).eq("tracking_id", row.tracking_id);
            if (reuseError) throw new Error(reuseError.message);
            reused++; continue; // Do not stamp a new history read that did not happen.
          }
          const auth=sessions.get(row.station_code);
          if(auth && freshSummaries.has(`${row.station_code}:${row.tracking_id}`)) {
            const result=await eddSourceHistory(row.tracking_id,auth);
            result.paginationKeys.forEach(value=>paginationKeys.add(value));
            const facts=eddHistoryFacts(result.history);
            const verification:EddVerification={auditCustody:auditCustodyEvidence({stationCode:row.station_code,packageStatus:row.source.state,lastUpdatedTime:row.source.stateUpdatedAt,history:result.history,historyComplete:result.historyComplete}),state:row.source.state,edd:row.source.ead||null,
              driverName:row.source.driverName||null,driverId:row.source.driverId||null,lastUpdatedAt:row.source_at,
              ...facts,historyComplete:facts.historyComplete&&result.historyComplete};
            const now=new Date();
            const {error:writeError}=await supabaseAdmin!.from("edd_package_ledger").update({verification:mergeEddVerification(row.verification,verification),verified_at:now.toISOString(),
              next_check_at:eddNextCheckAt(verification.state,now.getTime())})
              .eq("station_code",row.station_code).eq("tracking_id",row.tracking_id);
            if(writeError)throw new Error(writeError.message);
            verified++;continue;
          }
          const url = new URL(`${base}/api/admin/executive/edd/lookup`);
          url.searchParams.set("stationCode",row.station_code); url.searchParams.set("trackingId",row.tracking_id);
          const response = await fetch(url,{ headers: { "x-admin-key": key, Accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(12000) });
          if (response.status === 429) { failed++; cursor = rows.length; break; }
          if (!response.ok) throw new Error("Tracking source unavailable.");
          const body = await response.json();
          if (body.status !== "ok" || String(body.trackingId || "") !== row.tracking_id || !Array.isArray(body.history)) throw new Error("Tracking identity or history could not be verified.");
          const history = body.history.filter((e: unknown): e is PackageHistoryEvent => !!e && typeof e === "object" && typeof (e as PackageHistoryEvent).state === "string");
          const facts = eddHistoryFacts(history);
          const verification: EddVerification = { auditCustody: auditCustodyEvidence({...body,history,historyComplete:history.length === body.history.length && (body.historyComplete === true || (body.historyComplete == null && history.length < 20))}), state: body.packageStatus || null,
            edd: eddIstDate(body.estimatedArrivalTime) || eddIstDate(body.promisedDeliveryTime),
            driverName: body.driverName || null, driverId: body.driverId || null, routeStationCode: String(body.stationCode || "").toUpperCase() || null, lastUpdatedAt: body.lastUpdatedTime || null, ...facts,
            // The legacy worker returns at most 20 events without pagination metadata.
            historyComplete: facts.historyComplete && history.length === body.history.length && (body.historyComplete === true || (body.historyComplete == null && history.length < 20)) };
          const now = new Date();
          const { error: writeError } = await supabaseAdmin!.from("edd_package_ledger").update({ verification:mergeEddVerification(row.verification,verification), verified_at: now.toISOString(),
            next_check_at: eddNextCheckAt(verification.state,now.getTime()) })
            .eq("station_code",row.station_code).eq("tracking_id",row.tracking_id);
          if (writeError) throw new Error(writeError.message);
          verified++;
        } catch (error) {
          if (error instanceof EddSourceBusyError) { cursor = rows.length; break; }
          failed++;
        }
      }
    }));
    return { verified, reused, failed, enriched, enrichmentFailed, ingestFailed, paginationKeys:[...paginationKeys], checked: verified+reused+failed, busy: rows.length === 0 };
  } finally {
    await supabaseAdmin.from("edd_verification_lease").update({ expires_at: new Date().toISOString(), token: null }).eq("id",1).eq("token",token);
  }
}
