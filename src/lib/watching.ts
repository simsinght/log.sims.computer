import type { Agent } from "@atproto/api";
import {
  WATCH_COLLECTION,
  listCurrentlyWatchingAndShelved,
  type CurrentlyWatchingItem,
} from "@/lib/atproto/records";
import {
  PUBLIC_REPO,
  listRecords,
  type WriteDestination,
} from "@/lib/atproto/write";
import { isTvMediaType } from "@/lib/mediaType";
import { airedToday } from "@/lib/airedToday";
import type { ShowLogo } from "@/lib/showLogo";
import {
  getSeasonEpisodes,
  getShowDetail,
  tmdbImageUrl,
  type TmdbEpisode,
} from "@/lib/tmdb";
import {
  earliestWatched,
  latestWatched,
  pickNextEpisode,
  pickUpcomingEpisode,
  seasonCountCovered,
  upcomingLabel,
  type EpisodeRef,
  type NextEpisode,
} from "@/lib/nextEpisode";
import {
  bumpedShows,
  floorPool,
  lastDatedTvWatches,
  nextUpCandidates,
  pickNextUpCards,
  recentInProgress,
  shownInNextUp,
  watchingCutoffMs,
  watchlistAddsSinceMs,
} from "@/lib/watchingRank";
import type { WatchlistAdd } from "@/lib/atproto/records";

export type { NextEpisode };

export interface WatchingShow {
  tmdbId: number;
  title: string;
  year: string | null;
  posterUrl: string | null;
  // Card art for the next episode, in fallback order: its still, else the
  // show's backdrop (both 16:9), else the poster above. Both come out of the
  // show/season responses the next-episode walk already fetched — no extra
  // TMDB calls.
  stillUrl: string | null;
  backdropUrl: string | null;
  // The still of the episode after `next` (what this card shows once `next`
  // is logged), when the season already read has it and it has aired:
  // prefetched as the log is confirmed, so the moved-on card's image is
  // there when it appears. From the season listing the walk already read.
  afterStillUrl?: string;
  // The show's title logo, when this server already knows it (home adds it:
  // src/lib/showLogo.ts peekShowLogo); the tile shows the text title until then.
  logo?: ShowLogo;
  next: NextEpisode;
  // What the log sheet needs to tell whether "Catch up" would backfill
  // anything, without a request: the watched episodes and TMDB's per-season
  // episode counts (real seasons only).
  watched: EpisodeRef[];
  seasonEpisodeCounts: Record<number, number>;
  // Not aired yet (a watchlist add or a bumped show waiting on its next
  // episode): the card says `label` ("Upcoming · Jan 24") where the episode
  // title goes, has no log button and opens the season.
  upcoming?: { label: string };
}

export interface WatchingResult {
  shows: WatchingShow[];
  // Total shows in the currently-watching list, before the recency cut and
  // caught-up shows — 0 means "nothing in progress yet".
  inProgressCount: number;
  // Of those, the ones watched lately (a dated watch within the staleness
  // window; see ./watchingRank) — lets the home tell "all caught up"
  // (recentCount > 0, no cards) from "nothing in progress lately" (0).
  recentCount: number;
  // Every show this viewer has on a shelf or has logged, as far as the reads
  // above saw (for the Discover row to leave out; never sent to the client).
  // Absent when unknown.
  knownTmdbIds?: number[];
  // For the empty Next up line (lib/homeEmpty): any TV log at all, and any TV
  // show on the watchlist. Absent when unknown.
  hasLogs?: boolean;
  hasWatchlist?: boolean;
  // For Discover's season card (its Watchlist / Bump next button): the
  // shows on the public watchlist and those of them bumped, from the reads
  // above. Absent when unknown.
  watchlistTmdbIds?: number[];
  bumpedTmdbIds?: number[];
}

// Card count, lookup bounds and the staleness cutoff live in ./watchingRank.
// Cards are at most ~360 CSS px wide (one per row on a phone); w780 covers
// that at 2x and keeps the upstream fetch small (a still's original can be 4K).
const CARD_IMAGE_SIZE = "w780";

/**
 * How many diary pages (100 records each, newest rkey first) the PDS path
 * reads to find each show's last dated watch. The PDS can't order by
 * watchedAt, so this is a window by creation time: a show whose latest
 * dated watch was written before the newest 200 records (say, behind a big
 * backdated import or a long binge logged since) is missed until the index
 * is ready. The index path has no such window.
 */
export const WATCHING_PDS_PAGES = 2;

