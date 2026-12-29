import { NextResponse, type NextRequest } from "next/server";
import { getSession } from "@/lib/session";
import { OWNER_DID } from "@/lib/tiers/limits";
import { metricsAccess } from "@/lib/metrics/auth";
import { metricsToken } from "@/lib/config";
import { popfeedBackfillState, startPopfeedBackfill, stopPopfeedBackfill } from "@/lib/sources/popfeedBackfillServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The operator's one-shot Popfeed backfill (docs/operations.md "Popfeed
 * backfill"): POST starts it (or continues a stopped one; `?restart=1`
 * walks again from the start; `?max=N` stops after N repos), GET shows its
 * progress, DELETE stops it (it keeps its place; POST again continues). The owner's session or `Authorization: Bearer
 * $TVLOG_METRICS_TOKEN`, as /api/metrics; everyone else a bare 404.
 * Counts only.
 */
async function allowed(request: NextRequest): Promise<boolean> {
  let sessionDid: string | undefined;
  try {
    sessionDid = (await getSession()).did;
  } catch {
    sessionDid = undefined;
  }
  return (
    metricsAccess({ authorization: request.headers.get("authorization"), sessionDid, ownerDid: OWNER_DID, token: metricsToken() }) !== null
  );
}

const headers = { "Cache-Control": "no-store" };

export async function GET(request: NextRequest) {
  if (!(await allowed(request))) return new NextResponse("Not Found", { status: 404, headers });
  return NextResponse.json(popfeedBackfillState(), { headers });
}

export async function POST(request: NextRequest) {
  if (!(await allowed(request))) return new NextResponse("Not Found", { status: 404, headers });
  const p = request.nextUrl.searchParams;
  const max = Number(p.get("max"));
  const started = startPopfeedBackfill({
    restart: p.get("restart") === "1",
    ...(Number.isInteger(max) && max > 0 ? { maxRepos: max } : {}),
  });
  return NextResponse.json({ started, ...popfeedBackfillState() }, { status: started === "off" ? 409 : 202, headers });
}

export async function DELETE(request: NextRequest) {
  if (!(await allowed(request))) return new NextResponse("Not Found", { status: 404, headers });
  return NextResponse.json({ stopped: stopPopfeedBackfill(), ...popfeedBackfillState() }, { headers });
}
