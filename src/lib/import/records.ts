/**
 * atproto write helpers for the importer: value builders that mirror
 * src/lib/atproto/records.ts byte-for-byte (bulk mode — posterUrl instead of an
 * uploaded blob), the rate-limit backoff wrapper, and list/idempotency helpers.
 * Erasable-syntax-only (shared by the CLI and the web route).
 */
import type { Agent } from "@atproto/api";
import type { WorkGroup, WatchedEpisode, PlayEvent } from "./parse.ts";
import { traktWatchedAt, workKey } from "./parse.ts";
import { TV, TV_SHOW_WORK_TYPE } from "../mediaType.ts";
import { isShelfItem } from "../lists.ts";
import type { WorkDetail } from "./tmdb.ts";
import {
  PUBLIC_REPO,
  createRecord as writeCreate,
  listRecords as seamListRecords,
  type WriteDestination,
} from "../atproto/write.ts";
import { POINTS, rateLimitResetAt, now as budgetNow, sleep as budgetSleep, waitForBulkBudget } from "../atproto/writeBudget.ts";

export const LIST_COLLECTION = "social.popfeed.feed.list";
export const LIST_ITEM_COLLECTION = "social.popfeed.feed.listItem";
export const WATCH_COLLECTION = "at.stim.tv.log";
export const IMPORT_TAG = "trakt-import";
export const WRITE_BATCH = 200;

// The shelf lists the import writes into: TV only (it never creates
// Popfeed's movie lists).
export type ListType =
  | "currently_watching_tv_shows"
  | "watched_tv_shows"
  | "tv_show_watchlist";

export const LIST_NAMES: Record<ListType, string> = {
  currently_watching_tv_shows: "Currently Watching",
  watched_tv_shows: "Watched Shows",
  tv_show_watchlist: "TV Watchlist",
};

export interface RepoRecord {
  uri: string;
  cid: string;
  value: Record<string, unknown>;
}

export interface StrongRef {
  uri: string;
  cid: string;
}

export async function listAllRecords(
  agent: Agent,
  did: string,
  collection: string,
  dest: WriteDestination = PUBLIC_REPO,
): Promise<RepoRecord[]> {
  const out: RepoRecord[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 500; page++) {
    const res = await seamListRecords(agent, dest, {
      repo: did,
      collection,
      limit: 100,
      cursor,
    });
    for (const r of res.records) {
      out.push({
        uri: r.uri,
        cid: r.cid,
        value: r.value,
      });
    }
    cursor = res.cursor;
    if (!cursor || res.records.length === 0) break;
  }
  return out;
}

export interface RateLimitOptions {
  // Called before sleeping out a rate-limit window, with the wait in ms.
  onWait?: (waitMs: number) => void;
}

/**
 * Retries `fn` when the PDS refuses it for the rate limit, sleeping until the
 * reset it names (write.ts turns the refusal into RateLimitedError with the
 * reset time; a bare 429 still counts). For bulk jobs only: an interactive
 * route lets the refusal through as a 429 instead (src/lib/apiErrors.ts).
 */
export async function withRateLimit<T>(
  fn: () => Promise<T>,
  opts: RateLimitOptions = {},
): Promise<T> {
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const resetAt = rateLimitResetAt(err);
      if (resetAt === undefined || attempt === 7) throw err;
      const waitMs = resetAt === null ? 60_000 : Math.max(1000, resetAt - budgetNow());
      opts.onWait?.(waitMs);
      await budgetSleep(waitMs + 2000);
    }
  }
  throw new Error("unreachable");
}

export function targetListType(
  g: WorkGroup,
  detail: WorkDetail | null,
): ListType {
  const total = detail?.numberOfEpisodes ?? null;
  if (total !== null && g.episodes.size >= total) return "watched_tv_shows";
  return "currently_watching_tv_shows";
}

export async function ensureList(
  agent: Agent,
  did: string,
  listType: ListType,
  existingLists: RepoRecord[],
  cache: Map<ListType, string>,
): Promise<string> {
  const cached = cache.get(listType);
  if (cached) return cached;
  const existing = existingLists.find((r) => r.value.listType === listType);
  if (existing) {
    cache.set(listType, existing.uri);
    return existing.uri;
  }
  await waitForBulkBudget(did, POINTS.create);
  const created = await withRateLimit(() =>
    writeCreate(agent, PUBLIC_REPO, {
      repo: did,
      collection: LIST_COLLECTION,
      record: {
        $type: LIST_COLLECTION,
        name: LIST_NAMES[listType],
        listType,
        authorDid: did,
        description: "",
        createdAt: new Date().toISOString(),
      },
      validate: false,
    }),
  );
  existingLists.push({ uri: created.uri, cid: created.cid, value: {} });
  cache.set(listType, created.uri);
  return created.uri;
}