// The show's next episode under the shared rule in ./nextEpisode (first
// unwatched aired episode after the earliest watched one; gaps are filled
// before moving past them). A show whose item is another app's (Popfeed's
// ticks, `fromSource`) goes on from its HIGHEST ticked episode instead:
// people tick there what they remember, so a gap is rarely an episode
// skipped on purpose. Seasons are fetched in order from the earliest
// watched season and the walk stops at the first season holding a pick, so a
// typical show costs one season fetch; seasons whose every episode is already
// watched are skipped without a fetch. null means caught up (or no real
// watched episodes, or TMDB failed — the card is dropped either way, as before).
async function computeNext(
  item: CurrentlyWatchingItem,
  today: string,
  // A show added to the watchlist with nothing watched: from S1E1.
  fromScratch = false,
  // A watchlist add or a bumped show: nothing aired to watch makes an
  // upcoming card (the next listed or scheduled episode) instead of none.
  allowUpcoming = false,
): Promise<{
  next: NextEpisode;
  seasonEpisodeCounts: Record<number, number>;
  stillUrl: string | null;
  backdropUrl: string | null;
  afterStillUrl?: string;
  upcoming?: boolean;
  detail?: { title: string; year: string | null; posterUrl: string | null };
} | null> {
  // Never watched (a watchlist add): an imaginary S1E0 as the start, so the
  // shared walk picks S1E1 (the first aired episode of season 1).
  const latest = item.fromSource ? latestWatched(item.watchedEpisodes) : null;
  const watched =
    fromScratch && item.watchedEpisodes.length === 0
      ? [{ seasonNumber: 1, episodeNumber: 0 }]
      : latest
        ? [latest]
        : item.watchedEpisodes;
  const start = earliestWatched(watched);
  if (!start) return null;

  try {
    const detail = await getShowDetail(item.tmdbId);
    const seasonsToWalk = detail.seasons
      .filter((s) => s.seasonNumber >= 1 && s.seasonNumber >= start.seasonNumber)
      .sort((a, b) => a.seasonNumber - b.seasonNumber);
    const seasonEpisodeCounts: Record<number, number> = {};
    for (const s of detail.seasons) {
      if (s.seasonNumber >= 1) seasonEpisodeCounts[s.seasonNumber] = s.episodeCount;
    }

    const loaded: { seasonNumber: number; episodes: TmdbEpisode[] }[] = [];
    for (const summary of seasonsToWalk) {
      if (
        seasonCountCovered(
          watched,
          summary.seasonNumber,
          summary.episodeCount,
        )
      ) {
        continue;
      }
      const episodes = await getSeasonEpisodes(
        item.tmdbId,
        summary.seasonNumber,
      );
      loaded.push({ seasonNumber: summary.seasonNumber, episodes });
      const next = pickNextEpisode(watched, loaded, today);
      if (next) {
        const stillPath =
          loaded
            .find((s) => s.seasonNumber === next.seasonNumber)
            ?.episodes.find((e) => e.episodeNumber === next.episodeNumber)
            ?.stillPath ?? null;
        // The one after it, by the same rule, from the seasons read so far.
        const after = pickNextEpisode([...watched, next], loaded, today);
        const afterPath = after
          ? (loaded.find((s) => s.seasonNumber === after.seasonNumber)?.episodes.find((e) => e.episodeNumber === after.episodeNumber)
              ?.stillPath ?? null)
          : null;
        const afterStillUrl = tmdbImageUrl(afterPath, CARD_IMAGE_SIZE);
        return {
          next,
          seasonEpisodeCounts,
          stillUrl: tmdbImageUrl(stillPath, CARD_IMAGE_SIZE),
          backdropUrl: tmdbImageUrl(detail.backdropPath, CARD_IMAGE_SIZE),
          ...(afterStillUrl ? { afterStillUrl } : {}),
          detail,
        };
      }
    }
    if (allowUpcoming) {
      // From what was read above: no extra TMDB call.
      const next = pickUpcomingEpisode(watched, loaded, detail.nextToAir);
      if (next) {
        const stillPath =
          loaded.find((s) => s.seasonNumber === next.seasonNumber)?.episodes.find((e) => e.episodeNumber === next.episodeNumber)
            ?.stillPath ?? null;
        return {
          next,
          seasonEpisodeCounts,
          stillUrl: tmdbImageUrl(stillPath, CARD_IMAGE_SIZE),
          backdropUrl: tmdbImageUrl(detail.backdropPath, CARD_IMAGE_SIZE),
          upcoming: true,
        };
      }
    }
    return null;
  } catch {
    return null;
  }
}

