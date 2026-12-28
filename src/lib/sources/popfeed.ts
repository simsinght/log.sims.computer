/**
 * Popfeed as a source tvlog reads where it lives (social.popfeed.*) and never
 * writes or copies: pure mappings from an account's Popfeed records to the
 * shapes tvlog's readers already consume, and the merge with its own
 * at.stim.tv.* records. The server side (reads, caching, the per-account
 * state) is ./read.ts. Another lexicon would be another module beside this
 * one yielding the same shapes.
 *
 * Shelves and episode ticks (social.popfeed.feed.list / .listItem): the TV
 * shelves only, mapped as src/lib/lists.ts planListCopy maps them (which
 * also resolves a shelf item's missing listType through its list), as
 * records at the keys tvlog's own would have (the show's TMDB id), cid ""
 * (not tvlog's: never written). Popfeed's other lists are not shown.
 *
 * The rule (mergeListSources): per show, ONE source decides. Where the
 * account has its own shelf item for a show, that item is the show's
 * state (shelf, ticks, Next up flags) and Popfeed's for that show is not
 * read; where it has none, Popfeed's is. Any tvlog action on a show starts
 * from what the page showed (Popfeed's item, when that was it) and writes
 * tvlog's own item, so the action sticks and tvlog decides that show from
 * then on (src/lib/atproto/records.ts findWorkItem).
 *
 * Ratings (social.popfeed.feed.review of a show or a season): a rating at
 * the subject's key, used only where the account has no tvlog rating of
 * it. A season names its show by identifiers.tmdbTvSeriesId (its tmdbId is
 * TMDB's season id); a rating of 0 is no rating (tvlog's scale is 1-10); a
 * subject reviewed twice shows the latest; a text flagged containsSpoilers
 * is left out (tvlog has no spoiler flag), its stars are kept.
 *
 * Erasable TS, relative imports only (the checks load it under strip-types).
 */
import { copyPlanRecords, isShelfListType, planListCopy, type KeyedRecord, type ListRecordIn } from "../lists.ts";
import { RATING_COLLECTION, ratingRkey, toRating, type Rating } from "../ratings.ts";

export const POPFEED_REVIEW_COLLECTION = "social.popfeed.feed.review";

/** A record as readers meet it: uri, cid ("" for one tvlog didn't write) and value. */
export type SourceRecord = ListRecordIn & { cid: string };

export interface SourceLists {
  lists: SourceRecord[];
  items: SourceRecord[];
}

/** The account's TV shelves and shelf items as its Popfeed records say (cid ""). */
export function popfeedShelfRecords(did: string, lists: KeyedRecord[], items: KeyedRecord[], now: string): SourceLists {
  const recs = copyPlanRecords(did, planListCopy(did, lists, items, now));
  const unwritten = (r: ListRecordIn): SourceRecord => ({ ...r, cid: "" });
  return {
    lists: recs.lists.filter((l) => isShelfListType(l.value.listType)).map(unwritten),
    items: recs.items.filter((it) => isShelfListType(it.value.listType)).map(unwritten),
  };
}

const rkeyOf = (uri: string) => uri.slice(uri.lastIndexOf("/") + 1);

/**
 * tvlog's own records with another source's shelves merged in (see the
 * header): a show's item comes from tvlog when it has one at the show's
 * key, else from the other source; a shelf list record likewise. Newest key
 * first, as listRecords.
 */
export function mergeListSources(own: SourceLists, other: SourceLists): SourceLists {
  const lists = new Map(own.lists.map((r) => [rkeyOf(r.uri), r]));
  for (const l of other.lists) if (!lists.has(rkeyOf(l.uri))) lists.set(rkeyOf(l.uri), l);
  const items = new Map(own.items.map((r) => [rkeyOf(r.uri), r]));
  for (const it of other.items) if (!items.has(rkeyOf(it.uri))) items.set(rkeyOf(it.uri), it);
  const desc = (a: SourceRecord, b: SourceRecord) => (a.uri < b.uri ? 1 : a.uri > b.uri ? -1 : 0);
  return { lists: [...lists.values()].sort(desc), items: [...items.values()].sort(desc) };
}

/**
 * How many shows the other source adds to the account's own shelf items
 * (`ownKeys`: the record keys of its own items): the shows only it has.
 */
export function addedShows(ownKeys: ReadonlySet<string>, other: SourceLists): number {
  let n = 0;
  for (const it of other.items) if (!ownKeys.has(rkeyOf(it.uri))) n++;
  return n;
}

function posInt(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : NaN;
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** A Popfeed rating, marked with its source (readers keep it read-only). */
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
