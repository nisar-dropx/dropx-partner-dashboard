import { randomUUID } from "crypto";
import { NextResponse } from "next/server";
import { isEddCronHost } from "@/lib/ops-pulse/edd-cron-scope";
import { ConfigError } from "@/lib/render-failover/config";
import { runTick } from "@/lib/render-failover/orchestrator";
import { buildDeps } from "@/lib/render-failover/runtime";
import { reportBotDb } from "@/lib/report-bot/settings";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Every 5 minutes. Outside the 01:00-03:00 IST window this is one lock write and one read, unless a
 * switch is in progress, which is always continued. See src/lib/render-failover and
 * docs/render-failover.md. Results never include secrets, only usage figures and decisions.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isEddCronHost(new URL(request.url).hostname)) return NextResponse.json({ skipped: "Render failover runs on OpsPulse only" });

  try {
    const deps = buildDeps({ env: process.env, db: reportBotDb(), owner: `cron-${randomUUID()}`, deadlineMs: Date.now() + 240_000 });
    const result = await runTick(deps);
    if (result.status === "error") console.error("[render-failover]", result.message);
    return NextResponse.json(result, { status: result.status === "error" ? 500 : 200 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Render failover failed";
    console.error("[render-failover]", message);
    return NextResponse.json({ status: "error", message }, { status: error instanceof ConfigError ? 500 : 502 });
  }
}
