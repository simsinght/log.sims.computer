import { NextResponse } from "next/server";
import { errorJson, readJsonObject, withAuth } from "@/lib/route";
import { deleteFavorite, putFavorite } from "@/lib/atproto/favorites";
import { upstreamError } from "@/lib/apiErrors";
import { isReauthError } from "@/lib/atproto/scopes";
import { favoriteRkey, parseSubject, type FavoriteSubject } from "@/lib/favorites";
import { favorites } from "@/lib/appview/readers";
import { getShowDetail, tmdbImageUrl } from "@/lib/tmdb";

export const runtime = "nodejs";

/**
 * Favorites: GET ?tmdbId=&season=&episode= answers { favorite } for one
 * subject (the log sheet's heart reads it when the sheet opens; pages get
 * theirs with the page). PUT marks a show, season or episode (JSON body { tmdbId,
 * season?, episode? }), DELETE ?tmdbId=&season=&episode= unmarks it. Both are
 * idempotent (the record key is the subject; src/lib/favorites.ts) and write
 * the signed-in account's public repo whatever its diary mode, in the
 * subject's kind's collection (a DELETE also removes a legacy season/episode
 * record from at.stim.tv.favorite).
 *
 * A session granted before seasons and episodes got their own collections
 * can't write them: 403 { reauth: true } WITHOUT the X-Tvlog-Reauth header
 * (no global card); the heart offers the sign-in and finishes the favorite
 * on return. Shows keep working on such a session.
 *
 * The record's display copies (show title, poster) come from TMDB here, not
 * from the client; the show detail is almost always cached by the page the
 * heart is on. Without TMDB (down, or a guest out of lookups) the favorite is
 * still written, with the client's title if it sent one and no poster.
 */
const REAUTH_FAVORITE_MESSAGE = "Sign in again to favorite seasons and episodes.";

function favoriteError(err: unknown, did: string): Response {
  if (isReauthError(err)) {
    // `did`: who to sign in again as (the heart has no account prop).
    return Response.json({ error: REAUTH_FAVORITE_MESSAGE, reauth: true, did }, { status: 403 });
  }
  return upstreamError(err);
}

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

export const PUT = withAuth(async (agent, request) => {
  const body = await readJsonObject(request);
  if (body instanceof Response) return body;

  const parsed = parseSubject(body);
  if (!parsed.ok) return errorJson(parsed.error);
  const title = typeof body.title === "string" && body.title.trim() ? body.title.trim() : null;

  try {
    const meta = await displayCopies(parsed.subject, title);
    const { rkey } = await putFavorite(agent, agent.did, parsed.subject, meta);
    return NextResponse.json({ favorite: true, key: rkey });
  } catch (err) {
    return favoriteError(err, agent.did);
  }
});

export const GET = withAuth(async (agent, request) => {
  const q = request.nextUrl.searchParams;
  const parsed = parseSubject({
    tmdbId: q.get("tmdbId") ?? undefined,
    season: q.get("season") ?? undefined,
    episode: q.get("episode") ?? undefined,
    mediaType: q.get("mediaType") ?? undefined,
  });
  if (!parsed.ok) return errorJson(parsed.error);
  try {
    const key = favoriteRkey(parsed.subject);
    const all = await favorites(agent);
    return NextResponse.json(
      { favorite: all.some((f) => f.rkey === key), key },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (err) {
    return favoriteError(err, agent.did);
  }
});

export const DELETE = withAuth(async (agent, request) => {
  const q = request.nextUrl.searchParams;
  const parsed = parseSubject({
    tmdbId: q.get("tmdbId") ?? undefined,
    season: q.get("season") ?? undefined,
    episode: q.get("episode") ?? undefined,
    mediaType: q.get("mediaType") ?? undefined,
  });
  if (!parsed.ok) return errorJson(parsed.error);

  try {
    const { rkey } = await deleteFavorite(agent, agent.did, parsed.subject);
    return NextResponse.json({ favorite: false, key: rkey });
  } catch (err) {
    return favoriteError(err, agent.did);
  }
});
