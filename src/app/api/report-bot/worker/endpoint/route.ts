import { NextResponse } from "next/server";
import { settingsForWorkerRequest } from "@/lib/report-bot/settings";

export const dynamic = "force-dynamic";

/**
 * The URL of the Report Bot worker that is active right now. The worker moves between hosting
 * accounts (see docs/render-failover.md), so station scripts and the Chrome extension ask here
 * instead of keeping an address that goes stale. Same bearer token as the worker itself.
 */
export async function GET(request: Request) {
  let settings;
  try {
    settings = await settingsForWorkerRequest(request);
  } catch {
    return NextResponse.json({ error: "Temporarily unavailable" }, { status: 503 });
  }
  if (!settings) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json({ worker_url: settings.worker_url }, { headers: { "cache-control": "no-store" } });
}
