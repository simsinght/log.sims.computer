/**
 * The shelves and the user's own lists: the record model, shared by every
 * reader and writer, and the pure transforms.
 *
 * Records (tvlog's own lexicons, lexicons/at.stim.tv.list.json and
 * .listItem.json; until December 2026 these were Popfeed's
 * social.popfeed.feed.list / .listItem, see "The move from Popfeed" below):
 *
 *  - at.stim.tv.list: a shelf (listType currently_watching_tv_shows,
 *    watched_tv_shows or tv_show_watchlist; record key = its listType, so
 *    there is one of each and it is found without a search) or a list the
 *    user made (listType "default", key a TID);
 *  - at.stim.tv.listItem: one show on one list. A shelf item has key
 *    "<tmdbId>" (one per show across the three shelves; moving it between
 *    shelves rewrites the same record), carries the shelf's listType and the
 *    show's watchedEpisodes. A custom-list item has key "<listRkey>-<tmdbId>"
 *    and no listType.
 *
 * Field names and shapes are Popfeed's wherever they mean the same thing
 * (identifiers.tmdbId, creativeWorkType "tv_show", listUri, listType, the
 * display fields, watchedEpisodes), so the copy below, the read fallback and
 * any future mirror are mechanical (docs/lexicons.md has the mapping).
 *
 * How the two kinds are told apart (the rule every reader applies):
 *  - a list is a SHELF when its listType is one of SHELF_LIST_TYPES, CUSTOM
 *    when its listType is "default" or absent; anything else is neither and
 *    tvlog leaves it alone;
 *  - a listItem is a SHELF item only when its listType is a shelf type
 *    (isShelfItem). The shelf machinery (records.ts: logging, watchlist
 *    add/remove, the show's watched episodes) never sees a custom list's
 *    item, so adding a show to a list never moves it on the shelves, and
 *    logging an episode never pulls it out of a list. A custom item belongs
 *    to the list its listUri names.
 *
 * Popfeed (planListCopy): an account's Popfeed TV shelves are READ where
 * they live and shown as these records would be (src/lib/sources); nothing
 * is copied, and no social.popfeed.* record is ever written. (Until
 * December 2026 they were copied once into these collections; accounts that
 * signed in then keep those records, which are theirs now.)
 *
 * Order: a custom list's items may carry `position` (the owner's order,
 * src/lib/ordering.ts): positioned items first, ascending, then the rest
 * newest add first (listShowsOf). Shelves have no manual order.
 *
 * Pure, no imports beyond ./mediaType.ts and the ordering helpers, erasable syntax only: the
 * importer's CLI loads it with Node's type stripping, and checks run it
 * standalone.
 */
import { TV_SHOW_WORK_TYPE, isTvShowItem } from "./mediaType.ts";
import { orderKeyOf } from "./fractionalIndex.ts";
import { byPosition } from "./ordering.ts";

export const LIST_COLLECTION = "at.stim.tv.list";
export const LIST_ITEM_COLLECTION = "at.stim.tv.listItem";

// Where the lists lived before December 2026. Read only (the one-time copy
// and the fallback until it has run); tvlog never writes them.
export const POPFEED_LIST_COLLECTION = "social.popfeed.feed.list";
export const POPFEED_LIST_ITEM_COLLECTION = "social.popfeed.feed.listItem";

/** The listType of a user-made list (Popfeed's value, kept). */
export const CUSTOM_LIST_TYPE = "default";

/**
 * A built-in TV shelf's listType. "Watched" state is which shelf a show's
 * item sits on (there is no status field).
 */
export const WATCHING_LIST_TYPE = "currently_watching_tv_shows";
export const WATCHED_LIST_TYPE = "watched_tv_shows";
export const WATCHLIST_LIST_TYPE = "tv_show_watchlist";
export type ListType =
  | typeof WATCHING_LIST_TYPE
  | typeof WATCHED_LIST_TYPE
  | typeof WATCHLIST_LIST_TYPE;

/** The built-in TV shelves (ListType). */
export const SHELF_LIST_TYPES: readonly string[] = [
  WATCHING_LIST_TYPE,
  WATCHED_LIST_TYPE,
  WATCHLIST_LIST_TYPE,
];

