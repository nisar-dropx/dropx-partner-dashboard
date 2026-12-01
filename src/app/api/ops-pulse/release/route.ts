import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

// Public build identity only. No account, station or business data is exposed.
export function GET() {
  return NextResponse.json(
    { release: process.env.VERCEL_GIT_COMMIT_SHA || null },
    { headers: { "Cache-Control": "no-store, max-age=0" } },
  );
}
