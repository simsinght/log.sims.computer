import { NextResponse } from "next/server";
import { errorJson, parseTmdbId, withAuth } from "@/lib/route";
import { getSeasonEpisodes, getShowDetail } from "@/lib/tmdb";
import { pickSeasonArtState } from "@/lib/seasonBackdrop";
import { pickShowBackdropState } from "@/lib/showBackdrop";

// How long this request waits for a measurement already under way (or
// started now): a slow CPU needs several seconds for a show with
// candidates. The page asked once (BackdropSettle) and isn't waiting on it.
const SETTLE_WAIT_MS = 25_000;

/**
 * GET ?tmdbId=<id>[&season=<n>]: the backdrop the show (or season) page
 * should show, once its pick is ready: { path, settled }. Asked once by a
 * page that rendered before its pick was ready (BackdropSettle), which
 * refreshes itself if the answer differs. The same pick and wait-free
 * cache as the pages (src/lib/showBackdrop.ts); no TMDB call beyond the
 * cached show detail.
 */
export const GET = withAuth(async (_agent, request) => {
  const tmdbId = parseTmdbId(request.nextUrl.searchParams.get("tmdbId"));
  if (tmdbId === null) return errorJson("Invalid tmdbId");
  const seasonRaw = request.nextUrl.searchParams.get("season");
  const seasonNumber = seasonRaw === null ? null : Number(seasonRaw);
  if (seasonNumber !== null && (!Number.isInteger(seasonNumber) || seasonNumber < 0)) return errorJson("Invalid season");
  const show = await getShowDetail(tmdbId);
  // The season page compares against the poster it shows: the season's, else the show's.
  const season = seasonNumber === null ? null : show.seasons.find((s) => s.seasonNumber === seasonNumber);
  const posterPath = season?.posterPath ?? show.posterPath;
  // A season: its own key art first (src/lib/seasonBackdrop.ts), as the page does.
  if (season) {
    const eps = await getSeasonEpisodes(tmdbId, season.seasonNumber).catch(() => null);
    const art = await pickSeasonArtState(show, season, eps ? eps.map((e) => e.airDate) : [season.airDate], { waitMs: SETTLE_WAIT_MS });
    if (art.path) return NextResponse.json(art, { headers: { "Cache-Control": "no-store" } });
  }
  const state = await pickShowBackdropState({ ...show, posterPath }, { waitMs: SETTLE_WAIT_MS });
  return NextResponse.json(state, { headers: { "Cache-Control": "no-store" } });
});
