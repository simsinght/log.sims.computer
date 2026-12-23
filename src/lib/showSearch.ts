/**
 * The redesigned search's server side (search-redo; not wired into /search
 * yet): one answer per query with everything a row needs to be judged, so
 * the client makes ONE request per settled query.
 *
 *  - shows: TMDB /search/tv with the original title, origin country and
 *    genres (a row's context line: "2001 · UK", "2023 · Japan · 葬送のフリーレン");
 *    results without a poster and with no votes sink to the end.
 *  - people: TMDB /search/person, only when the shows look like a miss
 *    (none of them has every word of the query in its title: "bryan
 *    cranston"), or when asked (`people=1`, the "People named …" row).
 *  - didYouMean: nothing at all for a word query of 4+ letters (a typo,
 *    "sevrance"): one more /search/tv on its first three letters, kept to
 *    the titles within a small edit distance.
 *  - top (`top=1`): the first show's span, season count and status from the
 *    show detail the app already caches (days), raced against TOP_WAIT_MS so
 *    a cold detail never holds the answer up.
 *
 * Answers are cached in memory for CACHE_MS per folded query (Back, retyping
 * and a second device cost nothing upstream). Upstream calls per uncached
 * query: 1 usually; 2 for a name; 3 for a typo (tv, person, prefix).
 */
import { getShowDetailShared, searchPeople, searchTvRich, type TmdbTvSearchHit } from "@/lib/tmdb";
import type { TmdbPersonSearchResult } from "@/lib/personSearch";
import { foldText, matchesAllWords, nearMiss } from "@/lib/searchText";

export type ShowHit = Omit<TmdbTvSearchHit, "popularity">;
export type PersonHit = TmdbPersonSearchResult;

export interface TopHit {
  tmdbId: number;
  /** "2022–" while running, "2008–2013" once ended, "2024" for one year. */
  span: string | null;
  seasons: number;
  /** "Ended", "Canceled", "Returning", "In production", or null. */
  status: string | null;
}

export interface ShowSearchAnswer {
  query: string;
  shows: ShowHit[];
  people: PersonHit[];
  /** Whether people were searched (an empty list then means none matched). */
  peopleSearched: boolean;
  didYouMean: ShowHit[];
  top: TopHit | null;
}

const CACHE_MS = 10 * 60_000;
const CACHE_MAX = 400;
const TOP_WAIT_MS = 600;

type Entry = { at: number; answer: Promise<ShowSearchAnswer> };
const cache: Map<string, Entry> =
  ((globalThis as { __tvlogShowSearch?: Map<string, Entry> }).__tvlogShowSearch ??= new Map());

/** Upstream counts for the preview's log line (counts only). */
export const showSearchCounts = { answers: 0, cacheHits: 0, upstream: 0 };

export function searchShowsCached(
  query: string,
  opts: { people?: boolean; top?: boolean } = {},
): Promise<ShowSearchAnswer> {
  const folded = foldText(query);
  const key = `${folded}|${opts.people ? 1 : 0}|${opts.top ? 1 : 0}`;
  const hit = cache.get(key);
  showSearchCounts.answers++;
  if (hit && Date.now() - hit.at < CACHE_MS) {
    showSearchCounts.cacheHits++;
    cache.delete(key);
    cache.set(key, hit);
    return hit.answer;
  }
  const answer = searchShows(query, opts);
  cache.set(key, { at: Date.now(), answer });
  answer.catch(() => cache.delete(key));
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
  return answer;
}

function sinkJunk(hits: TmdbTvSearchHit[]): ShowHit[] {
  const good: ShowHit[] = [];
  const junk: ShowHit[] = [];
  for (const hit of hits) {
    const h: ShowHit = { ...hit };
    delete (h as Partial<TmdbTvSearchHit>).popularity;
    (!h.posterPath && h.votes === 0 ? junk : good).push(h);
  }
  return [...good, ...junk];
}

async function searchShows(query: string, opts: { people?: boolean; top?: boolean }): Promise<ShowSearchAnswer> {
  const q = query.trim();
  showSearchCounts.upstream++;
  const shows = sinkJunk(await searchTvRich(q));
  const titleHit = shows.some((s) => matchesAllWords(s.title, q) || (s.originalTitle && matchesAllWords(s.originalTitle, q)));
  const wantPeople = opts.people || (!titleHit && foldText(q).length >= 3);
  let people: PersonHit[] = [];
  if (wantPeople) {
    showSearchCounts.upstream++;
    people = await searchPeople(q).catch(() => []);
  }

  let didYouMean: ShowHit[] = [];
  const folded = foldText(q);
  if (shows.length === 0 && people.length === 0 && folded.length >= 4 && !folded.includes(" ")) {
    showSearchCounts.upstream++;
    const near = await searchTvRich(folded.slice(0, 3)).catch(() => []);
    didYouMean = sinkJunk(near.filter((h) => nearMiss(h.title, q))).slice(0, 3);
  }

  let top: TopHit | null = null;
  const first = shows[0] ?? didYouMean[0];
  if (opts.top && first) {
    top = await Promise.race([
      topHit(first.tmdbId),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), TOP_WAIT_MS)),
    ]);
  }
  return { query: q, shows, people, peopleSearched: wantPeople, didYouMean, top };
}

const STATUS: Record<string, string> = {
  Ended: "Ended",
  Canceled: "Canceled",
  "Returning Series": "Returning",
  "In Production": "In production",
  Planned: "Planned",
};

async function topHit(tmdbId: number): Promise<TopHit | null> {
  try {
    const d = await getShowDetailShared(tmdbId);
    const seasons = d.seasons.filter((s) => s.seasonNumber > 0).length;
    const last = d.lastAiredDate?.slice(0, 4) ?? null;
    const ended = d.status === "Ended" || d.status === "Canceled";
    const span = !d.year ? null : ended ? (last && last !== d.year ? `${d.year}–${last}` : d.year) : `${d.year}–`;
    return { tmdbId, span, seasons, status: d.status ? (STATUS[d.status] ?? null) : null };
  } catch {
    return null;
  }
}