export async function getWatching(
  agent: Agent,
  did: string,
  diaryDest: WriteDestination = PUBLIC_REPO,
  // The account's dated Popfeed episode logs as newest watch per show since
  // a cutoff (readers.ts popfeedRecencyForPds; null: none): they count
  // beside the diary pages read here, as on the index path.
  popfeedRecency: ((sinceMs: number) => Map<number, number>) | null = null,
  // ...and the episodes those logs name (withSourceLogs).
  popfeedLogged: (() => { tmdbId: string; season: number; episode: number }[]) | null = null,
): Promise<WatchingResult> {
  const now = Date.now();
  const [{ items, recentAdds, shelvedIds, hasWatchlist, watchlistIds }, values] = await Promise.all([
    // Currently-watching is the public shelf — unchanged. Only the
    // diary watch records follow the space routing.
    listCurrentlyWatchingAndShelved(agent, did, watchlistAddsSinceMs(now)),
    recentDiaryValues(agent, did, diaryDest),
  ]);
  const lastWatched = lastDatedTvWatches(values);
  // Every one (as the diary map holds every dated watch it read).
  for (const [id, ms] of popfeedRecency?.(0) ?? []) if (ms > (lastWatched.get(id) ?? 0)) lastWatched.set(id, ms);
  // Logged shows beyond the diary window read here are nearly always on a
  // shelf too (logging files the show on Currently Watching / Watched Shows).
  const logged = loggedTvIds(values);
  const all = popfeedLogged ? withSourceLogs(items, popfeedLogged(), new Set([...shelvedIds, ...logged]), lastWatched, watchingCutoffMs(now)) : items;
  const result = await watchingFrom(all, lastWatched, now, recentAdds);
  return {
    ...result,
    knownTmdbIds: [...new Set([...shelvedIds, ...logged])],
    // The newest diary pages hold a TV log whenever the account has any.
    hasLogs: logged.length > 0 || popfeedRecency !== null,
    // The public TV Watchlist only: a shared (space) one isn't read here.
    hasWatchlist,
    watchlistTmdbIds: watchlistIds,
  };
}

/** The tmdbIds of the TV diary records among `values` (dated or not). */
function loggedTvIds(values: Record<string, unknown>[]): number[] {
  const out: number[] = [];
  for (const v of values) {
    if (!isTvMediaType(v.mediaType)) continue;
    const id = Number(v.tmdbId);
    if (Number.isInteger(id) && id > 0) out.push(id);
  }
  return out;
}

/**
 * Next up's items with the account's dated Popfeed episode logs (`logged`,
 * readers.ts): they count as watched on its Popfeed shows (fromSource;
 * tvlog's own items are tvlog's alone), and a show logged lately in Popfeed
 * that is on no shelf or list and in no tvlog log (`known`) comes in as an
 * in-progress Popfeed show (its title from TMDB's detail, computeNext).
 */
export function withSourceLogs(
  items: CurrentlyWatchingItem[],
  logged: { tmdbId: string; season: number; episode: number }[],
  known: Set<number>,
  lastWatched: Map<number, number>,
  // A log-only show comes in when its last watch is at or after this (the 180-day window).
  sinceMs: number,
): CurrentlyWatchingItem[] {
  if (logged.length === 0) return items;
  const eps = new Map<number, EpisodeRef[]>();
  for (const l of logged) {
    const id = Number(l.tmdbId);
    if (!eps.has(id)) eps.set(id, []);
    eps.get(id)!.push({ seasonNumber: l.season, episodeNumber: l.episode });
  }
  const has = (w: EpisodeRef[], e: EpisodeRef) => w.some((x) => x.seasonNumber === e.seasonNumber && x.episodeNumber === e.episodeNumber);
  const out = items.map((it) =>
    it.fromSource && eps.has(it.tmdbId)
      ? { ...it, watchedEpisodes: [...it.watchedEpisodes, ...eps.get(it.tmdbId)!.filter((e) => !has(it.watchedEpisodes, e))] }
      : it,
  );
  for (const [tmdbId, w] of eps) {
    if (known.has(tmdbId) || (lastWatched.get(tmdbId) ?? 0) < sinceMs) continue;
    out.push({ tmdbId, title: "", posterUrl: null, year: null, addedAt: "", watchedEpisodes: w, fromSource: true });
  }
  return out;
}

