import { NextRequest, NextResponse } from "next/server";
import { getAuthedAgent } from "@/lib/atproto/agent";
import { cancelPrepared, isActive, startPrepared } from "@/lib/import/job";
import type { ImportScope } from "@/lib/import/importer";
import { sessionCanWriteLists } from "@/lib/atproto/listCopy";
import { REAUTH_HEADER, REAUTH_MESSAGE } from "@/lib/apiErrors";

export const runtime = "nodejs";

/**
 * Confirms the account's previewed import (POST /api/import parked it in
 * phase "ready"): POST { scope: "all" | "lists" } starts it in the
 * background, "lists" writing only the export's custom lists. DELETE drops
 * the preview without writing anything.
 */
export async function POST(request: NextRequest) {
  const agent = await getAuthedAgent();
  if (!agent || !agent.did) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }
  let scope: ImportScope = "all";
  try {
    const body = (await request.json()) as { scope?: unknown };
    if (body?.scope === "lists") scope = "lists";
    else if (body?.scope !== undefined && body.scope !== "all") {
      return NextResponse.json({ error: "Invalid scope" }, { status: 400 });
    }
  } catch {
    // no body: everything
  }
  // An import writes shelf items and lists: a session from before the lists
  // moved must sign in again first (the job would fail at its first write).
  if (!(await sessionCanWriteLists(agent))) {
    return NextResponse.json(
      { error: REAUTH_MESSAGE, reauth: true },
      { status: 403, headers: { [REAUTH_HEADER]: "1" } },
    );
  }
  if (isActive(agent.did)) {
    return NextResponse.json(
      { error: "An import is already running for this account." },
      { status: 409 },
    );
  }
  if (!startPrepared(agent, agent.did, scope)) {
    return NextResponse.json(
      { error: "Nothing to start. Upload the export again." },
      { status: 409 },
    );
  }
  return NextResponse.json({ started: true, scope });
}

export async function DELETE() {
  const agent = await getAuthedAgent();
  if (!agent || !agent.did) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }
  return NextResponse.json({ cancelled: cancelPrepared(agent.did) });
}
