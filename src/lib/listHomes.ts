/**
 * Per-list visibility (December 2026): where a custom list lives, and who
 * may see it. Pure, relative imports only (Node's type stripping loads it in
 * scripts/list-visibility-check.ts).
 *
 * A custom list (at.stim.tv.list, rkey a TID, plus its at.stim.tv.listItem
 * records at "<listRkey>-<tmdbId>") lives in exactly ONE home:
 *
 *   public   the account's public repo (anyone can read it), as before;
 *   friends  the account's friends space (at.stim.tv.friends/friends),
 *            readable by its members = the account's tvlog mutuals;
 *   private  the account's diary space (at.stim.tv.diary/diary), which only
 *            the owner reads (tvlog refuses Private while the diary space
 *            has members, and refuses adding diary members while there are
 *            private lists).
 *
 * The records are the same shapes under the same keys in every home; an
 * item's `listUri` is always `at://<did>/at.stim.tv.list/<rkey>` (the
 * list's repo-style URI), so moving a list is a byte-for-byte copy and the
 * readers' transforms (src/lib/lists.ts) work unchanged in every home.
 *
 * The built-in shelves are always public and never have a home choice.
 */
import {
  LIST_COLLECTION,
  LIST_ITEM_COLLECTION,
  MAX_CUSTOM_LISTS,
  MAX_LIST_ITEMS,
  isCustomListRecord,
  isShelfListType,
  itemTmdbId,
  rkeyOf,
  toCustomListDetail,
  toCustomLists,
  toMemberships,
  type CustomList,
  type CustomListDetail,
  type ListMembership,
  type ListRecordIn,
} from "./lists.ts";

export type ListHome = "public" | "friends" | "private";

export const LIST_HOMES: readonly ListHome[] = ["public", "friends", "private"];

/** Narrowest audience first: the order a list found in two homes is resolved in. */
const NARROWNESS: Record<ListHome, number> = { private: 0, friends: 1, public: 2 };

export const HOME_LABELS: Record<ListHome, string> = { public: "Public", friends: "Friends", private: "Private" };

/** `visibility` from a request body: absent, one of the three, or invalid. */
export function parseListHome(raw: unknown): { ok: true; value: ListHome | undefined } | { ok: false } {
  if (raw === undefined || raw === null) return { ok: true, value: undefined };
  if (raw === "public" || raw === "friends" || raw === "private") return { ok: true, value: raw };
  return { ok: false };
}

// --- who sees what -----------------------------------------------------------

/**
 * The viewer's relation to a list's owner. "mutual" = they follow each other
 * on tvlog (re-checked at render from the follow index); "follower" = the
 * viewer follows the owner but not back (or the other way round); "stranger"
 * = neither; "signedOut" = no viewer.
 */
export type ViewerRelation = "owner" | "mutual" | "follower" | "stranger" | "signedOut";

/** The homes a viewer may see lists from. Nobody but the owner sees private lists. */
export function visibleHomes(relation: ViewerRelation): ListHome[] {
  if (relation === "owner") return ["public", "friends", "private"];
  if (relation === "mutual") return ["public", "friends"];
  return ["public"];
}

export function canSeeHome(relation: ViewerRelation, home: ListHome): boolean {
  return visibleHomes(relation).includes(home);
}

// --- merging the homes -----------------------------------------------------------

/** One home's records as the owner reads them. */
export interface HomeRecords {
  home: ListHome;
  lists: ListRecordIn[];
  items: ListRecordIn[];
}

export interface ResolvedList {
  rkey: string;
  home: ListHome;
  list: ListRecordIn;
  /** The list's items, in its home (plus any leftovers from an interrupted move, deduped by show). */
  items: ListRecordIn[];
}

