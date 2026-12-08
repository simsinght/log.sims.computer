import { NextRequest, NextResponse } from "next/server";
import { getAuthedAgent } from "@/lib/atproto/agent";
import { deleteFavorite, putFavorite } from "@/lib/atproto/favorites";
import { upstreamError } from "@/lib/apiErrors";
import { parseSubject, type FavoriteSubject } from "@/lib/favorites";
import { getShowDetail, tmdbImageUrl } from "@/lib/tmdb";

export const runtime = "nodejs";

/**
 * Favorites: PUT marks a show, season or episode (JSON body { tmdbId,
 * season?, episode? }), DELETE ?tmdbId=&season=&episode= unmarks it. Both are
 * idempotent (the record key is the subject; src/lib/favorites.ts) and write
 * the signed-in account's public repo whatever its diary mode.
 *
 * The record's display copies (show title, poster) come from TMDB here, not
 * from the client; the show detail is almost always cached by the page the
 * heart is on. Without TMDB (down, or a guest out of lookups) the favorite is
 * still written, with the client's title if it sent one and no poster.
 */
async function displayCopies(
  subject: FavoriteSubject,
  fallbackTitle: string | null,
): Promise<{ title: string | null; posterUrl: string | null }> {
  try {
    const show = await getShowDetail(subject.tmdbId);
    const season =
      subject.season === null ? null : show.seasons.find((s) => s.seasonNumber === subject.season);
    const seasonPoster = season && subject.episode === null ? tmdbImageUrl(season.posterPath, "w342") : null;
    return {
      title: show.title || fallbackTitle,
      posterUrl: seasonPoster ?? tmdbImageUrl(show.posterPath, "w342"),
    };
  } catch {
    return { title: fallbackTitle, posterUrl: null };
  }
}

export async function PUT(request: NextRequest) {
  const agent = await getAuthedAgent();
  if (!agent || !agent.did) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  let body: Record<string, unknown>;
  try {
    const raw = (await request.json()) as unknown;
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error();
    body = raw as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = parseSubject(body);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const title = typeof body.title === "string" && body.title.trim() ? body.title.trim() : null;

  try {
    const meta = await displayCopies(parsed.subject, title);
    const { rkey } = await putFavorite(agent, agent.did, parsed.subject, meta);
    return NextResponse.json({ favorite: true, key: rkey });
  } catch (err) {
    return upstreamError(err);
  }
}

export async function DELETE(request: NextRequest) {
  const agent = await getAuthedAgent();
  if (!agent || !agent.did) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  const q = request.nextUrl.searchParams;
  const parsed = parseSubject({
    tmdbId: q.get("tmdbId") ?? undefined,
    season: q.get("season") ?? undefined,
    episode: q.get("episode") ?? undefined,
    mediaType: q.get("mediaType") ?? undefined,
  });
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });

  try {
    const { rkey } = await deleteFavorite(agent, agent.did, parsed.subject);
    return NextResponse.json({ favorite: false, key: rkey });
  } catch (err) {
    return upstreamError(err);
  }
}
