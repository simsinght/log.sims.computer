/**
 * Custom lists: the user's own named lists of shows, beside the three
 * built-in shelves (Currently Watching, Watched Shows, TV Watchlist).
 *
 * No new lexicon. A custom list is another `social.popfeed.feed.list` record
 * and each show on it another `social.popfeed.feed.listItem`, shaped the way
 * Popfeed itself writes a user-made list (seen in live repos, 2026-12):
 *
 *  - the list: `listType: "default"`, `name`, `description`, `tags: []`,
 *    `ordered: false`, `authorDid`, `createdAt`;
 *  - an item: the usual Popfeed display set (identifiers, creativeWorkType
 *    "tv_show", title, posterUrl, ...) and `listUri` pointing at the list, and
 *    NO `listType` (Popfeed's own custom-list items carry none).
 *
 * How the two kinds are told apart (the rule every reader applies):
 *  - a list is a SHELF when its listType is one of SHELF_LIST_TYPES, CUSTOM
 *    when its listType is "default" or absent; anything else (Popfeed's book,
 *    game, movie shelves, "favorites", ...) is neither and tvlog leaves it
 *    alone;
 *  - a listItem is a SHELF item only when its listType is a shelf type
 *    (isShelfItem). The shelf machinery (records.ts matchesWork: logging,
 *    watchlist add/remove, the show's watched episodes) never sees a custom
 *    list's item, so adding a show to a list never moves it on the shelves,
 *    and logging an episode never pulls it out of a list. A custom item
 *    belongs to the list its listUri names.
 *
 * A show can be on several custom lists: one item per (list, show). The
 * shelf rule "one listItem per work" is about shelf items only.
 *
 * Pure, no imports beyond ./mediaType.ts and erasable syntax only: the
 * importer's CLI loads it with Node's type stripping, and checks run it
 * standalone.
 */
import { TV_SHOW_WORK_TYPE, isTvShowItem } from "./mediaType.ts";

export const LIST_COLLECTION = "social.popfeed.feed.list";
export const LIST_ITEM_COLLECTION = "social.popfeed.feed.listItem";

/** Popfeed's listType for a user-made list. */
export const CUSTOM_LIST_TYPE = "default";

/** The built-in TV shelves (records.ts ListType). */
export const SHELF_LIST_TYPES: readonly string[] = [
  "currently_watching_tv_shows",
  "watched_tv_shows",
  "tv_show_watchlist",
];

// Limits. The name cap is the lexicon's own (social.popfeed.feed.list
// name maxLength 100), so whatever another Popfeed client wrote fits too;
// the UI truncates long names on one line.
export const LIST_NAME_MAX = 100;
// Custom lists per account (the built-in shelves don't count).
export const MAX_CUSTOM_LISTS = 50;
// Shows per custom list. Generous; it bounds an import or a runaway client.
export const MAX_LIST_ITEMS = 500;

export function isShelfListType(listType: unknown): boolean {
  return typeof listType === "string" && SHELF_LIST_TYPES.includes(listType);
}

/** A listItem on one of the built-in TV shelves (and a TV show). */
export function isShelfItem(value: Record<string, unknown>): boolean {
  return isTvShowItem(value) && isShelfListType(value.listType);
}

/** A list record is one of the user's own lists (not a shelf, not another media's). */
export function isCustomListRecord(value: Record<string, unknown>): boolean {
  const t = value.listType;
  return t === undefined || t === null || t === "" || t === CUSTOM_LIST_TYPE;
}

