import { NextResponse } from "next/server";
import { airedToday } from "@/lib/airedToday";
import { parseNewWhen } from "@/lib/watchEdit";
import { errorJson, readJsonObject, trimmedString, withAuth } from "@/lib/route";
import { getSession } from "@/lib/session";
import { resolveRouting } from "@/lib/atproto/routing";
import {
  createWatches,
  getShowListItem,
  PartialWriteError,
  upsertListItem,
  type CreateWatchInput,
  type WatchedEpisode,
} from "@/lib/atproto/records";
import { getSeasonEpisodes, getShowDetail, isSlowDown } from "@/lib/tmdb";
import { pickCandidates, seasonCounts, type SeasonEpisodes } from "@/lib/showLog";
import { loggedEpisodesFromIndex } from "@/lib/appview/readers";
import { invalidateWatchIndex } from "@/lib/watchIndex";
import { upstreamError, upstreamErrorBody } from "@/lib/apiErrors";
import { POINTS, assertWriteBudget } from "@/lib/atproto/writeBudget";

export const runtime = "nodejs";

// bsky.social allows roughly 1,666 record creates an hour, so a single catch-up
// is capped well under that rather than throttled.
const MAX_CATCH_UP = 600;

interface CatchUpBody {
  tmdbId?: unknown;
  title?: unknown;
  season?: unknown;
  episode?: unknown;
  watchedAt?: unknown;
  watchedAtPrecision?: unknown;
  dryRun?: unknown;
  scope?: unknown;
}

function requiredInt(raw: unknown, min: number): number | null {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isInteger(n) || n < min) return null;
  return n;
}

function positionOf(c: { season: number; episode: number } | undefined) {
  return c ? { season: c.season, episode: c.episode } : null;
}

/**
 * Three scopes over the same write path:
 *  - "before" (default): every aired, unwatched episode of the show before
 *    the target (season, episode), specials never; the log sheet's "Catch up".
 *  - "season": every aired, unwatched episode of `season` (no `episode`);
 *    the season sheet (RatingSheet) when saved with a finished date, dated
 *    with that date and its precision.
 *  - "through": every aired, unwatched episode of the regular seasons 1 to
 *    `season` (no `episode`); the show rating sheet's "Mark seasons
 *    watched" (src/lib/showLog.ts), all at one date. Its dry run also
 *    answers `seasons`: per regular season, aired and unwatched counts, so
 *    the sheet can price every stop of its slider from one request.
 * `dryRun` answers the count and range without writing.
 *
 * "Watched" is the shelf item's watchedEpisodes and, when the index is
 * ready, the episodes the account has logged (one show's stored logs, no
 * diary scan): an episode in either is never logged again.
 *
 * The writes, in this order, so the shelf only ever gains episodes whose
 * logs landed: the whole job's cost is checked against the account's known
 * write budget first (429 with the reset time, nothing written); the shelf
 * item is put without the new episodes (it is the logs' subject; it moves to
 * currently watching, and gains any episode already logged but missing from
 * it); the logs go in batches; the shelf is put again with the ones that
 * landed. A run refused partway answers the refusal's status with
 * { error, added, total }; a retry logs exactly what is missing. If the last
 * shelf put fails, the logs are there but the shelf doesn't list them yet:
 * the answer adds `shelfBehind: true` and `retrySafe` (whether this
 * account's logs are indexed, so a retry heals the shelf instead of logging
 * them twice).
 */
