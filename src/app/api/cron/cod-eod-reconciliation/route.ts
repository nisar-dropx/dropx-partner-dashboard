import { NextResponse } from "next/server";
import { runCodEodReconciliation } from "@/lib/ops-pulse/cod-eod-runner";
import { isEddCronHost } from "@/lib/ops-pulse/edd-cron-scope";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * EOD cash reconciliation + RTS completion alerts.
 * ?test=1  — always Dark Store Testing (120363429732355530@g.us)
 * ?force=1 — run outside schedule windows
 * ?debug=1 — include per-station evaluation summary
 * ?station=CODE — optional station filter (repeatable / comma-separated)
 */
export async function GET(request: Request) {
  if (!isEddCronHost(new URL(request.url).hostname)) {
    return NextResponse.json({ skipped: "COD EOD reconciliation runs on OpsPulse only" });
  }

  const secret = process.env.CRON_SECRET?.trim();
  if (secret && request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const url = new URL(request.url);
  const testMode = url.searchParams.get("test") === "1";
  const forceMode = url.searchParams.get("force") === "1";
  const debugMode = url.searchParams.get("debug") === "1";
  const stationFilter = [
    ...url.searchParams.getAll("station"),
    ...(url.searchParams.get("stations") || "").split(","),
  ].map((value) => value.trim()).filter(Boolean);

  try {
    const result = await runCodEodReconciliation({
      testMode,
      forceMode,
      debugMode,
      locationFilter: stationFilter.length ? stationFilter : undefined,
    });
    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "EOD reconciliation cron failed." },
      { status: 500 }
    );
  }
}
