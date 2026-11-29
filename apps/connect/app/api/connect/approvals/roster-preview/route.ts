import { NextResponse } from "next/server";
import { requireConnectAccount, type ConnectAccount } from "../../../../../src/lib/connect-auth";
import { loadConnectRosterFullPreview } from "../../../../../src/lib/connect-manager-approvals";
import { userFacingError } from "../../../../../src/lib/user-facing-error";

function clean(value: unknown) { return String(value ?? "").trim(); }

async function selectedAccount(request: Request): Promise<ConnectAccount> {
  const url = new URL(request.url);
  const accountId = clean(url.searchParams.get("accountId"));
  const profileType = clean(url.searchParams.get("profileType"));
  if (!accountId || !profileType) throw new Error("Account is required.");
  if (profileType !== "user" && profileType !== "employee" && profileType !== "contractor") throw new Error("Approvals are not available for this account.");
  return requireConnectAccount(profileType as ConnectAccount["profileType"], accountId);
}

export async function GET(request: Request) {
  try {
    const account = await selectedAccount(request);
    const planId = clean(new URL(request.url).searchParams.get("planId"));
    if (!planId) return NextResponse.json({ error: "planId is required." }, { status: 400 });
    const result = await loadConnectRosterFullPreview(account, planId);
    if (!result.ok) return NextResponse.json({ error: result.message }, { status: 400 });
    return NextResponse.json(result.preview, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return NextResponse.json({ error: userFacingError(error, "Unable to load the roster.") }, { status: 400 });
  }
}