export const POST = withAuth(async (agent, request) => {
  const did = agent.did;

  const body = await readJsonObject<CatchUpBody>(request);
  if (body instanceof Response) return body;

  const tmdbId = requiredInt(body.tmdbId, 1);
  if (tmdbId === null) return errorJson("Invalid tmdbId");

  const title = trimmedString(body.title);
  if (!title) return errorJson("Missing title");

  const season = requiredInt(body.season, 0);
  if (season === null) return errorJson("Invalid season");

  if (body.scope !== undefined && body.scope !== "before" && body.scope !== "season" && body.scope !== "through") {
    return errorJson("Invalid scope");
  }
  const wholeSeason = body.scope === "season";
  const through = body.scope === "through";

  // A whole season (or seasons) has no target episode: everything counts.
  const episode = wholeSeason || through ? Number.MAX_SAFE_INTEGER : requiredInt(body.episode, 1);
  if (episode === null) return errorJson("Invalid episode");

  // Absent (or null / ""): watched, date unknown — written without the field.
  // With watchedAtPrecision: a coarse date (src/lib/watchDate.ts).
  const when = parseNewWhen(body.watchedAt, body.watchedAtPrecision);
  if (!when.ok) return errorJson(when.error);
  const { watchedAt, watchedAtPrecision } = when.value;

  const dryRun = body.dryRun === true;

  try {
    const [listItem, detail] = await Promise.all([
      getShowListItem(agent, did, tmdbId),
      getShowDetail(tmdbId),
    ]);

    const onShelf = new Set(
      (listItem?.watchedEpisodes ?? []).map(
        (e) => `${e.seasonNumber}-${e.episodeNumber}`,
      ),
    );
    // Logged episodes from the index (null: not ready, or routing unknown).
    let logged: Set<string> | null = null;
    try {
      logged = loggedEpisodesFromIndex(did, await resolveRouting(agent, await getSession()), tmdbId);
    } catch {
      logged = null;
    }
    const watched = new Set([...onShelf, ...(logged ?? [])]);

    // Specials (season 0) are never backfilled, and a season TMDB doesn't list
    // is never fetched — that keeps this to real seasons up to the target's.
    const seasonNumbers = wholeSeason
      ? detail.seasons.some((s) => s.seasonNumber === season)
        ? [season]
        : []
      : detail.seasons
          .map((s) => s.seasonNumber)
          .filter((n) => n >= 1 && n <= season)
          .sort((a, b) => a - b);

    const today = airedToday();
    const fetched: SeasonEpisodes[] = [];
    for (const s of seasonNumbers) {
      const episodes = await getSeasonEpisodes(tmdbId, s);
      fetched.push({
        season: s,
        episodes: episodes.map((ep) => ({ episodeNumber: ep.episodeNumber, airDate: ep.airDate, tmdbId: ep.tmdbId })),
      });
    }
    const candidates = pickCandidates(
      fetched,
      watched,
      today,
      wholeSeason || through ? undefined : { season, episode },
    );

    if (candidates.length > MAX_CATCH_UP && !(dryRun && through)) {
      return errorJson(
        wholeSeason || through
          ? `That would log ${candidates.length} episodes, over the ${MAX_CATCH_UP} limit.`
          : `Catching up would log ${candidates.length} episodes, over the ${MAX_CATCH_UP} limit. Log a later episode first, then catch up in smaller steps.`,
      );
    }

    const first = positionOf(candidates[0]);
    const last = positionOf(candidates[candidates.length - 1]);

    if (dryRun) {
      return NextResponse.json({
        count: candidates.length,
        first,
        last,
        ...(through ? { seasons: seasonCounts(fetched, watched, today), max: MAX_CATCH_UP } : {}),
      });
    }

    // Logged but not on the shelf (a shelf put that failed after its logs
    // landed): put back on it with this run's shelf write.
    const scoped = new Set(seasonNumbers);
    const heal: WatchedEpisode[] = [];
    for (const s of fetched) {
      if (!scoped.has(s.season)) continue;
      for (const ep of s.episodes) {
        const k = `${s.season}-${ep.episodeNumber}`;
        if (!logged?.has(k) || onShelf.has(k)) continue;
        if (!wholeSeason && !through && s.season === season && ep.episodeNumber >= episode) continue;
        heal.push({ seasonNumber: s.season, episodeNumber: ep.episodeNumber, ...(ep.tmdbId ? { tmdbId: ep.tmdbId } : {}) });
      }
    }

    if (candidates.length === 0 && heal.length === 0) {
      return NextResponse.json({ added: 0, first: null, last: null });
    }

    const episodes: WatchedEpisode[] = candidates.map((c) => {
      const entry: WatchedEpisode = {
        seasonNumber: c.season,
        episodeNumber: c.episode,
      };
      if (c.tmdbId) entry.tmdbId = c.tmdbId;
      return entry;
    });

    // Resolve routing before any write: for an allowlisted spaces account whose
    // spaces can't be confirmed this throws, so nothing is written at all.
    const routing = await resolveRouting(agent, await getSession());

    // Known to be refused right now: say so before writing anything. Two
    // shelf puts (before and after the logs) and a create per episode.
    assertWriteBudget(did, 2 * POINTS.update + candidates.length * POINTS.create);

    // The shelf item's target: the logged episode (catch-up), or the last
    // episode marked here, once its log has landed.
    const target = wholeSeason || through ? null : { season, episode };
    const subject = await upsertListItem(agent, did, {
      tmdbId,
      title,
      watchedAt,
      ...(target ? { season: target.season, episode: target.episode } : { perEpisode: true }),
      episodes: heal,
    });

    // Each backfilled episode lands one second earlier than the next, so the
    // whole run sorts before the target watch and stays in episode order (a
    // whole season: the last one a second before the finished time). An
    // undated target backfills undated logs (no watchedAt field) too, and a
    // coarse one (watchedAtPrecision) copies its watchedAt and precision as
    // they are: a second off would no longer be the period's start.
    const base = watchedAt === undefined ? null : new Date(watchedAt).getTime();
    const inputs: CreateWatchInput[] = candidates.map((c, i) => ({
      subject,
      tmdbId,
      ...(base === null
        ? {}
        : watchedAtPrecision
          ? { watchedAt, watchedAtPrecision }
          : { watchedAt: new Date(base - (candidates.length - i) * 1000).toISOString() }),
      season: c.season,
      episode: c.episode,
    }));

    let added = 0;
    let refusal: unknown = null;
    try {
      added = await createWatches(agent, did, inputs, routing.diary);
    } catch (err) {
      if (!(err instanceof PartialWriteError)) {
        invalidateWatchIndex(did);
        throw err;
      }
      // Batches are all-or-nothing: the first `written` landed.
      added = err.written;
      refusal = err.cause ?? err;
    }
    // Even a partial backfill wrote records the Notes index doesn't hold.
    if (added > 0) invalidateWatchIndex(did);

    // The shelf gains exactly the episodes whose logs landed.
    const landed = episodes.slice(0, added);
    let shelfError: unknown = null;
    if (landed.length > 0) {
      const lastLanded = landed[landed.length - 1];
      const shelfTarget = target ?? { season: lastLanded.seasonNumber, episode: lastLanded.episodeNumber };
      try {
        await upsertListItem(agent, did, {
          tmdbId,
          title,
          watchedAt,
          season: shelfTarget.season,
          episode: shelfTarget.episode,
          episodes: landed,
        });
      } catch (err) {
        shelfError = err;
      }
    }

    if (refusal !== null || shelfError !== null) {
      const { status, body: failure } = upstreamErrorBody(refusal ?? shelfError);
      return NextResponse.json(
        {
          ...failure,
          added,
          total: candidates.length,
          ...(shelfError !== null ? { shelfBehind: true, retrySafe: logged !== null } : {}),
        },
        { status },
      );
    }
    return NextResponse.json({ added, first, last });
  } catch (err) {
    // A guest out of TMDB lookups (a long show's seasons, uncached): the
    // calm "slow down" answer, not the PDS's write limit.
    if (isSlowDown(err)) return errorJson(err instanceof Error ? err.message : "Slow down", 429);
    return upstreamError(err);
  }
});
