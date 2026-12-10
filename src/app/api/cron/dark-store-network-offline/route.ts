import { NextResponse } from "next/server";
import { isEddCronHost } from "@/lib/ops-pulse/edd-cron-scope";
import {
  checkAndAlertOfflineStores,
  NETWORK_DEFAULT_COMPANY_ID
} from "@/lib/ops-pulse/ds-network-health";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Cron: runs every 15 minutes on OpsPulse.
 * Detects enrolled dark stores where ALL redundant monitoring PCs stopped reporting (>= 25m silent)
 * and sends a policy-gated WhatsApp PNG alert via Report Bot.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  if (secret && request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isEddCronHost(new URL(request.url).hostname)) {
    return NextResponse.json({ skipped: "Dark store network offline monitor runs on OpsPulse only" });
  }

  const url = new URL(request.url);
  const testMode = url.searchParams.get("test") === "1";
  const staleMinutes = Number(url.searchParams.get("staleMinutes") ?? 25) || 25;
  const companyId = process.env.NETWORK_MONITOR_COMPANY_ID?.trim() || NETWORK_DEFAULT_COMPANY_ID;

  try {
    const result = await checkAndAlertOfflineStores(companyId, { staleMinutes, testMode });
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to run offline store check.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