/** Whitespace collapsed and trimmed; what is stored as the name. */
export function normalizeListName(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

/** The key names are compared on (case-insensitive): no two lists share one. */
export function listNameKey(name: string): string {
  return normalizeListName(name).toLocaleLowerCase("en-US");
}

export type NameCheck = { ok: true; name: string } | { ok: false; error: string };

/**
 * A list name as typed: normalized, then refused when empty, too long, or
 * already the name of another of the account's lists (`taken`: the other
 * lists' names; a rename passes its own list's name out of it).
 */
export function validateListName(raw: unknown, taken: string[] = []): NameCheck {
  if (typeof raw !== "string") return { ok: false, error: "Give the list a name." };
  const name = normalizeListName(raw);
  if (!name) return { ok: false, error: "Give the list a name." };
  if (name.length > LIST_NAME_MAX) {
    return { ok: false, error: `Keep the name under ${LIST_NAME_MAX + 1} characters.` };
  }
  const key = listNameKey(name);
  if (taken.some((t) => listNameKey(t) === key)) {
    return { ok: false, error: "You already have a list with that name." };
  }
  return { ok: true, name };
}

/** A name that may be too long (an import): cut to the cap at a code point. */
export function clampListName(raw: string): string {
  const name = normalizeListName(raw);
  return [...name].slice(0, LIST_NAME_MAX).join("").trim();
}

/** A new custom list record, shaped like Popfeed's own. */
export function customListRecord(
  name: string,
  authorDid: string,
  createdAt: string,
): Record<string, unknown> {
  return {
    $type: LIST_COLLECTION,
    name,
    listType: CUSTOM_LIST_TYPE,
    authorDid,
    description: "",
    tags: [],
    ordered: false,
    createdAt,
  };
}

/** What a custom list item shows of the show (from TMDB). */
export interface ListItemDisplay {
  tmdbId: number;
  title: string;
  imdbId?: string | null;
  posterUrl?: string | null;
  backdropUrl?: string | null;
  releaseDate?: string | null;
  genres?: string[];
  mainCredit?: string | null;
  mainCreditRole?: string | null;
}

/**
 * A show's item on a custom list: Popfeed's display set, listUri, no
 * listType, no watchedEpisodes (episodes live on the shelf item). posterUrl
 * is TMDB's image URL (no uploaded blob), as Popfeed's own list items do.
 */
export function customListItemRecord(
  listUri: string,
  show: ListItemDisplay,
  addedAt: string,
): Record<string, unknown> {
  const identifiers: Record<string, string> = { tmdbId: String(show.tmdbId) };
  if (show.imdbId) identifiers.imdbId = show.imdbId;
  const value: Record<string, unknown> = {
    $type: LIST_ITEM_COLLECTION,
    identifiers,
    creativeWorkType: TV_SHOW_WORK_TYPE,
    listUri,
    title: show.title,
    addedAt,
  };
  if (show.posterUrl) value.posterUrl = show.posterUrl;
  if (show.backdropUrl) value.backdropUrl = show.backdropUrl;
  if (show.releaseDate) value.releaseDate = show.releaseDate;
  if (show.genres && show.genres.length > 0) value.genres = show.genres;
  if (show.mainCredit) value.mainCredit = show.mainCredit;
  if (show.mainCreditRole) value.mainCreditRole = show.mainCreditRole;
  return value;
}

/** The TV show id of a listItem value, or null (a movie, a bad id). */
export function itemTmdbId(value: Record<string, unknown>): number | null {
  if (!isTvShowItem(value)) return null;
  const ids = value.identifiers as Record<string, unknown> | undefined;
  const n = Number(ids?.tmdbId ?? ids?.tmdbTvSeriesId);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** at://did/collection/rkey's last segment. */
export function rkeyOf(uri: string): string {
  return uri.split("/").pop() ?? "";
}

export function listUriFor(did: string, rkey: string): string {
  return `at://${did}/${LIST_COLLECTION}/${rkey}`;
}

/** A record as readers meet it (PDS listRecords or the appview's copy). */
export interface ListRecordIn {
  uri: string;
  value: Record<string, unknown>;
}

export interface ListShow {
  tmdbId: number;
  title: string;
  posterUrl: string | null;
  year: string | null;
  addedAt: string;
}

export interface CustomList {
  rkey: string;
  uri: string;
  name: string;
  createdAt: string;
  count: number;
  // The newest few shows' posters (newest first), for the list's tile.
  posters: (string | null)[];
}

export interface CustomListDetail extends CustomList {
  shows: ListShow[];
}

function toShow(value: Record<string, unknown>, tmdbId: number): ListShow {
  const releaseDate = typeof value.releaseDate === "string" ? value.releaseDate : "";
  return {
    tmdbId,
    title: typeof value.title === "string" && value.title ? value.title : `TV #${tmdbId}`,
    posterUrl: typeof value.posterUrl === "string" ? value.posterUrl : null,
    year: /^\d{4}/.test(releaseDate) ? releaseDate.slice(0, 4) : null,
    addedAt: typeof value.addedAt === "string" ? value.addedAt : "",
  };
}

/** A custom list's shows: TV only, one per show (earliest add kept), newest first. */
export function listShowsOf(items: ListRecordIn[], listUri: string): ListShow[] {
  const byId = new Map<number, ListShow>();
  for (const it of items) {
    if (it.value.listUri !== listUri || isShelfListType(it.value.listType)) continue;
    const id = itemTmdbId(it.value);
    if (id === null) continue;
    const show = toShow(it.value, id);
    const prev = byId.get(id);
    if (!prev || (show.addedAt && show.addedAt < prev.addedAt)) byId.set(id, show);
  }
  return [...byId.values()].sort((a, b) =>
    a.addedAt === b.addedAt ? a.tmdbId - b.tmdbId : a.addedAt < b.addedAt ? 1 : -1,
  );
}

const TILE_POSTERS = 3;

function summarize(list: ListRecordIn, shows: ListShow[]): CustomList {
  const v = list.value;
  return {
    rkey: rkeyOf(list.uri),
    uri: list.uri,
    name: typeof v.name === "string" && v.name.trim() ? v.name : "Untitled list",
    createdAt: typeof v.createdAt === "string" ? v.createdAt : "",
    count: shows.length,
    posters: shows.slice(0, TILE_POSTERS).map((s) => s.posterUrl),
  };
}

function byName(a: CustomList, b: CustomList): number {
  return a.name.localeCompare(b.name, "en-US", { sensitivity: "base" }) || (a.rkey < b.rkey ? -1 : 1);
}

/** The account's custom lists from its list and listItem records, by name (pure). */
export function toCustomLists(lists: ListRecordIn[], items: ListRecordIn[]): CustomList[] {
  const custom = lists.filter((l) => isCustomListRecord(l.value));
  const byList = new Map<string, ListRecordIn[]>();
  for (const it of items) {
    const uri = it.value.listUri;
    if (typeof uri !== "string") continue;
    let arr = byList.get(uri);
    if (!arr) byList.set(uri, (arr = []));
    arr.push(it);
  }
  return custom
    .map((l) => summarize(l, listShowsOf(byList.get(l.uri) ?? [], l.uri)))
    .sort(byName);
}

/** One custom list with its shows, or null when it isn't one (pure). */
export function toCustomListDetail(
  list: ListRecordIn | null,
  items: ListRecordIn[],
): CustomListDetail | null {
  if (!list || !isCustomListRecord(list.value)) return null;
  const shows = listShowsOf(items, list.uri);
  return { ...summarize(list, shows), shows };
}

/** For the add-to-list sheet: each custom list and whether the show is on it. */
export interface ListMembership {
  rkey: string;
  name: string;
  count: number;
  has: boolean;
}

export function toMemberships(
  lists: ListRecordIn[],
  items: ListRecordIn[],
  tmdbId: number,
): ListMembership[] {
  return toCustomLists(lists, items).map((l) => ({
    rkey: l.rkey,
    name: l.name,
    count: l.count,
    has: items.some((it) => it.value.listUri === l.uri && itemTmdbId(it.value) === tmdbId && !isShelfListType(it.value.listType)),
  }));
}
