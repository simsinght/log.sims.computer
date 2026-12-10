import { NextResponse, type NextRequest } from "next/server";
import { getSession } from "@/lib/session";
import { OWNER_DID } from "@/lib/tiers/limits";
import { metricsAnswer } from "@/lib/metrics/api";
import { metricsDisabledReason, metricsHistory, metricsSampler } from "@/lib/metrics/server";
import { metricsToken } from "@/lib/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Resource metrics (docs/architecture.md "Resource metrics"): the owner's
 * session, or `Authorization: Bearer $TVLOG_METRICS_TOKEN`; everyone else a
 * bare 404. Counts, durations and sizes only. Public in the middleware's
 * allowlist (src/lib/authGate.ts) so a token request without a cookie reaches
 * this check instead of the gate's 401.
 */
export async function GET(request: NextRequest) {
  let sessionDid: string | undefined;
  try {
    sessionDid = (await getSession()).did;
  } catch {
    sessionDid = undefined;
  }
  const answer = metricsAnswer({
    authorization: request.headers.get("authorization"),
    sessionDid,
    ownerDid: OWNER_DID,
    token: metricsToken(),
    searchParams: request.nextUrl.searchParams,
    sampler: metricsSampler(),
    disabledReason: metricsDisabledReason(),
    history: metricsHistory(),
  });
  const headers = { "Cache-Control": "no-store" };
  if (answer.status === 404) return new NextResponse("Not Found", { status: 404, headers });
  return NextResponse.json(answer.body, { status: answer.status, headers });
}
