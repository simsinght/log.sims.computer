import { NextResponse } from "next/server";
import { count } from "@/lib/metrics/counters";
import { createTokenBuckets } from "@/lib/tiers/bucket";
import { SLOW_DOWN_MESSAGE } from "@/lib/tiers/messages";
import { singleton } from "@/lib/singleton";
import { errorJson, withAuth } from "@/lib/route";
import { knownHomeLogo, type ShowLogo } from "@/lib/showLogo";

export const runtime = "nodejs";

/** At most this many shows per ask (Next up's 8 and Activity's 10, with room). */
const MAX_IDS = 30;

// Per account: a home view asks at most twice (HomeLogos); past this, 429.
function buckets() {
  return singleton("__tvlogHomeLogoSettle", () => createTokenBuckets({ capacity: 6, perMinute: 12 }));
}

/**
 * GET ?ids=1,2,3 (at most MAX_IDS): what the server already knows of these
 * shows' home-tile logos (src/lib/showLogo.ts knownHomeLogo: Map lookups,
 * no TMDB call, nothing queued): { logos: { "<id>": ShowLogo | null } },
 * null for "no usable logo"; a show still being picked is left out. Asked
 * by a home view that rendered before its picks were done (HomeLogos),
 * twice at most. Signed in, rate limited per account, never cached.
 */
export const GET = withAuth(async (agent, request) => {
  if (!buckets().take(agent.did)) {
    count("homeLogos.settleRefused");
    return NextResponse.json(
      { error: SLOW_DOWN_MESSAGE },
      { status: 429, headers: { "Retry-After": String(Math.ceil(buckets().retryAfterMs(agent.did) / 1000)) } },
    );
  }
  const raw = request.nextUrl.searchParams.get("ids") ?? "";
  const ids = [...new Set(raw.split(","))].map(Number);
  if (ids.length === 0 || ids.length > MAX_IDS || ids.some((n) => !Number.isInteger(n) || n <= 0)) return errorJson("Invalid ids");
  count("homeLogos.settle");
  const logos: Record<string, ShowLogo | null> = {};
  for (const id of ids) {
    const known = knownHomeLogo(id);
    if (known !== undefined) logos[String(id)] = known;
  }
  return NextResponse.json({ logos }, { headers: { "Cache-Control": "no-store" } });
});
