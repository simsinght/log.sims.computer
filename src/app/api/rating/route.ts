import { NextResponse } from "next/server";
import { errorJson, readJsonObject, withAuth } from "@/lib/route";
import { deleteRating, getRatingRecord, putRating } from "@/lib/atproto/ratings";
import { upstreamError } from "@/lib/apiErrors";
import { isReauthError } from "@/lib/atproto/scopes";
import { POINTS, assertWriteBudget } from "@/lib/atproto/writeBudget";
import { ownRating } from "@/lib/appview/readers";
import { getShowDetail } from "@/lib/tmdb";
import {
  checkFinished,
  checkReview,
  isRatingValue,
  parseRatingSubject,
  ratingHasContent,
  ratingRkey,
  type RatingSubject,
} from "@/lib/ratings";

export const runtime = "nodejs";

/**
 * Ratings of a show or a season (src/lib/ratings.ts):
 *   GET    ?tmdbId=&season=       -> { rating: Rating | null, key }
 *   PUT    { tmdbId, season?, rating? (1-10), finishedAt?, finishedAtPrecision?, review?, title? }
 *                                 -> { rating, key }  (sets or overwrites the one record;
 *                                    at least one of rating, review, finishedAt; with
 *                                    none, the record is cleared: { rating: null, key })
 *   DELETE ?tmdbId=&season=       -> { rating: null, key }  (clears it)
 * Idempotent: the record key is the subject. Always the signed-in account's
 * PUBLIC repo, whatever its diary mode (as favorites). Episodes answer 400
 * until tvlog rates them. Writes check the account's known write budget
 * first (src/lib/atproto/writeBudget.ts: 429 before anything is sent when
 * the server is already refusing) and go through write.ts like every write.
 *
 * A session granted before ratings existed: 403 { reauth: true, did }
 * WITHOUT the X-Tvlog-Reauth header (no global card); the sheet offers the
 * sign-in itself.
 *
 * The record's title copy comes from TMDB here (almost always cached by the
 * page the sheet is on), else the client's title.
 */
const REAUTH_RATING_MESSAGE = "Sign in again to rate shows and seasons.";

function ratingError(err: unknown, did: string): Response {
  if (isReauthError(err)) {
    return Response.json({ error: REAUTH_RATING_MESSAGE, reauth: true, did }, { status: 403 });
  }
  return upstreamError(err);
}

function subjectFromQuery(q: URLSearchParams) {
  return parseRatingSubject({
    tmdbId: q.get("tmdbId") ?? undefined,
    season: q.get("season") ?? undefined,
    episode: q.get("episode") ?? undefined,
    mediaType: q.get("mediaType") ?? undefined,
  });
}

async function showTitle(subject: RatingSubject, fallback: string | null): Promise<string | null> {
  try {
    return (await getShowDetail(subject.tmdbId)).title || fallback;
  } catch {
    return fallback;
  }
}

export const GET = withAuth(async (agent, request) => {
  const parsed = subjectFromQuery(request.nextUrl.searchParams);
  if (!parsed.ok) return errorJson(parsed.error);
  try {
    const rating = await ownRating(agent, parsed.value);
    return NextResponse.json(
      { rating, key: ratingRkey(parsed.value) },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (err) {
    return ratingError(err, agent.did);
  }
});

export const PUT = withAuth(async (agent, request) => {
  const body = await readJsonObject(request);
  if (body instanceof Response) return body;
  const parsed = parseRatingSubject(body);
  if (!parsed.ok) return errorJson(parsed.error);
  // Stars are optional: a review or a finished date alone is a record too.
  let stars: number | null = null;
  if (body.rating !== undefined && body.rating !== null && body.rating !== 0) {
    if (!isRatingValue(body.rating)) return errorJson("Rating must be a whole number from 1 to 10");
    stars = body.rating;
  }
  const finished = checkFinished(body.finishedAt, body.finishedAtPrecision);
  if (!finished.ok) return errorJson(finished.error);
  const review = checkReview(body.review);
  if (!review.ok) return errorJson(review.error);
  const clientTitle = typeof body.title === "string" && body.title.trim() ? body.title.trim() : null;

  // Nothing to keep (no stars, no review, no date): clear the record, as
  // "Clear rating" does (a no-op when there is none).
  if (!ratingHasContent({ rating: stars, review: review.value, finishedAt: finished.value.finishedAt })) {
    try {
      assertWriteBudget(agent.did, POINTS.delete);
      const { rkey } = await deleteRating(agent, agent.did, parsed.value);
      return NextResponse.json({ rating: null, key: rkey });
    } catch (err) {
      return ratingError(err, agent.did);
    }
  }

  try {
    // Known to be refused right now: say so before reading or writing (429).
    assertWriteBudget(agent.did, POINTS.create);
    const [title, previous] = await Promise.all([
      showTitle(parsed.value, clientTitle),
      getRatingRecord(agent, agent.did, parsed.value),
    ]);
    // The stored finished date sent back unchanged (a sheet with no date row)
    // keeps its exact stored text, not a re-normalised copy of the instant.
    const prevAt = previous?.value.finishedAt;
    const keepAt =
      typeof prevAt === "string" && finished.value.finishedAt && Date.parse(prevAt) === Date.parse(finished.value.finishedAt)
        ? { finishedAt: prevAt }
        : {};
    const { rkey, record } = await putRating(
      agent,
      agent.did,
      parsed.value,
      { rating: stars, ...finished.value, ...keepAt, review: review.value, title },
      previous?.value ?? null,
    );
    return NextResponse.json({ rating: record, key: rkey });
  } catch (err) {
    return ratingError(err, agent.did);
  }
});

export const DELETE = withAuth(async (agent, request) => {
  const parsed = subjectFromQuery(request.nextUrl.searchParams);
  if (!parsed.ok) return errorJson(parsed.error);
  try {
    assertWriteBudget(agent.did, POINTS.delete);
    const { rkey } = await deleteRating(agent, agent.did, parsed.value);
    return NextResponse.json({ rating: null, key: rkey });
  } catch (err) {
    return ratingError(err, agent.did);
  }
});
