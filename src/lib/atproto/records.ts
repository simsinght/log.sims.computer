import type { Agent } from "@atproto/api";
import {
  getWorkDetail,
  getEpisodeTmdbId,
  type WorkDetail,
} from "@/lib/tmdb";
import {
  PUBLIC_REPO,
  createRecord as writeCreate,
  putRecord as writePut,
  deleteRecord as writeDelete,
  applyWritesCreate,
  getRecord as seamGetRecord,
  listRecords as seamListRecords,
  type WriteDestination,
} from "@/lib/atproto/write";
import type { WatchlistRoute } from "@/lib/atproto/routing";
import { SpaceCredentialManager } from "@/lib/atproto/space-credentials";
import { episodeAlreadyWatched } from "@/lib/nextEpisode";
import { setWhen, withPrecision, type WatchPrecision } from "@/lib/watchDate";
import { TV, TV_SHOW_WORK_TYPE, isTvMediaType, isTvShowItem } from "@/lib/mediaType";
import {
  LIST_COLLECTION,
  LIST_ITEM_COLLECTION,
  isShelfItem,
  listUriFor,
  shelfItemRkey,
  shelfListRkey,
  WATCHED_LIST_TYPE,
  WATCHING_LIST_TYPE,
  WATCHLIST_LIST_TYPE,
  type ListType,
} from "@/lib/lists";
import { ensureOwnLists, readListRecords } from "@/lib/atproto/listCopy";
import { popfeedShelfItemNow } from "@/lib/sources/read";
import { spaceMemberDids } from "@/lib/atproto/spaces";
import {
  invalidateListItems,
  readListItemsCached as readListItemsCachedWith,
} from "@/lib/atproto/listItemCache";

export { invalidateListItems };

// The cached scan (see ./listItemCache) for the read-only list readers
// below: the account's own listItems with its Popfeed shelves merged in
// (./listCopy readListRecords, src/lib/sources).
function readListItemsCached(agent: Agent, did: string) {
  return readListItemsCachedWith(did, async () => (await readListRecords(agent, did)).items);
}

// The shelves and lists live in tvlog's own collections (src/lib/lists.ts).
export { LIST_COLLECTION, LIST_ITEM_COLLECTION };
export const WATCH_COLLECTION = "at.stim.tv.log";
// The shared-watchlist space's record type. A lightweight per-show entry —
// written into each member's own space-repo, no list/blob machinery.
// Spaces don't validate lexicons; its lexicon (lexicons/at.stim.tv.watchlistItem.json)
// documents the shape.
export const WATCHLIST_ITEM_COLLECTION = "at.stim.tv.watchlistItem";

// applyWrites accepts up to 200 operations per request.
const WRITE_BATCH = 200;

// "Watched" state is which shelf a show's item sits on (as Popfeed models
// it; there is no status field). A show logged per-episode is "currently
// watching", a show logged whole is "watched". tvlog is TV only
// (src/lib/mediaType.ts). The shelf type is src/lib/lists.ts ListType.
export type { ListType };

function targetListType(isPerEpisode: boolean): ListType {
  return isPerEpisode ? WATCHING_LIST_TYPE : WATCHED_LIST_TYPE;
}

interface StrongRef {
  uri: string;
  cid: string;
}

export interface WatchedEpisode {
  seasonNumber: number;
  episodeNumber: number;
  tmdbId?: string;
}

interface ListItemValue {
  identifiers: Record<string, string>;
  creativeWorkType: string;
  listUri: string;
  listType: string;
  title?: string;
  addedAt: string;
  watchedEpisodes?: WatchedEpisode[];
  [key: string]: unknown;
}