/** Each shelf's name. */
export const SHELF_NAMES: Record<string, string> = {
  [WATCHING_LIST_TYPE]: "Currently Watching",
  [WATCHED_LIST_TYPE]: "Watched Shows",
  [WATCHLIST_LIST_TYPE]: "TV Watchlist",
};

// Limits. The name cap is the lexicon's own (at.stim.tv.list name
// maxLength 100, as Popfeed's); the UI truncates long names on one line.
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

/** A new custom list record (key: a TID). */
export function customListRecord(
  name: string,
  createdAt: string,
  importedFrom?: ListImportSource,
): Record<string, unknown> {
  return { $type: LIST_COLLECTION, name, listType: CUSTOM_LIST_TYPE, createdAt, ...(importedFrom ? { importedFrom } : {}) };
}

/**
 * Where a custom list was imported from (at.stim.tv.list#importedFrom): the
 * service and its own id for the list (Trakt's numeric list id). A re-import
 * finds the list by it, whatever it has been renamed to since. Kept through
 * renames and moves (they keep the record's other fields).
 */
export interface ListImportSource {
  service: string;
  id: string;
}

export const TRAKT_SERVICE = "trakt";

/** A list record's import source, or null (none, or not a usable one). */
export function listImportSource(value: Record<string, unknown>): ListImportSource | null {
  const v = value.importedFrom;
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const { service, id } = v as Record<string, unknown>;
  if (typeof service !== "string" || !service || typeof id !== "string" || !id || id.length > 100) return null;
  return { service, id };
}

/** A shelf's list record (key: the listType itself, shelfListRkey). */
export function shelfListRecord(listType: string, createdAt: string): Record<string, unknown> {
  return { $type: LIST_COLLECTION, name: SHELF_NAMES[listType] ?? listType, listType, createdAt };
}

/** A shelf list's record key: its listType. */
export function shelfListRkey(listType: string): string {
  return listType;
}

/** A show's shelf item's record key (one per show, whichever shelf). */
export function shelfItemRkey(tmdbId: number | string): string {
  return String(tmdbId);
}

