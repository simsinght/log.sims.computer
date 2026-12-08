import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/session";
import { getStore } from "@/lib/appview/service";
import { count } from "@/lib/metrics/counters";
import { createTokenBuckets } from "@/lib/tiers/bucket";
import { MEMBERS_KNOWN, parseKnownRequest } from "@/lib/membersKnown";
import { SLOW_DOWN_MESSAGE } from "@/lib/tiers/messages";

export const runtime = "nodejs";

/**
 * The search's Members scope, server half: POST { dids: [≤10], q? } →
 * { known: [dids on tvlog], local: [the viewer's tvlog people matching q] }.
 *
 * `known`: which of the DIDs (from Bluesky's public typeahead, called by the
 * browser) the server already knows are on tvlog: signed in here, or seen
 * with public tvlog logs (store.knownOnTvlog). `local`: people the viewer
 * follows on tvlog or who follow them, by cached handle / display name.
 * Both answered from the local index only: no outbound call, no crawl.
 *
 * Signed-in only, a per-session token bucket, counts-only metrics (never a
 * DID or the query). With the index off (no store) both lists are empty.
 */

const g = globalThis as unknown as { __tvlogMembersKnown?: ReturnType<typeof createTokenBuckets> };

function buckets() {
  return (g.__tvlogMembersKnown ??= createTokenBuckets({
    capacity: MEMBERS_KNOWN.perMinute,
    perMinute: MEMBERS_KNOWN.perMinute,
  }));
}

export async function POST(request: NextRequest) {
  const session = await getSession();
  const viewer = session.did;
  if (!viewer) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const parsed = parseKnownRequest(body);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });

  if (!buckets().take(viewer)) {
    count("members.refused");
    return NextResponse.json(
      { error: SLOW_DOWN_MESSAGE },
      { status: 429, headers: { "Retry-After": String(Math.ceil(buckets().retryAfterMs(viewer) / 1000)) } },
    );
  }
  count("members.lookups");

  const store = getStore();
  if (!store) return NextResponse.json({ known: [], local: [] }, { headers: { "Cache-Control": "no-store" } });

  const { dids, q } = parsed.value;
  try {
    const local = q ? store.tvFollowPeopleMatching(viewer, q, MEMBERS_KNOWN.localLimit) : [];
    const known = store.knownOnTvlog([...new Set([...dids, ...local.map((p) => p.did)])]);
    count("members.known", known.length);
    return NextResponse.json({ known, local }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ known: [], local: [] }, { headers: { "Cache-Control": "no-store" } });
  }
}
