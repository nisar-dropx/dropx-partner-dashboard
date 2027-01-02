import { loadWorkedIdCaseHistory } from "@/lib/worked-id-case-history";
import { getAuthorization, hasPermission } from "@/lib/authorization";
import { currentProviderMappingPageCode } from "@/lib/provider-mapping-access";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { loadWorkedIdReview } from "@/lib/worked-id-review-data";
import { loadWorkedIdProviderActivity } from "@/lib/worked-id-provider-activity";
import { loadWorkedIdPerformers } from "@/lib/worked-id-performer";
import { workedIdReadBatches } from "@/lib/worked-id-read";
import { readAllRows } from "@/lib/supabase-pagination";
import { workedIdMonth, workedIdErrorMessage } from "@/lib/worked-id-review";
import { refreshWorkforcePayoutPublicationJobs } from "@/lib/workforce-payout-publication-refresh";
import { workedIdTrainingRouting } from "@/lib/worked-id-training-routing";
import { loadWorkforcePayoutRows } from "@/lib/workforce-payout-loader";
export const dynamic = "force-dynamic";
export const maxDuration = 300;
const headers = { "Cache-Control": "private, no-store" };
async function access(
  station: string,
  edit = false,
  provided?: Awaited<ReturnType<typeof getAuthorization>>,
) {
  const a = provided || (await getAuthorization());
  if (
    !a?.companyId ||
    !hasPermission(
      a,
      currentProviderMappingPageCode(),
      edit ? "edit" : "access",
    )
  )
    throw Error("Access denied.");
  if (
    !/^[0-9a-f-]{36}$/i.test(station) ||
    (!a.hasAllLocationAccess &&
      !a.isMasterOwner &&
      a.roleCode !== "OWNER" &&
      !a.locationScopeIds.includes(station))
  )
    throw Error("Location access denied.");
  return a;
}
export async function GET(req: Request) {
  try {
    const p = new URL(req.url).searchParams,
      stationIds = [
        ...new Set(
          (p.get("stations") || p.get("station") || "")
            .split(",")
            .filter(Boolean),
        ),
      ],
      a = await access(stationIds[0] || ""),
      period = workedIdMonth(p.get("month") || "");
    if (stationIds.length > 200) throw Error("Too many locations.");
    for (const station of stationIds) {
      if (
        !/^[0-9a-f-]{36}$/i.test(station) ||
        (!a.hasAllLocationAccess &&
          !a.isMasterOwner &&
          a.roleCode !== "OWNER" &&
          !a.locationScopeIds.includes(station))
      )
        throw Error("Location access denied.");
    }
    if (p.get("mode") === "history") {
      if (!supabaseAdmin || stationIds.length !== 1) throw Error("Select one review case.");
      return Response.json(await loadWorkedIdCaseHistory(
        supabaseAdmin, a.companyId!, a.hasAllLocationAccess || a.isMasterOwner || a.roleCode === "OWNER" ? null : a.locationScopeIds,
        stationIds[0], p.get("worker") || "", period, p,
      ), { headers });
    }
    if (p.get("provider")) {
      if (stationIds.length !== 1) throw Error("Select one station for provider activity.");
      return Response.json(await loadWorkedIdProviderActivity(a.companyId!, stationIds[0], p.get("provider")!, period.from, period.to,
        a.hasAllLocationAccess||a.isMasterOwner||a.roleCode==='OWNER'?null:a.locationScopeIds), { headers });
    }
    if (p.get("worker")) {
      const worker = p.get("worker")!;
      if (!/^[0-9a-f-]{36}$/i.test(worker)) throw Error("Invalid associate.");
      if (p.get("mode") === "performer") {
        const date=p.get("date")||"";
        const dates=p.has('dates')?[...new Set((p.get('dates')||'').split(','))]:undefined;
        if(stationIds.length!==1 || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date<period.from || date>period.to) throw Error("Select one station and a date in this month.");
        if(dates&&(!dates.length||dates.length>31||dates.some(d=>!/^\d{4}-\d{2}-\d{2}$/.test(d)||d<period.from||d>period.to)))throw Error('Select 1–31 dates in this month.');
        return Response.json(await loadWorkedIdPerformers(a.companyId!,stationIds[0],worker,date,a.userId,
          a.hasAllLocationAccess||a.isMasterOwner||a.roleCode==='OWNER'?null:a.locationScopeIds,dates),{headers});
      }
      if (p.get("mode") === "evidence") {
        let evidenceStations = a.locationScopeIds;
        if (a.hasAllLocationAccess || a.isMasterOwner || a.roleCode === "OWNER") {
          if (!supabaseAdmin) throw Error("Database unavailable.");
          const stations = await readAllRows(supabaseAdmin.from("stations").select("id").eq("company_id", a.companyId!).order("id"));
          if (stations.error || !stations.data) throw Error("Location evidence unavailable. Retry.");
          evidenceStations = stations.data.map(s => s.id);
        }
        return Response.json(
          await loadWorkedIdReview(
            a.companyId!,
            [...new Set([...stationIds, ...evidenceStations])],
            period.from,
            period.to,
            a.userId,
            worker,
            p.get("scope") === "daily",
            p.get("scope") === "delivery_without_punch",
            p.get("scope") === "low_delivery",
          ),
          { headers },
        );
      }
      const calculated = await loadWorkforcePayoutRows(
        a.companyId!,
        { ...a, hasAllLocationAccess: false, locationScopeIds: stationIds },
        period.from,
        period.to,
        { workforceIds: [worker], includeLossRecoveries: false, includeReviewShipments: true },
      );
      if (calculated.error) throw Error(calculated.error);
      return Response.json(
        {
          pay: calculated.rows.map((r) => ({
            stationId: r.locationId,
            method: r.paymentMethod,
            available: r.paymentDetailsAvailable,
            status: r.status,
            days: r.dailyBreakdown,
          })),
        },
        { headers },
      );
    }
    return Response.json(
      await loadWorkedIdReview(
        a.companyId!,
        stationIds,
        period.from,
        period.to,
        a.userId,
        undefined,
        p.get("scope") === "daily",
        p.get("scope") === "delivery_without_punch",
        p.get("scope") === "low_delivery",
      ),
      { headers },
    );
  } catch (e) {
    return Response.json(
      { error: workedIdErrorMessage(e, "Could not load review.") },
      { status: 400, headers },
    );
  }
}
export async function POST(req: Request) {
  try {
    if (req.headers.get("origin") !== new URL(req.url).origin)
      throw Error("Origin check failed.");
    const p = await req.json();
    const entries = Array.isArray(p.entries) ? p.entries : [p];
    const importing=p.mode==='import_batch';
    const punchImport=importing&&p.scope==='exceptions';
    if(importing&&p.scope&&!['exceptions','delivery_without_punch'].includes(p.scope))throw Error('Choose a supported bulk review section.');
    if (entries.length < 1 || entries.length > (importing?200:31))
      throw Error(importing?"Select 1–200 day updates.":"Select 1–31 days.");
    const selectedMonth = workedIdMonth(String(entries[0]?.date || "").slice(0, 7));
    if (entries.some((e: any) => String(e.date) < selectedMonth.from || String(e.date) > selectedMonth.to))
      throw Error("Select work dates within one payout month.");
    const a = await access(String(entries[0].stationId));
    if (a.readOnly) throw Error("Read-only access cannot save reviews.");
    if (!supabaseAdmin) throw Error("Database unavailable.");
    const stationIds = [
      ...new Set(entries.map((e: any) => String(e.stationId))),
    ] as string[];
    const routing = entries.some((e:any)=>['training','approve_training','reject_training'].includes(e.decision))?await workedIdTrainingRouting(a.companyId!, stationIds):()=>({userIds:[] as string[],names:[] as string[]});
    const clean = [];
    for (const e of entries) {
      const approval = ["approve_training", "reject_training"].includes(
        e.decision,
      );
      await access(String(e.stationId), !approval, a);
      const item: any = {
        workerId: e.workerId,
        stationId: e.stationId,
        date: e.date,
        version: e.version,
        decision: e.decision,
        reason: e.reason,
        shares: e.shares || [],
        buddySourceId: e.buddySourceId,
        attendanceAdjustments: e.attendanceAdjustments,
        sources: p.mode === 'assign_performer_batch' || importing ? e.sources : undefined,
        workflow: punchImport ? 'punch' : undefined,
      };
      if (e.decision === "training") {
        const route = routing(e.stationId, a.userId);
        item.approverIds = route.userIds;
        item.approverNames = route.names;
        if (!route.userIds.length)
          throw Error(
            "No different Cluster Manager/AOM with an active login is configured for this station.",
          );
      }
      if (approval) {
        const t = await supabaseAdmin
          .from("workforce_buddy_training_requests")
          .select("requested_by,approver_ids,status")
          .eq("company_id", a.companyId!)
          .eq("workforce_id", e.workerId)
          .eq("station_id", e.stationId)
          .eq("work_date", e.date)
          .single();
        if (
          t.error ||
          t.data.requested_by === a.userId ||
          !t.data.approver_ids.includes(a.userId) ||
          !routing(e.stationId, t.data.requested_by).userIds.includes(a.userId)
        )
          throw Error(
            "Only the assigned Cluster Manager/AOM may decide training; self-approval is blocked.",
          );
      }
      clean.push(item);
    }
    if (clean.some(e => e.decision === "other_present") && (p.scope !== "exceptions" || importing || p.mode))
      throw Error("Other - Mark Present is available in the punch review form.");
    if (importing) {
      // The workbook is editable. Require the original report evidence again
      // here. The RPC checks current ownership, quantities and versions under lock.
      const edited = new Set<string>();
      const existing = new Set<string>();
      for (const e of clean) {
        const day = e.workerId + "|" + e.date;
        if (edited.has(day)) throw Error("Keep one update per associate and date.");
        edited.add(day);
        if (!Number.isInteger(e.version) || e.version < 0) throw Error("Download a fresh template to check the saved review.");
        if (e.version > 0) existing.add(String(e.workerId));
        const reports = punchImport ? e.shares : e.sources || [];
        const other = punchImport ? e.sources || [] : e.shares;
        if (!Array.isArray(reports) || !Array.isArray(other) || other.length ||
            (e.decision !== "worked" ? reports.length : punchImport ? reports.length !== 1 : !reports.length || reports.length > 10) ||
            reports.some((s: any) => punchImport
              ? !(s?.source_shipment_id && s.expected_owner && s.expected_report_station && s.expected_provider &&
                  s.expected_client && s.source_counts && s.quantities && typeof s.owner_worked === "boolean")
              : !(s?.id && s.expectedOwner && s.counts && s.available && typeof s.ownerWorked === "boolean")))
          throw Error(e.date + " · Delivery details are incomplete. Download a fresh template.");
      }
      // The single-ID workbook cannot replace an existing set of shares.
      const pages = existing.size ? await workedIdReadBatches([...existing], 50, ids => readAllRows(supabaseAdmin!
        .from("workforce_worked_id_reviews").select("id,workforce_id,work_date")
        .eq("company_id", a.companyId!).eq("decision", "worked").in("workforce_id", ids)
        .gte("work_date", selectedMonth.from).lte("work_date", selectedMonth.to).order("id"))) : [];
      if (pages.some(page => page.error)) throw Error("Could not check existing allocations. Refresh and retry.");
      if (pages.some(page => page.data?.some(r => edited.has(r.workforce_id + "|" + r.work_date))))
        throw Error("A selected day already has an ID allocation. Check it in individual review.");
    }
    const shared = clean.flatMap(e => (e.decision === "worked" ? e.shares : []).map((s: any) => ({ id: s.source_shipment_id, date: e.date })));
    if (shared.length) {
      const ids = [...new Set(shared.map(s => s.id))];
      const pages = await workedIdReadBatches(ids, 100, async batch => await supabaseAdmin!.from("cps_shipment_daily").select("id,station_code,work_date").eq("company_id", a.companyId!).in("id", batch));
      const sources = pages.flatMap(page => page.data || []);
      if (pages.some(page => page.error) || sources.length !== ids.length || shared.some(s => !sources.some(r => r.id === s.id && r.work_date === s.date))) throw Error("Source delivery evidence changed. Refresh before saving.");
      const codes = [...new Set(sources.map(s => s.station_code))];
      const stations = await supabaseAdmin.from("stations").select("id,station_code").eq("company_id", a.companyId!).in("station_code", codes);
      if (stations.error || new Set(stations.data.map(s => s.station_code)).size !== codes.length) throw Error("Source station unavailable.");
      for (const station of stations.data) await access(station.id, true, a);
    }
    let result;
    if (p.mode === "reopen_split") {
      const [first,second]=clean;
      if(clean.length!==2 || first.date!==second.date || first.workerId===second.workerId ||
        clean.some(e=>e.decision!=="reopened" || !Number.isInteger(e.version) || e.shares.length) ||
        !p.source?.id || !p.reportStationId || p.confirmed!==true || typeof p.preview!=="boolean" ||
        (p.preview && p.scope!=="daily")) throw Error("Confirm reopening both workers for one report and date.");
      await access(p.reportStationId,true,a);
      result=await supabaseAdmin.rpc("reopen_worked_id_split",{
        p_company:a.companyId,p_actor:a.userId,p_date:first.date,p_station:p.reportStationId,
        p_source:p.source.id,p_reason:first.reason,p_preview:p.preview,
        p_workers:clean.map(({workerId,stationId,version})=>({workerId,stationId,version})),
      });
    }else if (p.mode === "split_performers") {
      const [first,second]=clean;
      if (clean.length !== 2 || first.date !== second.date || first.workerId === second.workerId ||
          clean.some(e=>e.decision!=="worked" || !Number.isInteger(e.version) || e.shares.length) ||
          !Number.isInteger(p.ownerVersion) || typeof p.ownerWorked!=="boolean" || !p.source?.id ||
          p.confirmed !== true || !p.ownerId || !p.reportStationId || p.preview)
        throw Error("Confirm two different workers for one report and date.");
      await access(p.reportStationId,true,a);
      // Both worker stations have passed edit checks. The RPC locks the
      // actual import and requires this exact authorized report station.
      result=await supabaseAdmin.rpc("split_worked_id_report",{
        p_company:a.companyId,p_actor:a.userId,p_date:first.date,p_station:p.reportStationId,
        p_owner:p.ownerId,p_version:p.ownerVersion,p_source:p.source,p_reason:first.reason,
        p_workers:clean.map(({workerId,stationId,version})=>({workerId,stationId,version})),
        p_owner_worked:p.ownerWorked,
      });
    }else if(p.mode==='assign_performer_batch'||importing){
      if(clean.some(e=>!Array.isArray(punchImport?e.shares:(e.sources||[]))))throw Error('Select the source IDs again before validating.');
      const evidenceSources=(e:any)=>punchImport?(e.shares||[]).map((s:any)=>({id:s.source_shipment_id})):(e.sources||[]);
      const sources=clean.flatMap(evidenceSources);
      if(clean.some(e=>!(importing?['confirmed_work','not_worked','reopened','worked']:['confirmed_work','worked']).includes(e.decision)||(e.decision==='worked'&&(!evidenceSources(e).length||evidenceSources(e).length>10))))throw Error('Choose a worker and source IDs for each date.');
      if(sources.length){
        const ids=[...new Set(sources.map(s=>s.id))];
        const pages=await workedIdReadBatches(ids,100,async batch=>await supabaseAdmin!.from('cps_shipment_daily').select('id,station_code,work_date').eq('company_id',a.companyId!).in('id',batch));
        const evidence={error:pages.find(p=>p.error)?.error,data:pages.flatMap(p=>p.data||[])};
        if(evidence.error||evidence.data.length!==ids.length||clean.some(e=>evidenceSources(e).some((s:any)=>!evidence.data.some(r=>r.id===s.id&&r.work_date===e.date))))throw Error('Source delivery evidence changed. Refresh before saving.');
        const codes=[...new Set(evidence.data.map(s=>s.station_code))];
        const sourceStations=await supabaseAdmin.from('stations').select('id,station_code').eq('company_id',a.companyId!).in('station_code',codes);
        if(sourceStations.error||new Set(sourceStations.data.map(s=>s.station_code)).size!==codes.length)throw Error('Source station unavailable.');
        for(const st of sourceStations.data)await access(st.id,true,a);
      }
      result=importing?await supabaseAdmin.rpc('save_worked_id_import_batch',{p_company:a.companyId,p_actor:a.userId,p_entries:clean,p_preview:p.preview!==false}):await supabaseAdmin.rpc('assign_worked_id_performer_batch',{p_company:a.companyId,p_actor:a.userId,p_entries:clean});
    }else if (p.mode === "assign_performer") {
      if(clean.length!==1 || !Array.isArray(p.sources) || p.sources.length<1 || p.sources.length>10) throw Error("Select one date and its source IDs.");
      const sourceRows=await supabaseAdmin.from('cps_shipment_daily').select('id,station_code').eq('company_id',a.companyId!).eq('work_date',clean[0].date).in('id',p.sources.map((s:any)=>s.id));
      if(sourceRows.error || sourceRows.data.length!==p.sources.length)throw Error('Source delivery evidence changed. Refresh before saving.');
      const sourceStations=await supabaseAdmin.from('stations').select('id').eq('company_id',a.companyId!).in('station_code',sourceRows.data.map(s=>s.station_code));
      if(sourceStations.error || !sourceStations.data.length)throw Error('Source station unavailable.');
      for(const st of sourceStations.data)await access(st.id,true,a);
      const e=clean[0];
      result=await supabaseAdmin.rpc('assign_worked_id_performer',{p_company:a.companyId,p_actor:a.userId,p_worker:e.workerId,p_station:e.stationId,p_date:e.date,p_version:e.version,p_reason:e.reason,p_sources:p.sources});
    } else result = await supabaseAdmin.rpc(
      p.scope === "daily"
        ? p.preview === true
          ? "validate_daily_id_usage_batch"
          : "save_daily_id_usage_batch"
        : p.crossStation === true && p.scope === "exceptions" ? "save_worked_id_station_batch"
        : ["delivery_without_punch","low_delivery"].includes(p.scope) ? "save_worked_delivery_review_batch" : "save_workforce_worked_id_batch",
      {
        p_company: a.companyId,
        p_actor: a.userId,
        p_entries: clean,
      },
    );
    if (result.error) throw Error(result.error.message);
    if ((p.scope === "daily" && p.preview === true)||(importing&&p.preview!==false))
      return Response.json(
        {
          validated: true,
          affectedCount: new Set(result.data.affected_workforce_ids || []).size,
        },
        { headers },
      );
    let warning = "";
    try {
      const period = selectedMonth;
      const refreshed = await refreshWorkforcePayoutPublicationJobs({
        // Server refresh may include the same person's prior/later station in
        // this month. Only summary status is returned to the scoped reviewer.
        companyId: a.companyId!,
        workforceIds: result.data.affected_workforce_ids,
        periodStart: period.from,
        periodEnd: period.to,
        deadlineAtMs: Date.now() + 45000,
        limit: 10,
      });
      if (
        !refreshed.queueStatusChecked || refreshed.failed ||
        refreshed.remainingUnfinished ||
        refreshed.warnings.length
      )
        warning =
          "Saved. Published payout refresh is pending; check Workforce Payouts before release.";
    } catch {
      warning =
        "Saved. Published payout refresh is pending; check Workforce Payouts before release.";
    }
    return Response.json(
      {
        review: result.data,
        message:
          warning ||
          "Saved for live payout. Related checks use this decision. Check Final updates for publication status.",
      },
      { headers },
    );
  } catch (e) {
    return Response.json(
      { error: workedIdErrorMessage(e, "Review was not saved.") },
      { status: 400, headers },
    );
  }
}
