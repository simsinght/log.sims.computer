import type { Agent } from "@atproto/api";
import { listWatches, type WatchRecord } from "@/lib/atproto/records";
import { PUBLIC_REPO, type WriteDestination } from "@/lib/atproto/write";
import { isTimed, type WatchPrecision } from "@/lib/watchDate";
import {
  getSeasonEpisodes,
  getShowDetail,
  tmdbImageUrl,
  type ShowDetail,
  type TmdbEpisode,
} from "@/lib/tmdb";

// Same source size the home cards use; /_next/image resizes from it.
const CARD_IMAGE_SIZE = "w780";

// Most TMDB lookups in flight at once: a /history page can name up to 50
// shows + 50 seasons, and TMDB rate-limits per IP (~40-50 req/s), so a burst
// of 100 risks 429s (which would show as "TV #id" fallbacks).
export const TMDB_CONCURRENCY = 16;

export async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  );
  return out;
}

// How many cards the /profile row shows; "See all" opens /history for the rest.
export const RECENT_ROW_LIMIT = 12;

export interface RecentWatch {
  uri: string;
  tmdbId: number;
  title: string;
  season: number;
  episode: number;
  episodeName: string | null;
  watchedAt: string;
  // Coarse date (src/lib/watchDate.ts); absent = exact (or undated).
  watchedAtPrecision?: WatchPrecision;
  stillUrl: string | null;
  backdropUrl: string | null;
  posterUrl: string | null;
}

/**
 * A diary record (TV only: toWatchRecord) that can be drawn as an episode row
 * (/history), dated or not: a log without watchedAt ("date unknown") still
 * has a row.
 */
export function isEpisodeRow(w: WatchRecord): boolean {
  return (
    Number.isInteger(Number(w.tmdbId)) &&
    Number(w.tmdbId) > 0 &&
    typeof w.season === "number" &&
    typeof w.episode === "number"
  );
}

/**
 * A dated episode row: what the "Recently watched" cards take. An undated
 * log is never "recent", nor one known only to the month or year (isTimed).
 */
export function isEpisodeWatch(w: WatchRecord): boolean {
  return isEpisodeRow(w) && isTimed(w);
}

/**
 * Show title + art and the episode's name + still for each episode watch:
 * one TMDB show lookup per distinct show and one season lookup per distinct
 * season among `watches` (both cached per process, so a repeat is ~free). A
 * show or season TMDB can't return still yields an entry (title falls back to
 * the id, art to the placeholder) rather than dropping the watch. Callers pass
 * only records that satisfy isEpisodeRow.
 */
export async function enrichEpisodeWatches(
  watches: WatchRecord[],
  imageSize: string = CARD_IMAGE_SIZE,
): Promise<RecentWatch[]> {
  const showIds = [...new Set(watches.map((w) => Number(w.tmdbId)))];
  const seasonKeys = [
    ...new Set(watches.map((w) => `${w.tmdbId}:${w.season}`)),
  ];

  type Lookup =
    | { kind: "show"; id: number }
    | { kind: "season"; key: string; id: number; season: number };
  const lookups: Lookup[] = [
    ...showIds.map((id) => ({ kind: "show" as const, id })),
    ...seasonKeys.map((key) => {
      const [id, season] = key.split(":").map(Number);
      return { kind: "season" as const, key, id, season };
    }),
  ];

  const showById = new Map<number, ShowDetail | null>();
  const seasonByKey = new Map<string, TmdbEpisode[] | null>();
  await mapLimit(lookups, TMDB_CONCURRENCY, async (l) => {
    if (l.kind === "show") {
      showById.set(l.id, await getShowDetail(l.id).catch(() => null));
    } else {
      seasonByKey.set(
        l.key,
        await getSeasonEpisodes(l.id, l.season).catch(() => null),
      );
    }
  });

  return watches.map((w) => {
    const tmdbId = Number(w.tmdbId);
    const season = w.season as number;
    const episode = w.episode as number;
    const detail = showById.get(tmdbId) ?? null;
    const ep =
      seasonByKey
        .get(`${w.tmdbId}:${season}`)
        ?.find((e) => e.episodeNumber === episode) ?? null;
    return {
      uri: w.uri,
      tmdbId,
      title: detail?.title ?? `TV #${tmdbId}`,
      season,
      episode,
      episodeName: ep?.name.trim() || null,
      watchedAt: w.watchedAt,
      ...(w.watchedAtPrecision ? { watchedAtPrecision: w.watchedAtPrecision } : {}),
      stillUrl: tmdbImageUrl(ep?.stillPath, imageSize),
      backdropUrl: tmdbImageUrl(detail?.backdropPath, imageSize),
      posterUrl: detail?.posterUrl ?? null,
    };
  });
}

