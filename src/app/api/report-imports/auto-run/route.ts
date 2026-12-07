export const dynamic = "force-dynamic";
export const maxDuration = 300;

import { getAuthorization, hasPermission } from "@/lib/authorization";
import {
  isReportAutoSource,
  isReportAutoWorkerConfigured,
  isWorkforceAutoSource,
  isoWeekFromYmd,
  reportAutoFetchFile,
  reportAutoGet,
  reportAutoPost,
  type AutoRunResult,
  type WorkforceReadyResponse
} from "@/lib/report-auto-worker";

function todayIst(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
}

function yesterdayIst(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(
    new Date(Date.now() - 24 * 60 * 60 * 1000)
  );
}

function ymdOrNull(value: unknown): string | undefined {
  const raw = String(value ?? "").trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : undefined;
}

function addDaysYmd(ymd: string, days: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

type ImportOutcome = {
  imported?: number;
  skipped?: number;
  totalRows?: number;
  message: string;
};

function workerUploadsDirectly(sourceType: string) {
  return sourceType === "cashbook" || sourceType === "iocl_fuel" || sourceType === "bpcl_fuel";
}

/**
 * The worker only stages portal files in Supabase Storage; Import Master needs a
 * multipart POST from a logged-in session. Forward the caller's cookies so the
 * batch lands in the Upload log instead of waiting for a worker-side cookie.
 */
async function importWorkerArtifact(
  request: Request,
  args: { downloadPath?: string; sourceType: string; reportDate: string; stationCode?: string }
): Promise<ImportOutcome> {
  if (!args.downloadPath) {
    return { message: "Worker finished but returned no file to import. Use Manual upload." };
  }
  const file = await reportAutoFetchFile(args.downloadPath);
  const form = new FormData();
  form.set("source_type", args.sourceType);
  form.set("report_date", args.reportDate);
  if (args.stationCode) form.set("station_code", args.stationCode);
  form.set("file", new File([file.bytes], file.fileName, { type: file.mime }));

  const cookie = request.headers.get("cookie");
  const response = await fetch(new URL("/api/report-imports", request.url), {
    method: "POST",
    headers: cookie ? { cookie } : undefined,
    body: form,
    cache: "no-store"
  });
  const payload = (await response.json().catch(() => ({}))) as {
    error?: string;
    message?: string;
    imported?: number;
    skipped?: number;
    totalRows?: number;
  };
  if (!response.ok) {
    const error = new Error(payload.error || payload.message || `Import Master returned ${response.status}`) as Error & {
      status?: number;
    };
    error.status = response.status;
    throw error;
  }
  return {
    imported: payload.imported,
    skipped: payload.skipped,
    totalRows: payload.totalRows,
    message: payload.message || "Imported into Import Master."
  };
}

export async function POST(request: Request) {
  const authorization = await getAuthorization();
  if (!authorization) return Response.json({ error: "Login required." }, { status: 401 });
  if (!hasPermission(authorization, "imports", "add") && !hasPermission(authorization, "imports", "edit")) {
    return Response.json({ error: "Report import permission denied." }, { status: 403 });
  }
  if (!isReportAutoWorkerConfigured()) {
    return Response.json(
      { error: "Auto upload is not configured. Set REPORT_AUTO_WORKER_URL and REPORT_AUTO_ADMIN_KEY, or use Manual upload." },
      { status: 503 }
    );
  }

  const body = (await request.json().catch(() => ({}))) as {
    source_type?: string;
    report_date?: string;
    station_code?: string;
  };
  const sourceType = String(body.source_type || "").trim();
  if (!isReportAutoSource(sourceType)) {
    return Response.json(
      { error: "Auto upload is not available for this report. Use Manual upload." },
      { status: 400 }
    );
  }

  // Every source on this shared reportDate path (IOCL/BPCL fuel portals,
  // delivered shipment detail, Cashbook) only ever has the PRIOR day's data
  // ready — whatever calendar date the checklist/uploader is looking at,
  // the source's real data for that day lands one day later. So always
  // shift back one day from whatever was sent, not only when "today" was
  // picked — picking a past date for backfill must shift too, or it
  // silently fetches the wrong (one-day-late) data. The 5 workforce-supp
  // sources (amazon_shipments, daily_edsp_metrics, da_inapp_onboarding,
  // edsp_outstanding_cash, edsp_sls_scorecard) and amazon_hawkeye_daily
  // don't take this path at all — they resolve their own date/isoWeek
  // separately below and must NOT be shifted here.
  const requestedDate = ymdOrNull(body.report_date) || yesterdayIst();
  const reportDate = addDaysYmd(requestedDate, -1);

  try {
    if (isWorkforceAutoSource(sourceType)) {
      const isoWeek = isoWeekFromYmd(ymdOrNull(body.report_date) || todayIst());
      const ready = await reportAutoGet<WorkforceReadyResponse>(
        "/api/admin/reports/workforce-supp/ready",
        { isoWeek, reportId: sourceType }
      );
      if (ready.alreadyUploaded) {
        return Response.json({
          ok: true,
          sourceType,
          ready: true,
          isoWeek: isoWeek || ready.isoWeek,
          alreadyUploaded: true,
          message: `${sourceType} is already imported for ${isoWeek || ready.isoWeek} today.`
        });
      }
      if (!ready.ready) {
        return Response.json(
          {
            ok: false,
            sourceType,
            ready: false,
            isoWeek: isoWeek || ready.isoWeek,
            error:
              ready.reason
              || "Amazon has not published today’s weekly-supp files yet (formattedCreationDate). Use Manual upload or retry after 8am–3pm."
          },
          { status: 409 }
        );
      }
      const run = await reportAutoPost<{ ok: boolean; run?: { id?: string }; isoWeek?: string }>(
        "/api/admin/reports/workforce-supp/run",
        { isoWeek, reportId: sourceType, expectedReportDate: reportDate, forceNew: true }
      );
      // The worker's own runWorkforceSuppNetwork already pushes this file
      // into Import Master itself (via its DASHBOARD_IMPORT_SERVICE_KEY,
      // same mechanism BPCL/IOCL/Cashbook use) — verified live 2026-09-11.
      // Don't import it again here; that would double-import the same
      // file on every manual "Auto upload" click.
      const week = run.isoWeek || ready.isoWeek || isoWeek;
      const result: AutoRunResult = {
        ok: true,
        sourceType,
        runId: run.run?.id,
        isoWeek: week,
        ready: true,
        message: `${sourceType} auto run started for ${week}. Check Upload log for the Import Master batch.`
      };
      return Response.json(result);
    }

    if (sourceType === "delivered_shipment_detail") {
      const run = await reportAutoPost<{
        ok: boolean;
        done?: boolean;
        reportDate?: string;
        lastStationCode?: string | null;
        run?: {
          id?: string;
          status?: string;
          stationsOk?: number;
          stationsFailed?: number;
          stationsTotal?: number;
        };
      }>("/api/admin/reports/delivered-shipment/refresh", {
        reportDate,
        // Resume the same in-flight run for the date instead of starting over
        // and re-uploading stations that already finished.
        forceNew: false,
        processTicks: 1
      });
      const runId = run.run?.id;
      const result: AutoRunResult = {
        ok: true,
        sourceType,
        runId,
        reportDate: run.reportDate || reportDate,
        done: Boolean(run.done),
        lastStationCode: run.lastStationCode ?? null,
        stationsOk: run.run?.stationsOk,
        stationsFailed: run.run?.stationsFailed,
        stationsTotal: run.run?.stationsTotal,
        status: run.run?.status,
        statusUrl: runId
          ? `/api/admin/reports/delivered-shipment/status?reportDate=${encodeURIComponent(run.reportDate || reportDate)}&runId=${encodeURIComponent(runId)}`
          : undefined,
        message: run.done
          ? `Delivered data finished for ${run.reportDate || reportDate}.`
          : `Fetching ${run.lastStationCode || "next station"}…`
      };
      return Response.json(result);
    }

    if (sourceType === "amazon_hawkeye_daily" || sourceType === "qc_store_health_daily") {
      // Not date-scoped — the worker polls Gmail for new messages and uploads
      // whatever it finds, same as its 15-min cron. Clicking Auto upload just
      // runs that check immediately. Store Health accepts multiple PDFs per mail;
      // the PDF parser itself sets the performance (D-2) date.
      const tickPath =
        sourceType === "qc_store_health_daily"
          ? "/api/admin/reports/store-health-scorecard/tick"
          : "/api/admin/reports/hawkeye-daily/tick";
      const label = sourceType === "qc_store_health_daily" ? "Store Health" : "Hawkeye";
      const tick = await reportAutoPost<{
        ok: boolean;
        checked: number;
        processed: number;
        results: Array<{
          messageId: string;
          subject: string;
          ok: boolean;
          reason?: string;
          fileName?: string;
          upload?: { ok: boolean; reason?: string };
        }>;
        reason?: string;
      }>(tickPath, {});
      if (!tick.ok) {
        return Response.json(
          { ok: false, sourceType, error: tick.reason || `${label} Gmail check failed.` },
          { status: 502 }
        );
      }
      const succeeded = tick.results.filter((r) => r.ok);
      const failed = tick.results.filter((r) => !r.ok);
      const nothingNewMessage =
        sourceType === "amazon_hawkeye_daily"
          ? `Checked ${tick.checked} recent email${tick.checked === 1 ? "" : "s"} — nothing new to upload. If today's report arrived via Amazon's secure attachment link (not a direct attachment), download the file manually and use Manual upload.`
          : `Checked ${tick.checked} recent email${tick.checked === 1 ? "" : "s"} — nothing new to upload.`;
      const message =
        tick.results.length === 0
          ? nothingNewMessage
          : `${succeeded.length} of ${tick.results.length} new ${label} file${tick.results.length === 1 ? "" : "s"} imported.${
              failed.length ? ` ${failed.length} failed: ${failed.map((r) => r.reason).filter(Boolean).join("; ").slice(0, 300)}` : ""
            }`;
      const result: AutoRunResult = {
        ok: failed.length === 0,
        sourceType,
        imported: succeeded.length,
        skipped: 0,
        totalRows: tick.results.length,
        message
      };
      return Response.json(result, { status: failed.length && succeeded.length === 0 ? 502 : 200 });
    }

    // IOCL/BPCL/Cashbook all run directly on the worker now — no office-PC
    // agent, no browser, no extension. IOCL/BPCL are pure HTTPS calls
    // (ZenRows only harvests IOCL's reCAPTCHA v3 token; everything else,
    // including all of BPCL, is a plain authenticated fetch).
    const path =
      sourceType === "iocl_fuel"
        ? "/api/admin/reports/iocl-fuel/run"
        : sourceType === "bpcl_fuel"
          ? "/api/admin/reports/bpcl-fuel/run"
          : "/api/admin/reports/cashbook/run";
    const run = await reportAutoPost<{
      ok?: boolean;
      error?: string;
      reportDate?: string;
      downloadPath?: string;
      clientPortal?: boolean;
      upload?: { ok?: boolean; reason?: string; skipped?: boolean } | null;
      run?: { id?: string; error?: string | null };
    }>(path, { reportDate, forceNew: true });
    if (run.error || run.run?.error) {
      return Response.json(
        { ok: false, sourceType, reportDate, error: run.error || run.run?.error },
        { status: 502 }
      );
    }
    const effectiveDate = run.reportDate || reportDate;
    if (workerUploadsDirectly(sourceType) && (run.upload?.ok || run.upload?.skipped)) {
      const result: AutoRunResult = {
        ok: true,
        sourceType,
        runId: run.run?.id,
        reportDate: effectiveDate,
        message:
          run.upload?.skipped
            ? `${sourceType} auto run completed for ${effectiveDate}. Worker upload already existed in Import Master, so the dashboard skipped a duplicate import.`
            : `${sourceType} auto run completed for ${effectiveDate}. Worker uploaded the file directly into Import Master.`
      };
      return Response.json(result);
    }
    const imported = await importWorkerArtifact(request, {
      downloadPath: run.downloadPath,
      sourceType,
      reportDate: effectiveDate
    });
    const result: AutoRunResult = {
      ok: true,
      sourceType,
      runId: run.run?.id,
      reportDate: effectiveDate,
      imported: imported.imported,
      skipped: imported.skipped,
      totalRows: imported.totalRows,
      message: `${sourceType} auto run completed for ${effectiveDate}. ${imported.message}`
    };
    return Response.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = (err as { status?: number }).status === 409 ? 409 : 502;
    return Response.json({ ok: false, sourceType, reportDate, error: message }, { status });
  }
}