/** Something a half-done move left behind, for repair (finished or rolled back). */
export interface ListAnomaly {
  rkey: string;
  /** Where the list record is (the narrowest home when in several). */
  home: ListHome;
  /** Other homes that also hold the list record (a move whose old copy wasn't deleted). */
  extraLists: ListHome[];
  /** Other homes that hold items of this list without its record (a move cut short). */
  strayItems: ListHome[];
}

function listRkeyOfItem(value: Record<string, unknown>): string | null {
  const uri = value.listUri;
  if (typeof uri !== "string") return null;
  const parts = uri.split("/");
  // at://did/at.stim.tv.list/<rkey>
  if (parts.length !== 5 || parts[0] !== "at:" || parts[3] !== LIST_COLLECTION) return null;
  return parts[4] || null;
}

/** The list rkey an item belongs to (from its listUri), or null. */
export function itemListRkey(value: Record<string, unknown>): string | null {
  if (isShelfListType(value.listType)) return null;
  return listRkeyOfItem(value);
}

/**
 * The owner's custom lists across every home, one per rkey (pure):
 *  - a list record in one home: that home, its items from that home;
 *  - in two or more (a move whose old copy wasn't deleted yet): shown ONCE,
 *    in the narrowest home (Private over Friends over Public), never wider
 *    than the owner last had it; items are the union across those homes,
 *    one per show, so nothing is lost or doubled;
 *  - items of a list in a home that doesn't hold its record (a move cut
 *    short either way) are folded in the same way.
 * Every such case is reported as an anomaly for repair.
 */
export function resolveHomes(homes: readonly HomeRecords[]): { lists: ResolvedList[]; anomalies: ListAnomaly[] } {
  const listsBy = new Map<string, { home: ListHome; list: ListRecordIn }[]>();
  const itemsBy = new Map<string, { home: ListHome; item: ListRecordIn }[]>();
  for (const h of homes) {
    for (const l of h.lists) {
      if (!isCustomListRecord(l.value) || isShelfListType(l.value.listType)) continue;
      const rkey = rkeyOf(l.uri);
      let arr = listsBy.get(rkey);
      if (!arr) listsBy.set(rkey, (arr = []));
      arr.push({ home: h.home, list: l });
    }
    for (const it of h.items) {
      const rkey = itemListRkey(it.value);
      if (!rkey) continue;
      let arr = itemsBy.get(rkey);
      if (!arr) itemsBy.set(rkey, (arr = []));
      arr.push({ home: h.home, item: it });
    }
  }
  const lists: ResolvedList[] = [];
  const anomalies: ListAnomaly[] = [];
  for (const [rkey, found] of listsBy) {
    const sorted = [...found].sort((a, b) => NARROWNESS[a.home] - NARROWNESS[b.home]);
    const home = sorted[0].home;
    const extraLists = sorted.slice(1).map((f) => f.home);
    const allItems = itemsBy.get(rkey) ?? [];
    const strayItems = [...new Set(allItems.map((i) => i.home).filter((h) => h !== home && !extraLists.includes(h)))];
    // One item per show: the list's own home first, then the others.
    const byShow = new Map<string, ListRecordIn>();
    const ordered = [...allItems].sort((a, b) => (a.home === home ? -1 : 0) - (b.home === home ? -1 : 0));
    for (const { item } of ordered) {
      const id = itemTmdbId(item.value);
      const key = id === null ? `rkey:${rkeyOf(item.uri)}` : String(id);
      if (!byShow.has(key)) byShow.set(key, item);
    }
    lists.push({ rkey, home, list: sorted[0].list, items: [...byShow.values()] });
    if (extraLists.length > 0 || strayItems.length > 0) anomalies.push({ rkey, home, extraLists, strayItems });
  }
  return { lists, anomalies };
}

// --- what readers show ------------------------------------------------------------

/** The owner's custom lists (by name), each with its home. */
export function customListsOf(resolved: readonly ResolvedList[]): CustomList[] {
  const homeBy = new Map(resolved.map((r) => [r.rkey, r.home]));
  return toCustomLists(
    resolved.map((r) => r.list),
    resolved.flatMap((r) => r.items),
  ).map((l) => ({ ...l, home: homeBy.get(l.rkey) ?? "public" }));
}