export function buildListItemValue(
  g: WorkGroup,
  detail: WorkDetail | null,
  listUri: string,
  listType: ListType,
  addedAt: string,
  mergedEpisodes: WatchedEpisode[],
): Record<string, unknown> {
  const identifiers: Record<string, string> = { tmdbId: String(g.tmdbId) };
  if (g.imdbId) identifiers.imdbId = g.imdbId;

  const value: Record<string, unknown> = {
    $type: LIST_ITEM_COLLECTION,
    title: g.title || detail?.title || "",
    identifiers,
    creativeWorkType: TV_SHOW_WORK_TYPE,
    listUri,
    listType,
    addedAt,
  };
  if (detail) {
    if (detail.genres.length) value.genres = detail.genres;
    if (detail.releaseDate) value.releaseDate = detail.releaseDate;
    if (detail.posterUrl) value.posterUrl = detail.posterUrl;
    if (detail.backdropUrl) value.backdropUrl = detail.backdropUrl;
    if (detail.mainCredit) value.mainCredit = detail.mainCredit;
    if (detail.mainCreditRole) value.mainCreditRole = detail.mainCreditRole;
  }
  if (mergedEpisodes.length > 0) value.watchedEpisodes = mergedEpisodes;
  return value;
}

export function buildWatchValue(
  ev: PlayEvent,
  rewatch: boolean,
  subject: StrongRef,
): Record<string, unknown> {
  const value: Record<string, unknown> = {
    $type: WATCH_COLLECTION,
    subject,
    tmdbId: String(ev.workTmdbId),
    mediaType: TV,
    createdAt: new Date().toISOString(),
    tags: [IMPORT_TAG],
  };
  // An undated play is written without the field (not null, not "").
  if (ev.watchedAt) value.watchedAt = ev.watchedAt;
  if (rewatch) value.rewatch = true;
  if (ev.season !== undefined) value.season = ev.season;
  if (ev.episode !== undefined) value.episode = ev.episode;
  return value;
}

export function planWatchValue(
  ev: PlayEvent,
  rewatch: boolean,
): Record<string, unknown> {
  return buildWatchValue(ev, rewatch, { uri: "", cid: "" });
}

/**
 * A diary record's import identity: tmdbId|watchedAt|season|episode. An
 * undated record has an empty watchedAt, so every undated play of the same
 * thing shares one key; use watchKeys over a whole list to tell them apart.
 */
export function watchKey(v: Record<string, unknown>): string {
  return [v.tmdbId ?? "", v.watchedAt ?? "", v.season ?? "", v.episode ?? ""].join(
    "|",
  );
}

/**
 * watchKey for each record, with undated ones numbered by occurrence
 * ("1396||1|1#1", "1396||1|1#2", in list order): two undated plays of an
 * episode are two plays, yet indistinguishable, so the nth undated play here matches the
 * nth already in the repo. A re-import then writes only the undated plays
 * beyond those already there, and never duplicates them. (Dated keys stay
 * plain: two plays at the same instant are one.)
 */
export function watchKeys(values: Record<string, unknown>[]): string[] {
  const seen = new Map<string, number>();
  return values.map((v) => {
    // A record stamped with a placeholder date (an epoch watchedAt from some
    // earlier writer) counts as the undated play it stands for.
    const watchedAt = traktWatchedAt(v.watchedAt);
    const key = watchKey({ ...v, watchedAt });
    if (watchedAt) return key;
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    return `${key}#${n}`;
  });
}

export function mergeEpisodes(
  prev: WatchedEpisode[],
  next: WatchedEpisode[],
): WatchedEpisode[] {
  const out = new Map<string, WatchedEpisode>();
  for (const e of prev) out.set(`${e.seasonNumber}-${e.episodeNumber}`, e);
  for (const e of next) {
    const k = `${e.seasonNumber}-${e.episodeNumber}`;
    if (!out.has(k)) out.set(k, e);
  }
  return [...out.values()];
}

// Index the existing TV show SHELF listItems by workKey ("tv:<tmdbId>") for
// the create/update diff. Other items are left out, never matched, never
// rewritten: a movie an earlier import shelved (whose TMDB id can equal a
// show's), and a show's item on a custom list (src/lib/lists.ts), which the
// shelf phases must never move onto a shelf.
export function indexExistingItems(
  existingItems: RepoRecord[],
): Map<string, RepoRecord> {
  const itemByTmdb = new Map<string, RepoRecord>();
  for (const it of existingItems) {
    if (!isShelfItem(it.value)) continue;
    const ids = (it.value.identifiers ?? {}) as Record<string, unknown>;
    const t = ids.tmdbId ?? ids.tmdbTvSeriesId;
    if (t) itemByTmdb.set(workKey(t as string), it);
  }
  return itemByTmdb;
}
