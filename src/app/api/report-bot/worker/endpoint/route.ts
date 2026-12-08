import { NextResponse } from "next/server";
import { reportBotDb, settingsForWorkerRequest } from "@/lib/report-bot/settings";
import { workerEndpointPayload } from "@/lib/render-failover/known-bots";

export const dynamic = "force-dynamic";

/**
 * Active Report Bot worker URL plus ordered Render A/B fallbacks.
 * Station scripts and the Site Summary extension ask here so moving between
 * Render accounts (see docs/render-failover.md) needs no local URL edits.
 * Same bearer token as the worker itself.
 */
export async function GET(request: Request) {
  let settings;
  try {
    settings = await settingsForWorkerRequest(request);
  } catch {
    return NextResponse.json({ error: "Temporarily unavailable" }, { status: 503 });
  }
  if (!settings) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let activeProvider: string | null = null;
  let publishedBotUrl: string | null = null;
  try {
    const { data } = await reportBotDb()
      .from("render_failover_state")
      .select("active_provider,endpoints")
      .eq("id", 1)
      .maybeSingle();
    activeProvider = data?.active_provider ?? null;
    const endpoints = data?.endpoints && typeof data.endpoints === "object" ? data.endpoints : {};
    publishedBotUrl = typeof endpoints.bot_url === "string" ? endpoints.bot_url : null;
  } catch {
    // Fallbacks still work from the known A/B catalog when state is unreadable.
  }

  const payload = workerEndpointPayload({
    workerUrl: settings.worker_url,
    publishedBotUrl,
    activeProvider,
  });

  return NextResponse.json(payload, { headers: { "cache-control": "no-store" } });
}