/** One of the owner's lists with its shows and home, or null. */
export function customListOf(resolved: readonly ResolvedList[], rkey: string): CustomListDetail | null {
  const r = resolved.find((x) => x.rkey === rkey);
  if (!r) return null;
  const d = toCustomListDetail(r.list, r.items);
  return d ? { ...d, home: r.home } : null;
}

/** For the add-to-list sheet: every list (any home), whether the show is on it, and its home. */
export function membershipsOf(resolved: readonly ResolvedList[], tmdbId: number): ListMembership[] {
  const homeBy = new Map(resolved.map((r) => [r.rkey, r.home]));
  return toMemberships(
    resolved.map((r) => r.list),
    resolved.flatMap((r) => r.items),
    tmdbId,
  ).map((m) => ({ ...m, home: homeBy.get(m.rkey) ?? "public" }));
}

/** Someone else's lists in one home (all public, or all friends), by name, labelled. */
export function labelled(lists: CustomList[], home: ListHome): CustomList[] {
  return lists.map((l) => ({ ...l, home }));
}

// --- limits (across every home) ------------------------------------------------

/** Whether another list fits: MAX_CUSTOM_LISTS counts lists in every home. */
export function canAddList(resolved: readonly ResolvedList[]): boolean {
  return resolved.length < MAX_CUSTOM_LISTS;
}

/** Shows on one list (one per show, whatever home they are in). */
export function showCount(list: ResolvedList): number {
  const ids = new Set<number>();
  for (const it of list.items) {
    const id = itemTmdbId(it.value);
    if (id !== null) ids.add(id);
  }
  return ids.size;
}

export function canAddShow(list: ResolvedList): boolean {
  return showCount(list) < MAX_LIST_ITEMS;
}

/** "2 public, 1 friends": the Settings line's counts, zero homes left out. */
export function homeCountsLine(counts: Partial<Record<ListHome, number>>): string {
  const parts = LIST_HOMES.filter((h) => (counts[h] ?? 0) > 0).map((h) => `${counts[h]} ${h}`);
  return parts.join(", ");
}

// --- Settings: "Who can see what" -----------------------------------------------

export interface PrivacyRow {
  label: string;
  value: string;
  href?: string;
}

/**
 * The Settings section's lines for one account (pure): where each kind of
 * data lives for it. A whole diary in a space makes logs and their notes
 * private; otherwise notes follow the account's default (linked to its
 * control). Shelves are public, the watchlist shared when it lives in a
 * shared space. Lists are per list, with counts when every home was read.
 */
export function privacyRows(input: {
  diaryLocation: "repo" | "space";
  noteVisibility: ListHome;
  notesControl: string | null;
  watchlistShared: boolean;
  listCounts: Partial<Record<ListHome, number>> | null;
}): PrivacyRow[] {
  const spaceDiary = input.diaryLocation === "space";
  const counts = input.listCounts ? homeCountsLine(input.listCounts) : "";
  const notes: PrivacyRow = spaceDiary
    ? { label: "Notes", value: "Private" }
    : {
        label: "Notes",
        value: HOME_LABELS[input.noteVisibility],
        ...(input.notesControl ? { href: input.notesControl } : {}),
      };
  return [
    { label: "Logs", value: spaceDiary ? "Private" : "Public" },
    { label: "Favorites", value: "Public" },
    { label: "Follows", value: "Public" },
    { label: "Display name", value: "Public" },
    {
      label: "Shelves (Watching, Watched, Watchlist)",
      value: input.watchlistShared ? "Public, watchlist shared" : "Public",
    },
    { label: "Lists", value: counts ? `Per list · ${counts}` : "Per list", href: "/lists" },
    notes,
  ];
}

export { LIST_COLLECTION, LIST_ITEM_COLLECTION };
