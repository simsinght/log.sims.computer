import { NextResponse } from "next/server";
import { parseNewWhen } from "@/lib/watchEdit";
import { errorJson, readJson, trimmedString, withAuth } from "@/lib/route";
import { getSession } from "@/lib/session";
import { resolveRouting } from "@/lib/atproto/routing";
import {
  createWatches,
  getShowListItem,
  upsertListItem,
  type CreateWatchInput,
  type WatchedEpisode,
} from "@/lib/atproto/records";
import { getSeasonEpisodes, getShowDetail } from "@/lib/tmdb";
import { invalidateWatchIndex } from "@/lib/watchIndex";
import { upstreamError } from "@/lib/apiErrors";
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

interface Candidate {
  season: number;
  episode: number;
  tmdbId: string | null;
}

function requiredInt(raw: unknown, min: number): number | null {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isInteger(n) || n < min) return null;
  return n;
}

function positionOf(c: Candidate | undefined) {
  return c ? { season: c.season, episode: c.episode } : null;
}

/**
 * Two scopes over the same write path:
 *  - "before" (default): every aired, unwatched episode of the show before
 *    the target (season, episode), specials never; the log sheet's "Catch up".
 *  - "season": every aired, unwatched episode of `season` (no `episode`);
 *    the rating sheet's "Mark remaining episodes watched", dated with the
 *    finished date (or undated).
 * `dryRun` answers the count and range without writing.
 */
export const POST = withAuth(async (agent, request) => {
  const did = agent.did;

  const body = await readJson<CatchUpBody>(request);
  if (body instanceof Response) return body;

  const tmdbId = requiredInt(body.tmdbId, 1);
  if (tmdbId === null) return errorJson("Invalid tmdbId");

  const title = trimmedString(body.title);
  if (!title) return errorJson("Missing title");

  const season = requiredInt(body.season, 0);
  if (season === null) return errorJson("Invalid season");

  if (body.scope !== undefined && body.scope !== "before" && body.scope !== "season") {
    return errorJson("Invalid scope");
  }
  const wholeSeason = body.scope === "season";

  // A whole season has no target episode: everything in it counts.
  const episode = wholeSeason ? Number.MAX_SAFE_INTEGER : requiredInt(body.episode, 1);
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

    const watched = new Set(
      (listItem?.watchedEpisodes ?? []).map(
        (e) => `${e.seasonNumber}-${e.episodeNumber}`,
      ),
    );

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

    const today = new Date().toISOString().slice(0, 10);
    const candidates: Candidate[] = [];
    for (const s of seasonNumbers) {
      const episodes = await getSeasonEpisodes(tmdbId, s);
      for (const ep of episodes) {
        if (s === season && ep.episodeNumber >= episode) continue;
        if (ep.airDate === null || ep.airDate > today) continue;
        if (watched.has(`${s}-${ep.episodeNumber}`)) continue;
        candidates.push({
          season: s,
          episode: ep.episodeNumber,
          tmdbId: ep.tmdbId,
        });
      }
    }
    candidates.sort((a, b) =>
      a.season !== b.season ? a.season - b.season : a.episode - b.episode,
    );

    if (candidates.length > MAX_CATCH_UP) {
      return errorJson(
        wholeSeason
          ? `That would log ${candidates.length} episodes, over the ${MAX_CATCH_UP} limit.`
          : `Catching up would log ${candidates.length} episodes, over the ${MAX_CATCH_UP} limit. Log a later episode first, then catch up in smaller steps.`,
      );
    }

    const first = positionOf(candidates[0]);
    const last = positionOf(candidates[candidates.length - 1]);

    if (dryRun) {
      return NextResponse.json({ count: candidates.length, first, last });
    }

    if (candidates.length === 0) {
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

    // Known to be refused right now: say so before writing anything.
    assertWriteBudget(did, POINTS.update + candidates.length * POINTS.create);

    // The shelf item's target: the logged episode (catch-up), or the
    // season's last one marked here.
    const target = wholeSeason ? candidates[candidates.length - 1] : { season, episode };
    const subject = await upsertListItem(agent, did, {
      tmdbId,
      title,
      watchedAt,
      season: target.season,
      episode: target.episode,
      episodes,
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

    let added: number;
    try {
      added = await createWatches(agent, did, inputs, routing.diary);
    } finally {
      // Even a partial backfill wrote records the Notes index doesn't hold.
      invalidateWatchIndex(did);
    }
    return NextResponse.json({ added, first, last });
  } catch (err) {
    return upstreamError(err);
  }
});