/** The newest WATCHING_PDS_PAGES diary pages' record values (by rkey). */
async function recentDiaryValues(
  agent: Agent,
  did: string,
  dest: WriteDestination,
): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < WATCHING_PDS_PAGES; page++) {
    const res = await listRecords(agent, dest, {
      repo: did,
      collection: WATCH_COLLECTION,
      limit: 100,
      cursor,
    });
    for (const r of res.records) out.push(r.value);
    cursor = res.records.length > 0 ? res.cursor : undefined;
    if (!cursor) break;
  }
  return out;
}

/**
 * The Watching grid from the currently-watching items and each show's newest
 * dated watch (ms by tmdbId; see ./watchingRank for the rule). The rest is
 * TMDB, for at most WATCHING_MAX_NEXT_LOOKUPS shows. Shared by the PDS path
 * above and the appview's (readers.watching).
 */
export async function watchingFrom(
  items: CurrentlyWatchingItem[],
  lastWatched: Map<number, number>,
  nowMs: number = Date.now(),
  // Shows recently put on the watchlist (./watchingRank nextUpCandidates):
  // after the shows logged this week, before the older ones, at most a few.
  recentAdds: WatchlistAdd[] = [],
  // Every dated last watch, whole history; only for Next up's floor (see
  // below). Absent: `lastWatched` serves.
  olderLastWatched?: () => Map<number, number>,
): Promise<WatchingResult> {
  // Shows the user removed from Next up (records.ts setNextUpHidden) are left
  // out of everything here, the counts below included: the rest of the app
  // (show page, profile, watchlist) still sees them as before.
  const shown = shownInNextUp(items);
  const recent = recentInProgress(shown, lastWatched, nowMs);
  const today = airedToday(nowMs);
  const adds = shownInNextUp(recentAdds);
  // "Bump next" (records.ts setNextUpBumped): first, whatever their dates.
  const bumped = bumpedShows<CurrentlyWatchingItem>(shown, adds);
  const candidates = nextUpCandidates<CurrentlyWatchingItem>(recent, lastWatched, adds, nowMs, bumped);
  const toCard = async (item: CurrentlyWatchingItem, fromWatchlist: boolean) => {
    const computed = await computeNext(item, today, fromWatchlist, fromWatchlist);
    if (!computed) return null;
    // A show known only from Popfeed logs (withSourceLogs) has no title of its own.
    const d = item.title === "" ? computed.detail : undefined;
    return {
      tmdbId: item.tmdbId,
      title: d?.title ?? item.title,
      year: d?.year ?? item.year,
      posterUrl: d?.posterUrl ?? item.posterUrl,
      stillUrl: computed.stillUrl,
      backdropUrl: computed.backdropUrl,
      ...(computed.afterStillUrl ? { afterStillUrl: computed.afterStillUrl } : {}),
      next: computed.next,
      watched: item.watchedEpisodes,
      seasonEpisodeCounts: computed.seasonEpisodeCounts,
      ...(computed.upcoming ? { upcoming: { label: upcomingLabel(computed.next.airDate, today) } } : {}),
    } satisfies WatchingShow;
  };
  // Fewer than four cards (NEXT_UP_FLOOR): topped up with shows started long ago, most
  // recently watched first (./watchingRank pickNextUpCards). Their last
  // watches beyond the 180-day window come from `olderLastWatched`, asked
  // only then (the index's whole-history query; the PDS map already holds
  // every dated watch it read).
  // Every dated last watch, whole history, asked once (the floor's pool
  // and the pool shows' recency).
  let older: Map<number, number> | null = null;
  const olderMap = () => (older ??= olderLastWatched ? olderLastWatched() : lastWatched);
  const addedMs = new Map(recentAdds.map((a) => [a.tmdbId, a.addedMs]));
  const shows = await pickNextUpCards(
    candidates,
    ({ item, group }) => toCard(item, group !== "watching"),
    () => floorPool(shown, olderMap(), new Set(candidates.map((c) => c.item.tmdbId))),
    (item) => toCard(item, false),
    (card) => card.upcoming !== undefined,
    // From place 3 on: the person's last action on the show.
    ({ item, group }) =>
      group === "add"
        ? (addedMs.get(item.tmdbId) ?? 0)
        : group === "bumped"
          ? (item.nextUpBumpedMs ?? 0)
          : (lastWatched.get(item.tmdbId) ?? 0),
    (item) => olderMap().get(item.tmdbId) ?? 0,
  );
  return {
    shows,
    inProgressCount: shown.length,
    recentCount: recent.length,
    bumpedTmdbIds: bumpedShows(items, recentAdds).map((b) => b.tmdbId),
  };
}
