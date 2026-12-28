/**
 * Popfeed as a source tvlog reads where it lives (social.popfeed.*), never
 * copies: pure mappings from an account's Popfeed records to the shapes
 * tvlog's readers already consume, and the merge with its own at.stim.tv.*
 * records. The server side (reads, caching) is ./read.ts. Another lexicon
 * would be another module beside this one yielding the same shapes.
 *
 * Shelves and episode ticks (social.popfeed.feed.list / .listItem): the same
 * mapping the one-time copy used (src/lib/lists.ts planListCopy, which also
 * resolves a shelf item's missing listType through its list), as records at
 * the keys tvlog's own would have, cid "" (not tvlog's: never written).
 * Merged with the account's own records by key (the show's TMDB id for a
 * shelf item, the list's key for a list): where both have one, tvlog's own
 * decides the shelf and the display fields, and the episodes are the union
 * (a tick in either app counts). So an account the old copy already ran for
 * shows each show once.
 *
 * Ratings (social.popfeed.feed.review of a show or a season): a rating at
 * the subject's key, used only where the account has no tvlog rating of
 * it. A season names its show by identifiers.tmdbTvSeriesId (its tmdbId is
 * TMDB's season id); a rating of 0 is no rating (tvlog's scale is 1-10); a
 * subject reviewed twice shows the latest; a text flagged containsSpoilers
 * is not shown (tvlog has no spoiler flag yet), its rating is.
 *
 * Erasable TS, relative imports only (the checks load it under strip-types).
 */
import { copyPlanRecords, isShelfListType, planListCopy, type KeyedRecord, type ListRecordIn } from "../lists.ts";
import { RATING_COLLECTION, ratingRkey, toRating, type Rating } from "../ratings.ts";

export const POPFEED_REVIEW_COLLECTION = "social.popfeed.feed.review";

/** A record as readers meet it: uri, cid ("" for one tvlog didn't write) and value. */
export type SourceRecord = ListRecordIn & { cid: string };

/** The account's shelves and lists as its Popfeed records say (cid ""). */
export function popfeedListRecords(
  did: string,
  lists: KeyedRecord[],
  items: KeyedRecord[],
  now: string,
): { lists: SourceRecord[]; items: SourceRecord[] } {
  const recs = copyPlanRecords(did, planListCopy(did, lists, items, now));
  const unwritten = (r: ListRecordIn): SourceRecord => ({ ...r, cid: "" });
  return { lists: recs.lists.map(unwritten), items: recs.items.map(unwritten) };
}

type Ep = { seasonNumber: number; episodeNumber: number; tmdbId?: string };

function episodesOf(v: unknown): Ep[] {
  return Array.isArray(v)
    ? v.filter((e): e is Ep => !!e && typeof e === "object" && Number.isInteger((e as Ep).seasonNumber) && Number.isInteger((e as Ep).episodeNumber))
    : [];
}

/**
 * tvlog's own records with another source's merged in (see the header): by
 * URI, own first; a shelf item both have keeps tvlog's value with the
 * union of the episodes. Newest key first, as listRecords.
 */
export function mergeListSources(
  own: { lists: SourceRecord[]; items: SourceRecord[] },
  other: { lists: SourceRecord[]; items: SourceRecord[] },
): { lists: SourceRecord[]; items: SourceRecord[] } {
  const byUri = <T extends SourceRecord>(rs: T[]) => new Map(rs.map((r) => [r.uri, r]));
  const lists = byUri(own.lists);
  for (const l of other.lists) if (!lists.has(l.uri)) lists.set(l.uri, l);
  const items = byUri(own.items);
  for (const it of other.items) {
    const mine = items.get(it.uri);
    if (!mine) {
      items.set(it.uri, it);
      continue;
    }
    if (!isShelfListType(mine.value.listType)) continue;
    const have = episodesOf(mine.value.watchedEpisodes);
    const seen = new Set(have.map((e) => `${e.seasonNumber}-${e.episodeNumber}`));
    const extra = episodesOf(it.value.watchedEpisodes).filter((e) => !seen.has(`${e.seasonNumber}-${e.episodeNumber}`));
    if (extra.length > 0) items.set(it.uri, { ...mine, value: { ...mine.value, watchedEpisodes: [...have, ...extra] } });
  }
  const desc = (a: SourceRecord, b: SourceRecord) => (a.uri < b.uri ? 1 : a.uri > b.uri ? -1 : 0);
  return { lists: [...lists.values()].sort(desc), items: [...items.values()].sort(desc) };
}

/** Whether the account's Popfeed records hold anything tvlog shows (a TV shelf item or list). */
export function hasPopfeedTvLists(recs: { lists: SourceRecord[]; items: SourceRecord[] }): boolean {
  return recs.items.length > 0 || recs.lists.some((l) => !isShelfListType(l.value.listType));
}

function posInt(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : NaN;
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** A Popfeed rating, marked with its source for a quiet "Popfeed" label. */
export type SourcedRating = Rating & { source: "popfeed" };

/**
 * The account's Popfeed show and season ratings by tvlog rating key
 * (`<tmdbId>`, `<tmdbId>-s<n>`), as tvlog ratings (see the header).
 * Episode reviews are left out: tvlog has no episode rating to show them as.
 */
export function popfeedRatings(reviews: KeyedRecord[]): Map<string, SourcedRating> {
  const out = new Map<string, SourcedRating>();
  for (const r of reviews) {
    const v = r.value;
    const t = v.creativeWorkType;
    const ids = (v.identifiers && typeof v.identifiers === "object" ? v.identifiers : {}) as Record<string, unknown>;
    let tmdbId: number | null;
    let season: number | null = null;
    if (t === "tv_show" || t === "tv") tmdbId = posInt(ids.tmdbId) ?? posInt(ids.tmdbTvSeriesId);
    else if (t === "tv_season") {
      tmdbId = posInt(ids.tmdbTvSeriesId);
      season = typeof ids.seasonNumber === "number" && Number.isInteger(ids.seasonNumber) && ids.seasonNumber >= 0 ? ids.seasonNumber : null;
      if (season === null) continue;
    } else continue;
    if (tmdbId === null) continue;
    const stars = typeof v.rating === "number" && Number.isInteger(v.rating) && v.rating >= 1 && v.rating <= 10 ? v.rating : null;
    if (stars === null) continue;
    const createdAt = typeof v.createdAt === "string" ? v.createdAt : "";
    const text = typeof v.text === "string" && v.containsSpoilers !== true ? v.text.trim() : "";
    const rkey = ratingRkey({ tmdbId, season, episode: null });
    const rating = toRating(rkey, {
      $type: RATING_COLLECTION,
      tmdbId: String(tmdbId),
      ...(season !== null ? { season } : {}),
      rating: stars,
      ...(text ? { review: text } : {}),
      ...(t !== "tv_season" && typeof v.title === "string" && v.title ? { title: v.title } : {}),
      createdAt,
    });
    if (!rating) continue;
    const prev = out.get(rkey);
    if (prev && prev.createdAt >= rating.createdAt) continue;
    out.set(rkey, { ...rating, source: "popfeed" });
  }
  return out;
}