export async function listAllRecords(
  agent: Agent,
  did: string,
  collection: string,
  maxPages = 20,
): Promise<{ uri: string; cid: string; value: Record<string, unknown> }[]> {
  const out: { uri: string; cid: string; value: Record<string, unknown> }[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const res = await seamListRecords(agent, PUBLIC_REPO, {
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

/**
 * The shelf's list URI. Shelves have fixed record keys (their listType), and
 * every list write first goes through ensureOwnLists (./listCopy), whose
 * copy always writes the three shelf records, so the record exists; nothing
 * to look up or create.
 */
export function ensureList(did: string, listType: ListType): string {
  return listUriFor(did, shelfListRkey(listType));
}

/**
 * Whether a listItem is the SHELF item for TV show `idStr` (a TMDB id): on
 * one of the three built-in TV shelves. Movie items never match, and neither
 * does a show's item on a custom list (src/lib/lists.ts): the shelf machinery
 * (log, watchlist, watched episodes) must never move or rewrite those.
 */
export function matchesWork(
  value: Record<string, unknown>,
  idStr: string,
): boolean {
  if (!isShelfItem(value)) return false;
  const identifiers = value.identifiers as Record<string, unknown> | undefined;
  if (!identifiers) return false;
  // Match on tmdbId; also honor the legacy tmdbTvSeriesId key so pre-migration
  // TV items still resolve.
  return (
    identifiers.tmdbId === idStr || identifiers.tmdbTvSeriesId === idStr
  );
}

interface RepoRecord {
  uri: string;
  cid: string;
  value: Record<string, unknown>;
}

// The account's shelf item for a show: the record at the show's fixed key
// ("<tmdbId>", src/lib/lists.ts shelfItemRkey), read from the PDS (the
// authority; a read-modify-write starts from its copy), optionally only when
// it is on one shelf. One getRecord, no scan: the key can't hold another
// show's item. When tvlog has none, the account's Popfeed shelf item for the
// show (src/lib/sources; cid "": not written, the uri tvlog's key): the
// page showed it, so a write starts from it (putRecord at the key creates
// tvlog's own item, which decides the show from then on).
export async function findWorkItem(
  agent: Agent,
  did: string,
  tmdbId: number,
  listType?: string,
): Promise<RepoRecord | null> {
  const fresh =
    (await seamGetRecord(agent, PUBLIC_REPO, {
      repo: did,
      collection: LIST_ITEM_COLLECTION,
      rkey: shelfItemRkey(tmdbId),
    })) ?? popfeedShelfItemNow(did, tmdbId);
  if (!fresh) return null;
  return matchesWork(fresh.value, String(tmdbId)) &&
    (listType === undefined || fresh.value.listType === listType)
    ? fresh
    : null;
}

export interface ShowListItem {
  uri: string;
  cid: string;
  state: ShowListState;
  watchedEpisodes: WatchedEpisode[];
}

// The show's listItem as the catch-up planner and show page need it: where it
// lives, which list it sits on, and which episodes the account has already
// marked watched. Null when the show has never been added to any list.
// From the merged scan (./listCopy readListRecords: per show, tvlog's own
// item when there is one, else the account's Popfeed one; src/lib/sources).
// Only the state and the episodes are read from it.
export async function getShowListItem(
  agent: Agent,
  did: string,
  tmdbId: number,
): Promise<ShowListItem | null> {
  const item = pickShowItem((await readListRecords(agent, did)).items, tmdbId);
  return item ? toShowListItem(item) : null;
}

/** getShowListItem's shape from a listItem record (pure; index or PDS). */
export function toShowListItem(existing: {
  uri: string;
  cid: string;
  value: Record<string, unknown>;
}): ShowListItem {
  const watchedEpisodes = watchedEpisodesOf(existing.value);
  return {
    uri: existing.uri,
    cid: existing.cid,
    state: showStateOf(existing.value.listType, watchedEpisodes.length),
    watchedEpisodes,
  };
}

/**
 * The first listItem matching a TV show in listRecords order — findWorkItem's
 * pick, over records already read (the appview's copy). Pure.
 */
export function pickShowItem<T extends { value: Record<string, unknown> }>(
  items: T[],
  tmdbId: number,
): T | null {
  const idStr = String(tmdbId);
  return items.find((r) => matchesWork(r.value, idStr)) ?? null;
}

function dedupeEpisodes(episodes: WatchedEpisode[]): WatchedEpisode[] {
  const seen = new Set<string>();
  const out: WatchedEpisode[] = [];
  for (const ep of episodes) {
    const key = `${ep.seasonNumber}-${ep.episodeNumber}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(ep);
  }
  return out;
}

interface Blob {
  $type: "blob";
  ref: unknown;
  mimeType: string;
  size: number;
}

// A shelf card is drawn from these denormalized fields (Popfeed's display
// set and names), so every listItem write carries the full TMDB-derived
// display set. The poster is a TMDB URL (posterUrl, w500), as on custom-list
// items and the importer's shelf items; nothing is uploaded, so the OAuth
// scopes carry no blob grant. (Items copied from Popfeed carry no blob; a
// few keep a posterUrl that points at the old Popfeed record's blob.)
export interface DisplayFields {
  title: string;
  identifiers: Record<string, string>;
  genres?: string[];
  releaseDate?: string;
  posterUrl?: string;
  poster?: Blob;
  backdropUrl?: string;
  mainCredit?: string;
  mainCreditRole?: string;
}

export function buildDisplayFields(
  detail: WorkDetail,
  title: string,
  existingPoster?: Blob,
  existingPosterUrl?: string,
): DisplayFields {
  const identifiers: Record<string, string> = { tmdbId: String(detail.tmdbId) };
  if (detail.imdbId) identifiers.imdbId = detail.imdbId;

  const fields: DisplayFields = {
    title: title || detail.title,
    identifiers,
    genres: detail.genres,
  };
  if (detail.releaseDate) fields.releaseDate = detail.releaseDate;
  if (detail.backdropUrl) fields.backdropUrl = detail.backdropUrl;
  if (detail.mainCredit) fields.mainCredit = detail.mainCredit;
  if (detail.mainCreditRole) fields.mainCreditRole = detail.mainCreditRole;

  if (existingPoster && existingPosterUrl) {
    fields.poster = existingPoster;
    fields.posterUrl = existingPosterUrl;
  } else {
    const posterUrl = detail.posterUrl("w500");
    if (posterUrl) fields.posterUrl = posterUrl;
  }
  return fields;
}

// A TV show (the only kind of work tvlog writes).
export interface UpsertWorkInput {
  tmdbId: number;
  title: string;
  // Absent: watched, date unknown. (The shelf holds no dates; unused here.)
  watchedAt?: string;
  season?: number;
  episode?: number;
  // Extra episodes to merge into watchedEpisodes in the same putRecord, on top
  // of the season/episode pair above. Used by catch-up backfill.
  episodes?: WatchedEpisode[];
  // Per-episode logging (the currently-watching shelf) without a target
  // episode of its own: a backfill's first put, before its logs land.
  perEpisode?: boolean;
}

export async function upsertListItem(
  agent: Agent,
  did: string,
  input: UpsertWorkInput,
): Promise<StrongRef> {
  return (await upsertListItemWithHistory(agent, did, input)).subject;
}

// upsertListItem, also reporting whether the episode being logged was already
// in the account's history before this write (the listItem's watchedEpisodes
// already held it). POST /api/log uses it to set a watch's rewatch flag,
// reading the same listItem the upsert reads anyway.
export async function upsertListItemWithHistory(
  agent: Agent,
  did: string,
  input: UpsertWorkInput,
): Promise<{ subject: StrongRef; alreadyWatched: boolean }> {
  await ensureOwnLists(agent, did);
  const isPerEpisode = input.perEpisode === true || input.season !== undefined || input.episode !== undefined;
  const listType = targetListType(isPerEpisode);
  const listUri = ensureList(did, listType);

  const detail = await getWorkDetail(TV, input.tmdbId);

  // The show's one shelf item, whichever shelf. A show sitting in the
  // watchlist is found here and putRecord'd in place (same key) with the new
  // listType + listUri, so its first logged episode moves it out of the
  // watchlist into currently-watching rather than creating a duplicate.
  const existing = await findWorkItem(agent, did, input.tmdbId);

  const now = new Date().toISOString();
  const prev = existing?.value as ListItemValue | undefined;

  const display = buildDisplayFields(
    detail,
    input.title,
    prev?.poster as Blob | undefined,
    typeof prev?.posterUrl === "string" ? prev.posterUrl : undefined,
  );

  const episodes = [...(prev?.watchedEpisodes ?? [])];
  const alreadyWatched =
    input.season !== undefined &&
    input.episode !== undefined &&
    episodeAlreadyWatched(episodes, input.season, input.episode);
  if (input.season !== undefined && input.episode !== undefined) {
    const epTmdbId = await getEpisodeTmdbId(
      input.tmdbId,
      input.season,
      input.episode,
    );
    const entry: WatchedEpisode = {
      seasonNumber: input.season,
      episodeNumber: input.episode,
    };
    if (epTmdbId) entry.tmdbId = epTmdbId;
    episodes.push(entry);
  }
  if (input.episodes && input.episodes.length > 0) {
    episodes.push(...input.episodes);
  }

  // Built afresh, so `nextUpHiddenAt` (Next up's "Remove", setNextUpHidden
  // below) is not carried over: logging an episode of a show brings it back
  // to Next up, whatever logged it (the log sheet, catch-up, the import's
  // own rebuild of the item).
  const value: ListItemValue = {
    $type: LIST_ITEM_COLLECTION,
    ...display,
    creativeWorkType: TV_SHOW_WORK_TYPE,
    listUri,
    listType,
    addedAt: prev?.addedAt ?? now,
  };
  if (episodes.length > 0) value.watchedEpisodes = dedupeEpisodes(episodes);

  try {
    // At the show's fixed key: a create the first time, an update after.
    const params = {
      repo: did,
      collection: LIST_ITEM_COLLECTION,
      rkey: shelfItemRkey(input.tmdbId),
      record: value,
      validate: false,
    };
    const put = existing
      ? await writePut(agent, PUBLIC_REPO, params)
      : await writeCreate(agent, PUBLIC_REPO, params);
    return { subject: { uri: put.uri, cid: put.cid }, alreadyWatched };
  } finally {
    // Even a failed write may have landed; the next read rescans either way.
    invalidateListItems(did);
  }
}

// One TV play; the record is written with mediaType "tv" (the schema
// requires the field).
export interface CreateWatchInput {
  subject: StrongRef;
  tmdbId: number;
  // Absent: "watched, date unknown" — the record is written without the
  // field (the lexicon makes it optional), never null or "".
  watchedAt?: string;
  // How precisely watchedAt is known (src/lib/watchDate.ts); absent = exact.
  // Never written without watchedAt.
  watchedAtPrecision?: WatchPrecision;
  rewatch?: boolean;
  season?: number;
  episode?: number;
  tags?: string[];
  note?: string;
  // The record key, when the caller picked it (a TID) — a private note
  // shares its log's rkey. Otherwise the PDS assigns one.
  rkey?: string;
}

// `dest` routes the diary record: PUBLIC_REPO (bsky, unchanged) or the user's
// diary space. Either way it's the user's OWN repo, so it stays a self-op.
export async function createWatch(
  agent: Agent,
  did: string,
  input: CreateWatchInput,
  dest: WriteDestination = PUBLIC_REPO,
): Promise<StrongRef> {
  const record: Record<string, unknown> = {
    subject: input.subject,
    tmdbId: String(input.tmdbId),
    mediaType: TV,
    createdAt: new Date().toISOString(),
  };
  // Absent watchedAt: written without either date field.
  if (input.watchedAt) setWhen(record, input.watchedAt, input.watchedAtPrecision);
  if (input.rewatch) record.rewatch = true;
  if (input.season !== undefined) record.season = input.season;
  if (input.episode !== undefined) record.episode = input.episode;
  if (input.tags && input.tags.length > 0) record.tags = input.tags;
  if (input.note) record.note = input.note;

  const created = await writeCreate(agent, dest, {
    repo: did,
    collection: WATCH_COLLECTION,
    rkey: input.rkey,
    record,
    validate: false,
  });
  return { uri: created.uri, cid: created.cid };
}

// Bulk sibling of createWatch: one applyWrites request per WRITE_BATCH records,
// used by catch-up backfill. Deliberately carries no tags/note — backfilled
// episodes are plain diary entries.
export async function createWatches(
  agent: Agent,
  did: string,
  inputs: CreateWatchInput[],
  dest: WriteDestination = PUBLIC_REPO,
): Promise<number> {
  if (inputs.length === 0) return 0;

  const createdAt = new Date().toISOString();
  const writes = inputs.map((input) => {
    const value: Record<string, unknown> = {
      $type: WATCH_COLLECTION,
      subject: input.subject,
      tmdbId: String(input.tmdbId),
      mediaType: TV,
      createdAt,
    };
    if (input.watchedAt) setWhen(value, input.watchedAt, input.watchedAtPrecision);
    if (input.rewatch) value.rewatch = true;
    if (input.season !== undefined) value.season = input.season;
    if (input.episode !== undefined) value.episode = input.episode;
    return {
      collection: WATCH_COLLECTION,
      value,
    };
  });

  let written = 0;
  for (let i = 0; i < writes.length; i += WRITE_BATCH) {
    const batch = writes.slice(i, i + WRITE_BATCH);
    try {
      await applyWritesCreate(agent, dest, {
        repo: did,
        validate: false,
        creates: batch,
      });
    } catch (err) {
      const detail = err instanceof Error ? err.message : "unknown error";
      throw new PartialWriteError(
        `Writing watch records failed after ${written} of ${writes.length}: ${detail}`,
        written,
        writes.length,
        err,
      );
    }
    written += batch.length;
  }
  return written;
}

/**
 * createWatches stopped partway: `written` of `total` logs landed (the
 * first `written` inputs, in order: batches are all-or-nothing). `cause` is
 * the refusal (a RateLimitedError when the PDS limited the account).
 */
export class PartialWriteError extends Error {
  written: number;
  total: number;
  constructor(message: string, written: number, total: number, cause: unknown) {
    super(message, { cause });
    this.name = "PartialWriteError";
    this.written = written;
    this.total = total;
  }
}

export interface CurrentlyWatchingItem {
  tmdbId: number;
  title: string;
  posterUrl: string | null;
  year: string | null;
  addedAt: string;
  watchedEpisodes: { seasonNumber: number; episodeNumber: number }[];
  // Taken out of Next up by the user (the item's `nextUpHiddenAt`): never a
  // Next up card, a watchlist bump or floor padding. Nothing else reads it.
  nextUpHidden?: boolean;
  // "Bump next" on a watchlist show (the item's `nextUpBumpedAt`, ms): Next
  // up's first group, most recently bumped first (src/lib/watchingRank.ts).
  nextUpBumpedMs?: number;
  // The show's item is another app's (its Popfeed shelf item: cid "", never
  // written; src/lib/sources). Its ticks are read as "watched up to the
  // highest one" for the next episode (src/lib/watching.ts computeNext).
  fromSource?: true;
}

/**
 * Whether a shelf item's `nextUpHiddenAt` says the user took the show out
 * of Next up: a parseable datetime (pure).
 */
export function isNextUpHidden(value: Record<string, unknown>): boolean {
  const v = value.nextUpHiddenAt;
  return typeof v === "string" && Number.isFinite(Date.parse(v));
}

/**
 * When a watchlist show was bumped to the front of Next up (its shelf item's
 * `nextUpBumpedAt`, ms), or undefined: not bumped, not a parseable
 * datetime, or not on the watchlist (a bump only means something there;
 * leaving the watchlist drops it). Pure.
 */
export function nextUpBumpedMs(value: Record<string, unknown>): number | undefined {
  if (value.listType !== WATCHLIST_LIST_TYPE) return undefined;
  const v = value.nextUpBumpedAt;
  const ms = typeof v === "string" ? Date.parse(v) : NaN;
  return Number.isFinite(ms) ? ms : undefined;
}

/** An item read from another source (its cid is "": never written; src/lib/sources). */
function sourceFlag(cid: string | undefined): { fromSource?: true } {
  return cid === "" ? { fromSource: true } : {};
}

/** The shown-in-Next-up flags of a shelf item, for the item shapes below. */
function nextUpFlags(value: Record<string, unknown>): { nextUpHidden?: true; nextUpBumpedMs?: number } {
  const bumped = nextUpBumpedMs(value);
  return {
    ...(isNextUpHidden(value) ? { nextUpHidden: true as const } : {}),
    ...(bumped !== undefined ? { nextUpBumpedMs: bumped } : {}),
  };
}

export async function listCurrentlyWatching(
  agent: Agent,
  did: string,
): Promise<CurrentlyWatchingItem[]> {
  return toCurrentlyWatching(await readListItemsCached(agent, did));
}

/**
 * listCurrentlyWatching plus the id of every TV show on any shelf (Currently
 * Watching, TV Watchlist, Watched Shows), from the same cached scan — the
 * home's Discover row leaves those out at no extra request.
 */
export async function listCurrentlyWatchingAndShelved(
  agent: Agent,
  did: string,
  addsSinceMs: number = 0,
): Promise<{
  items: CurrentlyWatchingItem[];
  recentAdds: WatchlistAdd[];
  shelvedIds: number[];
  hasWatchlist: boolean;
  watchlistIds: number[];
}> {
  const all = await readListItemsCached(agent, did);
  const watchlistIds = shelvedTvIds(all.filter((i) => i.value.listType === WATCHLIST_LIST_TYPE));
  return {
    items: toCurrentlyWatching(all),
    recentAdds: toRecentWatchlistAdds(all, addsSinceMs),
    shelvedIds: shelvedTvIds(all),
    hasWatchlist: watchlistIds.length > 0,
    watchlistIds,
  };
}

/** The tmdbIds of the TV shows among listItem values, on any list (pure). */
export function shelvedTvIds(items: { value: Record<string, unknown> }[]): number[] {
  const out = new Set<number>();
  for (const { value } of items) {
    if (!isTvShowItem(value)) continue;
    const identifiers = value.identifiers as Record<string, unknown> | undefined;
    const tmdbId = Number(identifiers?.tmdbId ?? identifiers?.tmdbTvSeriesId);
    if (Number.isInteger(tmdbId) && tmdbId > 0) out.add(tmdbId);
  }
  return [...out];
}

/**
 * Whether a listItem is a show in progress for the home's Watching grid: on
 * Currently Watching, or on the watchlist with episodes already watched (a
 * show the import found partly seen stays on the watchlist; see
 * src/lib/import/importer.ts). The grid's own recency rule
 * (src/lib/watchingRank.ts) still decides whether it shows.
 */
export function isInProgressItem(value: Record<string, unknown>): boolean {
  if (!isTvShowItem(value)) return false;
  if (value.listType === WATCHING_LIST_TYPE) return true;
  return value.listType === WATCHLIST_LIST_TYPE && watchedEpisodesOf(value).length > 0;
}

// A listItem's well-formed watchedEpisodes.
function watchedEpisodesOf(value: Record<string, unknown>): WatchedEpisode[] {
  const raw = Array.isArray(value.watchedEpisodes)
    ? (value.watchedEpisodes as WatchedEpisode[])
    : [];
  return raw.filter(
    (e) => typeof e?.seasonNumber === "number" && typeof e?.episodeNumber === "number",
  );
}

/** A TV show put on the watchlist, with when (the listItem's addedAt, ms). */
export type WatchlistAdd = CurrentlyWatchingItem & { addedMs: number };

/**
 * The TV shows on the public watchlist added at or after `sinceMs`, by the
 * listItem's `addedAt`: set when the show goes on the watchlist (a new item,
 * or an item moved there from Currently Watching: addToWatchlist), and kept
 * as it was when a log rewrites the item (upsertShowEntry: prev.addedAt).
 * Watched or not (never-watched shows start at S1E1). A bumped show
 * ("Bump next", `nextUpBumpedAt`) is in it however long ago it was added:
 * the bump is exempt from the window. Pure.
 */
export function toRecentWatchlistAdds(
  items: { value: Record<string, unknown>; cid?: string }[],
  sinceMs: number,
): WatchlistAdd[] {
  const out: WatchlistAdd[] = [];
  for (const { value, cid } of items) {
    if (value.listType !== WATCHLIST_LIST_TYPE || !isTvShowItem(value)) continue;
    const addedMs = typeof value.addedAt === "string" ? Date.parse(value.addedAt) : NaN;
    const bumped = nextUpBumpedMs(value) !== undefined;
    if (!bumped && (!Number.isFinite(addedMs) || addedMs < sinceMs)) continue;
    const identifiers = value.identifiers as Record<string, unknown> | undefined;
    const tmdbId = Number(identifiers?.tmdbId ?? identifiers?.tmdbTvSeriesId);
    if (!Number.isInteger(tmdbId) || tmdbId <= 0) continue;
    const releaseDate = typeof value.releaseDate === "string" ? value.releaseDate : "";
    out.push({
      tmdbId,
      title: typeof value.title === "string" ? value.title : `TV #${tmdbId}`,
      posterUrl: typeof value.posterUrl === "string" ? value.posterUrl : null,
      year: /^\d{4}/.test(releaseDate) ? releaseDate.slice(0, 4) : null,
      addedAt: typeof value.addedAt === "string" ? value.addedAt : "",
      // A bumped show with no usable addedAt: never counted as a recent add.
      addedMs: Number.isFinite(addedMs) ? addedMs : 0,
      watchedEpisodes: watchedEpisodesOf(value).map((e) => ({ seasonNumber: e.seasonNumber, episodeNumber: e.episodeNumber })),
      ...nextUpFlags(value),
      ...sourceFlag(cid),
    });
  }
  return out;
}

/** listCurrentlyWatching's result from listItem values in listRecords order (pure). */
export function toCurrentlyWatching(
  items: { value: Record<string, unknown>; cid?: string }[],
): CurrentlyWatchingItem[] {
  const out: CurrentlyWatchingItem[] = [];
  for (const { value, cid } of items) {
    if (!isInProgressItem(value)) continue;

    const identifiers = value.identifiers as
      | Record<string, unknown>
      | undefined;
    const idStr = identifiers?.tmdbId ?? identifiers?.tmdbTvSeriesId;
    const tmdbId = Number(idStr);
    if (!Number.isInteger(tmdbId) || tmdbId <= 0) continue;

    const watchedEpisodes = watchedEpisodesOf(value)
      .map((e) => ({
        seasonNumber: e.seasonNumber,
        episodeNumber: e.episodeNumber,
      }));

    const releaseDate =
      typeof value.releaseDate === "string" ? value.releaseDate : "";
    out.push({
      tmdbId,
      title: typeof value.title === "string" ? value.title : `TV #${tmdbId}`,
      posterUrl: typeof value.posterUrl === "string" ? value.posterUrl : null,
      year: /^\d{4}/.test(releaseDate) ? releaseDate.slice(0, 4) : null,
      addedAt: typeof value.addedAt === "string" ? value.addedAt : "",
      watchedEpisodes,
      ...nextUpFlags(value),
      ...sourceFlag(cid),
    });
  }
  return out;
}

// Where a show currently sits across the account's lists. Drives the show
// page's watchlist button: "none" and "watching" -> add (a show in progress
// moves onto the watchlist with its watched episodes), "watchlist" -> remove,
// and a fully watched show isn't a watchlist candidate.
export type ShowListState = "none" | "watchlist" | "watching" | "watched";

/**
 * The show's state from its shelf item: the shelf, except that a
 * Currently Watching item without a single watched episode is "none". Such
 * an item is what is left when the last episode comes off the shelf
 * ("Delete log" of the last log, or the log sheet's "Mark unwatched":
 * unwatchEpisode keeps the item and its shelf), and nothing about it is
 * being watched. The record is left as it is; logging an episode or
 * adding the show to the watchlist rewrites it in place (same key).
 */
export function showStateOf(listType: unknown, watchedCount: number): ShowListState {
  const state = stateFromListType(listType);
  return state === "watching" && watchedCount === 0 ? "none" : state;
}

function stateFromListType(listType: unknown): ShowListState {
  return listType === WATCHLIST_LIST_TYPE
    ? "watchlist"
    : listType === WATCHED_LIST_TYPE
      ? "watched"
      : "watching";
}

// A shared-watchlist entry rkey is deterministic per show, so add is idempotent
// (putRecord overwrites) and remove targets it without a scan.
function watchlistItemRkey(tmdbId: number): string {
  return `tmdb-${tmdbId}`;
}

/**
 * Moves a show's listItem to another of the account's TV lists in place
 * (same record, same rkey): only listUri / listType change, and `addedAt`
 * when given. Everything else the record holds (watchedEpisodes, the poster
 * blob, display fields, fields another client wrote) is kept as read from
 * the PDS, except `nextUpHiddenAt` when `showInNextUp` (a show put back on
 * the watchlist is wanted again), and `nextUpBumpedAt` whenever the show
 * goes anywhere but the watchlist (a bump is a watchlist show's).
 */
async function moveListItem(
  agent: Agent,
  did: string,
  existing: RepoRecord,
  listType: ListType,
  addedAt?: string,
  showInNextUp = false,
): Promise<StrongRef> {
  const listUri = ensureList(did, listType);
  const record: Record<string, unknown> = { ...existing.value, listUri, listType };
  if (addedAt) record.addedAt = addedAt;
  if (showInNextUp) delete record.nextUpHiddenAt;
  if (listType !== WATCHLIST_LIST_TYPE) delete record.nextUpBumpedAt;
  try {
    const put = await writePut(agent, PUBLIC_REPO, {
      repo: did,
      collection: LIST_ITEM_COLLECTION,
      rkey: existing.uri.split("/").pop() as string,
      record,
      validate: false,
    });
    return { uri: put.uri, cid: put.cid };
  } finally {
    invalidateListItems(did);
  }
}

// Adds a show to the TV watchlist; answers where it is now.
//  - not tracked: a new watchlist item;
//  - already on the watchlist: nothing written;
//  - in Currently Watching (episodes logged, say by an import, for a season
//    already seen): the same item moves onto the watchlist with its
//    watchedEpisodes, at the top (addedAt now) — the way back for a show the
//    import used to pull off the watchlist;
//  - fully watched (or on a list tvlog doesn't know): left where it is,
//    unless `fromWatched` (Discover's card for a show's next season, coming
//    or just out: a show with a season still to watch isn't finished): a
//    Watched Shows item then moves onto the watchlist like a Currently
//    Watching one, its episodes kept.
//
// When `wl` routes to the shared-watchlist space, the entry is written into the
// caller's OWN space-repo (a self-op) as a lightweight watchlistItem — any
// member can add, and every member sees it via the cross-member read below.
export async function addToWatchlist(
  agent: Agent,
  did: string,
  input: { tmdbId: number; title: string; fromWatched?: boolean },
  wl: WatchlistRoute = { mode: "public" },
): Promise<{ ref: StrongRef; state: ShowListState }> {
  if (wl.mode === "space") {
    const dest: WriteDestination = { kind: "space", spaceUri: wl.spaceUri };
    const detail = await getWorkDetail(TV, input.tmdbId);
    const value: Record<string, unknown> = {
      $type: WATCHLIST_ITEM_COLLECTION,
      tmdbId: String(input.tmdbId),
      mediaType: TV,
      title: input.title || detail.title,
      addedAt: new Date().toISOString(),
    };
    const posterUrl = detail.posterUrl("w500");
    if (posterUrl) value.posterUrl = posterUrl;
    if (detail.releaseDate) value.year = detail.releaseDate.slice(0, 4);
    const put = await writePut(agent, dest, {
      repo: did,
      collection: WATCHLIST_ITEM_COLLECTION,
      rkey: watchlistItemRkey(input.tmdbId),
      record: value,
      validate: false,
    });
    return { ref: { uri: put.uri, cid: put.cid }, state: "watchlist" };
  }

  await ensureOwnLists(agent, did);
  const existing = await findWorkItem(agent, did, input.tmdbId);
  if (existing) {
    if (
      existing.value.listType === WATCHING_LIST_TYPE ||
      (input.fromWatched === true && existing.value.listType === WATCHED_LIST_TYPE)
    ) {
      const ref = await moveListItem(agent, did, existing, WATCHLIST_LIST_TYPE, new Date().toISOString(), true);
      return { ref, state: "watchlist" };
    }
    return {
      ref: { uri: existing.uri, cid: existing.cid },
      state: stateFromListType(existing.value.listType),
    };
  }

  const listUri = ensureList(did, WATCHLIST_LIST_TYPE);
  const detail = await getWorkDetail(TV, input.tmdbId);
  const display = buildDisplayFields(detail, input.title);

  const value: ListItemValue = {
    $type: LIST_ITEM_COLLECTION,
    ...display,
    creativeWorkType: TV_SHOW_WORK_TYPE,
    listUri,
    listType: WATCHLIST_LIST_TYPE,
    addedAt: new Date().toISOString(),
  };
  try {
    const created = await writeCreate(agent, PUBLIC_REPO, {
      repo: did,
      collection: LIST_ITEM_COLLECTION,
      rkey: shelfItemRkey(input.tmdbId),
      record: value,
      validate: false,
    });
    return { ref: { uri: created.uri, cid: created.cid }, state: "watchlist" };
  } finally {
    invalidateListItems(did);
  }
}

// Takes a show off the watchlist. Its listItem is deleted, unless it holds
// watched episodes (a show the import marked partly seen): then it moves to
// Currently Watching instead, so no episode is lost. Answers whether the
// show was on the watchlist, and where it is now (items in other lists are
// left untouched).
//
// In the shared-watchlist space, a member removes only THEIR OWN entry for the
// show (each member writes into their own space-repo); another member's entry
// keeps the show on the shared list, matching multi-writer semantics.
export async function removeFromWatchlist(
  agent: Agent,
  did: string,
  tmdbId: number,
  wl: WatchlistRoute = { mode: "public" },
): Promise<{ removed: boolean; state: ShowListState }> {
  if (wl.mode === "space") {
    const dest: WriteDestination = { kind: "space", spaceUri: wl.spaceUri };
    try {
      await writeDelete(agent, dest, {
        repo: did,
        collection: WATCHLIST_ITEM_COLLECTION,
        rkey: watchlistItemRkey(tmdbId),
      });
      return { removed: true, state: "none" };
    } catch {
      // No own entry for this show — nothing removed.
      return { removed: false, state: "none" };
    }
  }

  await ensureOwnLists(agent, did);
  const existing = await findWorkItem(agent, did, tmdbId, WATCHLIST_LIST_TYPE);
  if (!existing) return { removed: false, state: "none" };
  if (toShowListItem(existing).watchedEpisodes.length > 0) {
    await moveListItem(agent, did, existing, WATCHING_LIST_TYPE);
    return { removed: true, state: "watching" };
  }
  if (existing.cid === "") {
    // On the watchlist in Popfeed only (src/lib/sources): there is nothing
    // of tvlog's to delete, and Popfeed's item would show again. tvlog's
    // own item with no episodes on Currently Watching is what the app
    // already reads as "on no shelf" (showStateOf; what unwatching a last
    // episode leaves), and per show tvlog's item decides.
    await moveListItem(agent, did, existing, WATCHING_LIST_TYPE);
    return { removed: true, state: "none" };
  }
  const rkey = existing.uri.split("/").pop() as string;
  try {
    await writeDelete(agent, PUBLIC_REPO, {
      repo: did,
      collection: LIST_ITEM_COLLECTION,
      rkey,
    });
  } finally {
    invalidateListItems(did);
  }
  return { removed: true, state: "none" };
}

/**
 * Next up's "Remove" (`hidden`) and its undo: sets or drops `nextUpHiddenAt`
 * on the show's shelf item, in place (same key), every other field as read
 * from the PDS. Never touches watchedEpisodes, the shelf or the diary.
 * Answers whether the item exists (false: nothing written) and whether it
 * changed (false: it already said so; nothing written).
 */
export async function setNextUpHidden(
  agent: Agent,
  did: string,
  tmdbId: number,
  hidden: boolean,
  nowIso: string = new Date().toISOString(),
): Promise<{ found: boolean; changed: boolean }> {
  await ensureOwnLists(agent, did);
  const existing = await findWorkItem(agent, did, tmdbId);
  if (!existing) return { found: false, changed: false };
  if (isNextUpHidden(existing.value) === hidden && (hidden || existing.value.nextUpHiddenAt === undefined)) {
    return { found: true, changed: false };
  }
  const record: Record<string, unknown> = { ...existing.value };
  if (hidden) record.nextUpHiddenAt = nowIso;
  else delete record.nextUpHiddenAt;
  try {
    await writePut(agent, PUBLIC_REPO, {
      repo: did,
      collection: LIST_ITEM_COLLECTION,
      rkey: existing.uri.split("/").pop() as string,
      record,
      validate: false,
    });
    return { found: true, changed: true };
  } finally {
    invalidateListItems(did);
  }
}

/**
 * "Bump next" (`bumped`) and its undo: sets or drops `nextUpBumpedAt` on a
 * watchlist show's shelf item, in place (same key), every other field as
 * read from the PDS. Bumping also drops `nextUpHiddenAt` (asking for the
 * show first means it is wanted). Only a show on the (public) watchlist
 * can be bumped: anything else answers found false and writes nothing; an
 * unbump of a show with no bump writes nothing either (changed false).
 */
export async function setNextUpBumped(
  agent: Agent,
  did: string,
  tmdbId: number,
  bumped: boolean,
  nowIso: string = new Date().toISOString(),
): Promise<{ found: boolean; changed: boolean }> {
  await ensureOwnLists(agent, did);
  const existing = await findWorkItem(agent, did, tmdbId, WATCHLIST_LIST_TYPE);
  if (!existing) return { found: false, changed: false };
  const v = existing.value;
  if (bumped ? v.nextUpBumpedAt !== undefined && nextUpBumpedMs(v) !== undefined && v.nextUpHiddenAt === undefined : v.nextUpBumpedAt === undefined) {
    return { found: true, changed: false };
  }
  const record: Record<string, unknown> = { ...v };
  if (bumped) {
    record.nextUpBumpedAt = nowIso;
    delete record.nextUpHiddenAt;
  } else delete record.nextUpBumpedAt;
  try {
    await writePut(agent, PUBLIC_REPO, {
      repo: did,
      collection: LIST_ITEM_COLLECTION,
      rkey: existing.uri.split("/").pop() as string,
      record,
      validate: false,
    });
    return { found: true, changed: true };
  } finally {
    invalidateListItems(did);
  }
}

export interface WatchlistShow {
  tmdbId: number;
  title: string;
  posterUrl: string | null;
  year: string | null;
  addedAt: string;
  // Episodes already marked watched (a watchlisted show the import found
  // partly seen); 0 for most, and always for the shared watchlist.
  watchedEpisodes: number;
  // "Bump next" is on (nextUpBumpedAt): first in Next up once it has an
  // aired episode to offer. Never on the shared watchlist.
  bumped?: boolean;
}

export async function listWatchlist(
  agent: Agent,
  did: string,
  wl: WatchlistRoute = { mode: "public" },
): Promise<WatchlistShow[]> {
  if (wl.mode === "space") return listSharedWatchlist(agent, did, wl.spaceUri);

  return toWatchlistShows(await readListItemsCached(agent, did));
}

/** listWatchlist's (public) result from listItem values in listRecords order (pure). */
export function toWatchlistShows(
  items: { value: Record<string, unknown> }[],
): WatchlistShow[] {
  const out: WatchlistShow[] = [];
  for (const { value } of items) {
    if (value.listType !== WATCHLIST_LIST_TYPE || !isTvShowItem(value)) continue;

    const identifiers = value.identifiers as
      | Record<string, unknown>
      | undefined;
    const idStr = identifiers?.tmdbId ?? identifiers?.tmdbTvSeriesId;
    const tmdbId = Number(idStr);
    if (!Number.isInteger(tmdbId) || tmdbId <= 0) continue;

    const releaseDate =
      typeof value.releaseDate === "string" ? value.releaseDate : "";
    out.push({
      tmdbId,
      title: typeof value.title === "string" ? value.title : `TV #${tmdbId}`,
      posterUrl: typeof value.posterUrl === "string" ? value.posterUrl : null,
      year: /^\d{4}/.test(releaseDate) ? releaseDate.slice(0, 4) : null,
      addedAt: typeof value.addedAt === "string" ? value.addedAt : "",
      watchedEpisodes: watchedEpisodesOf(value).length,
      ...(nextUpBumpedMs(value) !== undefined ? { bumped: true } : {}),
    });
  }
  out.sort((a, b) => (a.addedAt < b.addedAt ? 1 : -1));
  return out;
}

// The multi-writer read: sweep every member's watchlistItem records in the
// space and merge. The caller's own repo is a plain-Bearer self-op through the
// seam; every other writer needs a space credential. Deduped by tmdbId, keeping
// the earliest add.
async function listSharedWatchlist(
  agent: Agent,
  did: string,
  spaceUri: string,
): Promise<WatchlistShow[]> {
  const dest: WriteDestination = { kind: "space", spaceUri };
  const writers = [did, ...(await spaceMemberDids(agent, spaceUri))].filter(
    (w, i, arr) => arr.indexOf(w) === i,
  );

  let creds: SpaceCredentialManager | null = null;
  const byTmdb = new Map<number, WatchlistShow>();

  for (const writer of writers) {
    let records: { value: Record<string, unknown> }[];
    if (writer === did) {
      const res = await seamListRecords(agent, dest, {
        repo: writer,
        collection: WATCHLIST_ITEM_COLLECTION,
        limit: 100,
      });
      records = res.records;
    } else {
      creds ??= await SpaceCredentialManager.create(agent, did);
      const res = await creds.listRecords(spaceUri, writer, {
        collection: WATCHLIST_ITEM_COLLECTION,
        limit: 100,
      });
      records = res.records;
    }

    for (const { value } of records) {
      // The shared watchlist is TV shows: an entry of any other mediaType
      // (a movie, or a value from a newer writer) would open the wrong work.
      if (!isTvMediaType(value.mediaType)) continue;
      const tmdbId = Number(value.tmdbId);
      if (!Number.isInteger(tmdbId) || tmdbId <= 0) continue;
      const addedAt = typeof value.addedAt === "string" ? value.addedAt : "";
      const show: WatchlistShow = {
        tmdbId,
        title: typeof value.title === "string" ? value.title : `TV #${tmdbId}`,
        posterUrl:
          typeof value.posterUrl === "string" ? value.posterUrl : null,
        year: typeof value.year === "string" ? value.year : null,
        addedAt,
        watchedEpisodes: 0,
      };
      const prev = byTmdb.get(tmdbId);
      if (!prev || (addedAt && addedAt < prev.addedAt)) byTmdb.set(tmdbId, show);
    }
  }

  return [...byTmdb.values()].sort((a, b) => (a.addedAt < b.addedAt ? 1 : -1));
}

// A TV diary record (toWatchRecord skips every other mediaType).
export interface WatchRecord {
  uri: string;
  tmdbId: string;
  // "" when the record has none: watched, date unknown. Sorts last
  // (newest-first string order), counts as watched, times nothing.
  watchedAt: string;
  // Coarse date (src/lib/watchDate.ts): absent = exact, or undated.
  watchedAtPrecision?: WatchPrecision;
  rewatch: boolean;
  season?: number;
  episode?: number;
  tags: string[];
  note?: string;
}

/**
 * One diary record as the app reads it, or null when it isn't a TV record
 * (src/lib/mediaType.ts): a movie log an earlier import wrote, or a mediaType
 * from another writer, is skipped rather than shown or guessed at. `subject`
 * is optional and never read: the show is identified by tmdbId (+
 * season/episode).
 */
export function toWatchRecord(r: {
  uri: string;
  value: Record<string, unknown>;
}): WatchRecord | null {
  const v = r.value;
  if (!isTvMediaType(v.mediaType)) return null;
  return {
    uri: r.uri,
    tmdbId: String(v.tmdbId ?? ""),
    watchedAt: typeof v.watchedAt === "string" ? v.watchedAt : "",
    ...withPrecision(v),
    rewatch: v.rewatch === true,
    season: typeof v.season === "number" ? v.season : undefined,
    episode: typeof v.episode === "number" ? v.episode : undefined,
    tags: Array.isArray(v.tags)
      ? (v.tags.filter((t) => typeof t === "string") as string[])
      : [],
    note: typeof v.note === "string" ? v.note : undefined,
  };
}

export async function listWatches(
  agent: Agent,
  did: string,
  limit = 50,
  dest: WriteDestination = PUBLIC_REPO,
): Promise<WatchRecord[]> {
  // listRecords orders by rkey; newest first (no reverse). Imported records'
  // rkeys track import time, not watch time, so over-fetch and sort by
  // watchedAt to surface recent logs. A watchedAt-ordered index is the
  // future appview's job.
  const res = await seamListRecords(agent, dest, {
    repo: did,
    collection: WATCH_COLLECTION,
    // listRecords caps limit at 100; over-fetch up to that ceiling (callers
    // asking for more get at most 100 candidates before the sort/slice).
    limit: listWatchesWindow(limit),
  });
  return newestWatches(res.records, limit);
}

/**
 * listWatches' answer from one listRecords page's records (newest rkey first):
 * sorted by watchedAt, newest first, cut to `limit`. Pure.
 */
export function newestWatches(
  records: { uri: string; value: Record<string, unknown> }[],
  limit: number,
): WatchRecord[] {
  return records
    .flatMap((r) => toWatchRecord(r) ?? [])
    .sort((a, b) => (a.watchedAt < b.watchedAt ? 1 : -1))
    .slice(0, limit);
}

/** How many records listWatches asks the PDS for (one listRecords page). */
export function listWatchesWindow(limit: number): number {
  return Math.min(Math.max(limit * 2, 100), 100);
}

/**
 * ONE listRecords page of the diary (newest rkey first), for paging through
 * the whole history without ever reading all of it: pass the returned cursor
 * back for the next page; no cursor means the end. Records come in rkey
 * (creation-time) order, NOT watchedAt order — a backdated log or an import
 * sorts by when it was written — so callers order by watchedAt themselves.
 */
export async function listWatchPage(
  agent: Agent,
  did: string,
  dest: WriteDestination,
  opts: { limit: number; cursor?: string },
): Promise<{ watches: WatchRecord[]; cursor?: string }> {
  const res = await seamListRecords(agent, dest, {
    repo: did,
    collection: WATCH_COLLECTION,
    limit: Math.min(Math.max(opts.limit, 1), 100),
    cursor: opts.cursor,
  });
  return {
    watches: res.records.flatMap((r) => toWatchRecord(r) ?? []),
    // An empty page ends the walk even if the PDS hands back a cursor.
    cursor: res.records.length > 0 ? res.cursor : undefined,
  };
}