/** A show's item on a custom list: "<listRkey>-<tmdbId>". */
export function customItemRkey(listRkey: string, tmdbId: number | string): string {
  return `${listRkey}-${tmdbId}`;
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
 * A show's item on a custom list (key customItemRkey): the display set,
 * listUri, no listType, no watchedEpisodes (episodes live on the shelf
 * item). posterUrl is TMDB's image URL.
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

export function listItemUriFor(did: string, rkey: string): string {
  return `at://${did}/${LIST_ITEM_COLLECTION}/${rkey}`;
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
  // The owner's order key on the item record, null when unordered.
  position: string | null;
  // The item record's key (absent for shows built elsewhere).
  rkey?: string;
}

export interface CustomList {
  rkey: string;
  uri: string;
  name: string;
  createdAt: string;
  count: number;
  // The newest few shows' posters (newest first), for the list's tile.
  posters: (string | null)[];
  // Where it lives (src/lib/listHomes.ts): the public repo (absent: public),
  // the friends space or the diary space.
  home?: "public" | "friends" | "private";
}

export interface CustomListDetail extends CustomList {
  shows: ListShow[];
}

function toShow(value: Record<string, unknown>, tmdbId: number, rkey?: string): ListShow {
  const releaseDate = typeof value.releaseDate === "string" ? value.releaseDate : "";
  return {
    tmdbId,
    title: typeof value.title === "string" && value.title ? value.title : `TV #${tmdbId}`,
    posterUrl: typeof value.posterUrl === "string" ? value.posterUrl : null,
    year: /^\d{4}/.test(releaseDate) ? releaseDate.slice(0, 4) : null,
    addedAt: typeof value.addedAt === "string" ? value.addedAt : "",
    position: orderKeyOf(value.position),
    ...(rkey ? { rkey } : {}),
  };
}

/** Today's order: newest add first, ties by show id. */
function byAdded(a: ListShow, b: ListShow): number {
  return a.addedAt === b.addedAt ? a.tmdbId - b.tmdbId : a.addedAt < b.addedAt ? 1 : -1;
}

/** A list's display order: the owner's positions first, then newest add first. */
export const byListOrder: (a: ListShow, b: ListShow) => number = byPosition((s: ListShow) => s.position, byAdded);

/** A custom list's shows: TV only, one per show (earliest add kept), in the list's order (byListOrder). */
export function listShowsOf(items: ListRecordIn[], listUri: string): ListShow[] {
  const byId = new Map<number, ListShow>();
  for (const it of items) {
    if (it.value.listUri !== listUri || isShelfListType(it.value.listType)) continue;
    const id = itemTmdbId(it.value);
    if (id === null) continue;
    const show = toShow(it.value, id, rkeyOf(it.uri));
    const prev = byId.get(id);
    if (!prev || (show.addedAt && show.addedAt < prev.addedAt)) byId.set(id, show);
  }
  return [...byId.values()].sort(byListOrder);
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
  home?: "public" | "friends" | "private";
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

// --- Popfeed's lists as tvlog records (src/lib/sources; once the one-time copy)

// tvlog started writing custom lists (as Popfeed records) on 2026-12-07. A
// Popfeed "default" list created before then was made somewhere else
// (popfeed.social, another client) and is not copied.
export const CUSTOM_LISTS_SINCE = "2026-12-07T00:00:00.000Z";

/** A record as the copy reads it: its key and value. */
export interface KeyedRecord {
  rkey: string;
  value: Record<string, unknown>;
}

export interface ListCopyPlan {
  // What to write, in this order: every item, then every list (the lists
  // last: an account "has its own lists" once one exists, so a copy cut
  // short never looks finished).
  items: KeyedRecord[];
  lists: KeyedRecord[];
  skipped: {
    // Popfeed lists left alone: other media's shelves, "favorites", ...
    otherLists: number;
    // "default" lists made before CUSTOM_LISTS_SINCE.
    olderCustomLists: number;
    // "default" lists holding something that isn't a TV show tvlog can show.
    mixedCustomLists: number;
    // items not copied (movies, books, items of a skipped list, bad ids).
    items: number;
  };
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v !== "" ? v : undefined;
}

function wellFormedEpisodes(v: unknown): { seasonNumber: number; episodeNumber: number; tmdbId?: string }[] {
  if (!Array.isArray(v)) return [];
  const out: { seasonNumber: number; episodeNumber: number; tmdbId?: string }[] = [];
  for (const e of v) {
    if (!e || typeof e !== "object") continue;
    const ep = e as Record<string, unknown>;
    if (!Number.isInteger(ep.seasonNumber) || !Number.isInteger(ep.episodeNumber)) continue;
    const o: { seasonNumber: number; episodeNumber: number; tmdbId?: string } = {
      seasonNumber: ep.seasonNumber as number,
      episodeNumber: ep.episodeNumber as number,
    };
    if (ep.tmdbId !== undefined && ep.tmdbId !== null && ep.tmdbId !== "") o.tmdbId = String(ep.tmdbId);
    out.push(o);
  }
  return out;
}

/**
 * A Popfeed listItem's value as an at.stim.tv.listItem value: the same
 * fields (Popfeed's legacy tmdbTvSeriesId read as tmdbId), on `listUri`.
 * Uploaded poster/backdrop blobs are not carried (their posterUrl is), and
 * nor is anything else Popfeed-specific.
 */
export function ownItemFromPopfeed(
  value: Record<string, unknown>,
  tmdbId: number,
  listUri: string,
  listType: string | undefined,
  fallbackAddedAt: string,
): Record<string, unknown> {
  const ids = (value.identifiers ?? {}) as Record<string, unknown>;
  const identifiers: Record<string, string> = { tmdbId: String(tmdbId) };
  if (str(ids.imdbId)) identifiers.imdbId = ids.imdbId as string;
  const out: Record<string, unknown> = {
    $type: LIST_ITEM_COLLECTION,
    identifiers,
    creativeWorkType: TV_SHOW_WORK_TYPE,
    listUri,
  };
  if (listType) out.listType = listType;
  for (const k of ["title", "posterUrl", "backdropUrl", "releaseDate", "mainCredit", "mainCreditRole"]) {
    if (str(value[k])) out[k] = value[k];
  }
  if (Array.isArray(value.genres)) {
    const genres = value.genres.filter((g): g is string => typeof g === "string");
    if (genres.length > 0) out.genres = genres;
  }
  const eps = wellFormedEpisodes(value.watchedEpisodes);
  if (eps.length > 0) out.watchedEpisodes = eps;
  out.addedAt = str(value.addedAt) ?? fallbackAddedAt;
  return out;
}

function mergeEpisodes(a: unknown, b: unknown): unknown {
  const seen = new Set<string>();
  const out: { seasonNumber: number; episodeNumber: number; tmdbId?: string }[] = [];
  for (const e of [...wellFormedEpisodes(a), ...wellFormedEpisodes(b)]) {
    const k = `${e.seasonNumber}-${e.episodeNumber}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(e);
  }
  return out.length > 0 ? out : undefined;
}

/**
 * A Popfeed listItem's TV shelf type: its own listType when that is a shelf
 * type, else the shelf type of the list its listUri names (`shelfTypeByUri`:
 * Popfeed list URI -> listType, shelf lists only), else undefined. Popfeed
 * writes many shelf items with no listType of their own; before 2026-12-28
 * the copy read the item's field only and left those shows behind.
 */
export function popfeedShelfType(
  value: Record<string, unknown>,
  shelfTypeByUri: ReadonlyMap<string, string>,
): string | undefined {
  if (isShelfListType(value.listType)) return value.listType as string;
  if (value.listType !== undefined && value.listType !== null && value.listType !== "") return undefined;
  return typeof value.listUri === "string" ? shelfTypeByUri.get(value.listUri) : undefined;
}

/**
 * Pure: an account's Popfeed list and listItem records (in listRecords
 * order, newest key first) as tvlog's records would hold them: what the
 * one-time copy wrote until December 2026, and what src/lib/sources reads
 * now (the shelves part only). The rule:
 *
 *  - the three TV shelves: always written (empty or not; they are also the
 *    mark that the copy has finished). Each Popfeed TV shelf item (a
 *    "tv_show" on one of the three shelf types, by its own listType or,
 *    lacking one, its list's: popfeedShelfType; with a usable tmdbId)
 *    becomes the show's shelf item, key "<tmdbId>", on the same shelf. A show
 *    with several shelf items (another client's duplicate) gets one: the
 *    first in listRecords order decides the shelf and display fields, as the
 *    shelf code always picked, and every item's watchedEpisodes are merged
 *    so no episode is lost.
 *  - "default" (or listType-less) lists: copied, same record key, when
 *    created on or after CUSTOM_LISTS_SINCE (tvlog could not have made one
 *    before) AND every item on them is a TV show tvlog can show (an empty
 *    list qualifies). One item per (list, show), key "<listRkey>-<tmdbId>",
 *    the earliest add kept.
 *  - everything else is skipped: Popfeed's movie, book, game shelves and
 *    other list types, older or mixed "default" lists, movie items.
 */
export function planListCopy(
  did: string,
  lists: KeyedRecord[],
  items: KeyedRecord[],
  now: string,
): ListCopyPlan {
  const skipped = { otherLists: 0, olderCustomLists: 0, mixedCustomLists: 0, items: 0 };
  const popfeedUri = (rkey: string) => `at://${did}/${POPFEED_LIST_COLLECTION}/${rkey}`;

  // Items by the Popfeed list they name.
  const byListUri = new Map<string, KeyedRecord[]>();
  for (const it of items) {
    const uri = it.value.listUri;
    if (typeof uri !== "string") continue;
    let arr = byListUri.get(uri);
    if (!arr) byListUri.set(uri, (arr = []));
    arr.push(it);
  }

  const outLists: KeyedRecord[] = [];
  const outItems: KeyedRecord[] = [];
  const copiedItemKeys = new Set<string>();

  // An item's shelf: its own listType, else (Popfeed often writes it on
  // the list record only) the listType of the shelf list it names.
  const shelfTypeByUri = new Map<string, string>();
  for (const l of lists) {
    if (isShelfListType(l.value.listType)) shelfTypeByUri.set(popfeedUri(l.rkey), l.value.listType as string);
  }
  const shelfOf = (it: KeyedRecord): string | undefined => popfeedShelfType(it.value, shelfTypeByUri);

  // Shelves.
  const shelfCreated = new Map<string, string>();
  for (const l of lists) {
    const t = l.value.listType;
    if (isShelfListType(t) && !shelfCreated.has(t as string)) {
      shelfCreated.set(t as string, str(l.value.createdAt) ?? now);
    }
  }
  for (const t of SHELF_LIST_TYPES) {
    outLists.push({ rkey: shelfListRkey(t), value: shelfListRecord(t, shelfCreated.get(t) ?? now) });
  }
  const shelfByShow = new Map<number, KeyedRecord>();
  for (const it of items) {
    const listType = shelfOf(it);
    if (!listType || !isTvShowItem(it.value)) continue;
    const id = itemTmdbId(it.value);
    if (id === null) continue;
    copiedItemKeys.add(it.rkey);
    const prev = shelfByShow.get(id);
    if (prev) {
      const eps = mergeEpisodes(prev.value.watchedEpisodes, it.value.watchedEpisodes);
      if (eps) prev.value.watchedEpisodes = eps;
      continue;
    }
    shelfByShow.set(id, {
      rkey: shelfItemRkey(id),
      value: ownItemFromPopfeed(it.value, id, listUriFor(did, shelfListRkey(listType)), listType, now),
    });
  }
  outItems.push(...shelfByShow.values());

  // Custom lists.
  for (const l of lists) {
    if (isShelfListType(l.value.listType)) continue;
    if (!isCustomListRecord(l.value)) {
      skipped.otherLists++;
      continue;
    }
    const createdAt = str(l.value.createdAt);
    if (!createdAt || createdAt < CUSTOM_LISTS_SINCE) {
      skipped.olderCustomLists++;
      continue;
    }
    const members = (byListUri.get(popfeedUri(l.rkey)) ?? []).filter((it) => !shelfOf(it));
    if (members.some((it) => itemTmdbId(it.value) === null)) {
      skipped.mixedCustomLists++;
      continue;
    }
    const name = clampListName(typeof l.value.name === "string" ? l.value.name : "") || "Untitled list";
    const value: Record<string, unknown> = { ...customListRecord(name, createdAt) };
    if (str(l.value.description)) value.description = [...(l.value.description as string)].slice(0, 500).join("");
    outLists.push({ rkey: l.rkey, value });
    const ownUri = listUriFor(did, l.rkey);
    const byShow = new Map<number, KeyedRecord>();
    for (const it of members) {
      copiedItemKeys.add(it.rkey);
      const id = itemTmdbId(it.value) as number;
      const v = ownItemFromPopfeed(it.value, id, ownUri, undefined, now);
      delete v.watchedEpisodes;
      const prev = byShow.get(id);
      if (!prev || (v.addedAt as string) < (prev.value.addedAt as string)) {
        byShow.set(id, { rkey: customItemRkey(l.rkey, id), value: v });
      }
    }
    outItems.push(...byShow.values());
  }
  skipped.items = items.filter((it) => !copiedItemKeys.has(it.rkey)).length;
  return { items: outItems, lists: outLists, skipped };
}

/** The copy's records as readers meet them (uri + value), newest key first. */
export function copyPlanRecords(did: string, plan: ListCopyPlan): { lists: ListRecordIn[]; items: ListRecordIn[] } {
  const desc = (a: KeyedRecord, b: KeyedRecord) => (a.rkey < b.rkey ? 1 : a.rkey > b.rkey ? -1 : 0);
  return {
    lists: [...plan.lists].sort(desc).map((r) => ({ uri: listUriFor(did, r.rkey), value: r.value })),
    items: [...plan.items].sort(desc).map((r) => ({ uri: listItemUriFor(did, r.rkey), value: r.value })),
  };
}
