import { NextResponse } from "next/server";
import { errorJson, withAuth } from "@/lib/route";
import { cancelPrepared, getJob, isActive, refreshPreparedRatings, startPrepared } from "@/lib/import/job";
import { importNeedsListGrant, type ImportScope } from "@/lib/import/importer";
import { sessionCanWriteLists } from "@/lib/atproto/listCopy";
import { REAUTH_HEADER, REAUTH_MESSAGE } from "@/lib/apiErrors";

export const runtime = "nodejs";

/**
 * Confirms the account's previewed import (POST /api/import parked it in
 * phase "ready"): POST { scope: "all" | "lists" | "ratings" } starts it in
 * the background, "lists" writing only the export's custom lists and
 * "ratings" only its show and season ratings. DELETE drops the preview
 * without writing anything.
 */
export const POST = withAuth(async (agent, request) => {
  let scope: ImportScope = "all";
  try {
    const body = (await request.json()) as { scope?: unknown };
    if (body?.scope === "lists" || body?.scope === "ratings") scope = body.scope;
    else if (body?.scope !== undefined && body.scope !== "all") {
      return errorJson("Invalid scope");
    }
  } catch {
    // no body: everything
  }
  // An import that writes shelf items or lists needs a session from after the
  // lists moved (else it would fail at its first write); one that writes only
  // ratings (scope "ratings", or a plan with nothing else new) touches no
  // list and needs only the rating grant (checked by the importer, which
  // skips the ratings and says so without it).
  // Ratings the preview left out for want of the grant, now that this
  // sign-in may have it.
  await refreshPreparedRatings(agent, agent.did).catch(() => {});
  const counts = getJob(agent.did)?.pending?.plan.counts;
  if (importNeedsListGrant(scope, counts) && !(await sessionCanWriteLists(agent))) {
    return NextResponse.json(
      { error: REAUTH_MESSAGE, reauth: true },
      { status: 403, headers: { [REAUTH_HEADER]: "1" } },
    );
  }
  if (isActive(agent.did)) return errorJson("An import is already running for this account.", 409);
  if (!startPrepared(agent, agent.did, scope)) return errorJson("Nothing to start. Upload the export again.", 409);
  return NextResponse.json({ started: true, scope });
});

export const DELETE = withAuth(async (agent) => NextResponse.json({ cancelled: cancelPrepared(agent.did) }));