export interface RecentSeason {
  tmdbId: number;
  title: string;
  season: number;
  // The newest watchedAt among that season's episodes in the window, and its
  // precision when it is a day-precision log (never month/year: not recent).
  watchedAt: string;
  watchedAtPrecision?: WatchPrecision;
  // The season's own poster, else the show's; null when TMDB has neither.
  posterUrl: string | null;
  // A card for the whole show (a show-level Popfeed log: "watched this show
  // on this day"); `season` is then -1 and means nothing.
  show?: true;
}

/**
 * The account's most recently watched TV seasons, one per (show, season),
 * ordered by each season's newest watch. Deliberately light: the diary read is
 * ONE listRecords page (the newest 100 records by rkey — see listWatches for
 * why it is "recent by rkey, then sorted by watchedAt"), grouped in memory,
 * and TMDB is asked only for the show detail of each distinct show kept
 * (cached per process; it carries every season's poster, so there are no
 * per-season calls). A show TMDB can't return still yields its cards (title
 * falls back to the id, art to the placeholder). The full, per-episode history
 * is /history, a page at a time.
 */
export async function getRecentSeasons(
  agent: Agent,
  did: string,
  dest: WriteDestination = PUBLIC_REPO,
  limit = RECENT_ROW_LIMIT,
): Promise<RecentSeason[]> {
  // listWatches returns newest watchedAt first, so the first record of each
  // season is that season's most recent watch.
  const kept = pickRecentSeasons(
    (await listWatches(agent, did, 100, dest)).filter(isEpisodeWatch),
    limit,
  );
  return enrichRecentSeasons(kept);
}

export interface RecentSeasonKey {
  tmdbId: number;
  season: number;
  watchedAt: string;
  watchedAtPrecision?: WatchPrecision;
  // A whole-show card (season -1): see RecentSeason.show.
  show?: true;
}

/**
 * The first `limit` distinct (show, season) pairs among episode watches given
 * newest first, each with its newest watchedAt. Pure; stops reading the
 * iterable once it has enough (the appview hands it a lazy query).
 */
export function pickRecentSeasons(
  watches: Iterable<{
    tmdbId: string;
    season?: number | null;
    watchedAt: string;
    watchedAtPrecision?: WatchPrecision;
  }>,
  limit: number,
): RecentSeasonKey[] {
  const seen = new Set<string>();
  const kept: RecentSeasonKey[] = [];
  if (limit <= 0) return kept;
  for (const w of watches) {
    const key = `${w.tmdbId}:${w.season}`;
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push({
      tmdbId: Number(w.tmdbId),
      season: w.season as number,
      watchedAt: w.watchedAt,
      ...(w.watchedAtPrecision ? { watchedAtPrecision: w.watchedAtPrecision } : {}),
    });
    if (kept.length === limit) break;
  }
  return kept;
}

/** Recently-watched season cards: one cached TMDB show detail per distinct show. */
export async function enrichRecentSeasons(
  kept: RecentSeasonKey[],
): Promise<RecentSeason[]> {
  const showIds = [...new Set(kept.map((k) => k.tmdbId))];
  const showById = new Map<number, ShowDetail | null>();
  await mapLimit(showIds, TMDB_CONCURRENCY, async (id) => {
    showById.set(id, await getShowDetail(id).catch(() => null));
  });

  return kept.map((k) => {
    const detail = showById.get(k.tmdbId) ?? null;
    const seasonPoster =
      detail?.seasons.find((s) => s.seasonNumber === k.season)?.posterUrl ??
      null;
    return {
      ...k,
      title: detail?.title ?? `TV #${k.tmdbId}`,
      posterUrl: seasonPoster ?? detail?.posterUrl ?? null,
    };
  });
}
