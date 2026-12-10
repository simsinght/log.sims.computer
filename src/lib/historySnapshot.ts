/**
 * /history as the user left it, for going back to it.
 *
 * Next's App Router keeps a visited page's server payload, but not the
 * client state built on top of it: History's views, what "Load more" added,
 * the Seasons/Shows rows (fetched in the browser) and the scroll position all
 * live in components that unmount when you open a show. And after any write
 * (every one calls router.refresh(), which drops the router's cached pages)
 * going back even shows history/loading.tsx while the page is fetched again.
 * So on the way back from a row the list came up as a skeleton, at the top,
 * one page long.
 *
 * This keeps one snapshot in memory while /history is up (lists, view,
 * search/filters, scroll), and hands it back when the page is mounted again
 * by a back/forward traversal (popstate) to the same URL. A fresh visit (a
 * link, the nav, a reload) starts a new snapshot and loads fresh data. The
 * restoring lists then re-check their first page quietly
 * (`revalidateRows`) and swap in the new rows only if something changed.
 *
 * Bounded: one snapshot, for one account; dropped TTL_MS after it was last
 * written; a view with more than MAX_ROWS rows isn't kept (that view then
 * loads fresh). Memory only, so a reload or sign-out (a full page load)
 * clears it.
 *
 * Only relative imports (with .ts extensions), so
 * scripts/history-snapshot-check.ts can load it under Node's strip-types.
 */
import type { HistoryFilter } from "./historyFilter.ts";

export type SnapshotView = "episodes" | "seasons" | "shows";

export interface ListPart<Row = unknown> {
  rows: Row[];
  cursor?: string;
  // The search/filter query the rows are for (null: none loaded yet).
  shownQuery: string | null;
}

export interface HistorySnapshot {
  account: string | null;
  // pathname + search of /history when last written.
  href: string;
  savedAt: number;
  view: SnapshotView | null;
  filter: HistoryFilter | null;
  opened: { seasons: boolean; shows: boolean };
  scrollY: number;
  lists: Partial<Record<SnapshotView, ListPart>>;
}

export const TTL_MS = 10 * 60_000;
// 10 "Load more" pages of Episodes (50 a page).
export const MAX_ROWS = 500;
// How long after a popstate the page may still be restoring (the payload can
// take a while when router.refresh() dropped it).
export const TRAVERSAL_MS = 60_000;

export interface SnapshotStore {
  /** A fresh visit: forget whatever was kept. */
  begin(account: string | null, href: string): void;
  patch(href: string, part: Partial<Omit<HistorySnapshot, "lists" | "href" | "savedAt" | "account">>): void;
  patchList(href: string, view: SnapshotView, list: ListPart): void;
  /** The snapshot to restore for `href`, if there is one (account: null = don't check). */
  restorable(href: string, account: string | null): HistorySnapshot | null;
  drop(): void;
  peek(): HistorySnapshot | null;
}

export function createSnapshotStore(now: () => number = Date.now): SnapshotStore {
  let snap: HistorySnapshot | null = null;

  function fresh(account: string | null, href: string): HistorySnapshot {
    return {
      account,
      href,
      savedAt: now(),
      view: null,
      filter: null,
      opened: { seasons: false, shows: false },
      scrollY: 0,
      lists: {},
    };
  }
  function expired(s: HistorySnapshot): boolean {
    return now() - s.savedAt > TTL_MS;
  }
  function current(href: string): HistorySnapshot {
    if (!snap || expired(snap)) snap = fresh(snap?.account ?? null, href);
    snap.href = href;
    snap.savedAt = now();
    return snap;
  }

  return {
    begin(account, href) {
      snap = fresh(account, href);
    },
    patch(href, part) {
      Object.assign(current(href), part);
    },
    patchList(href, view, list) {
      const s = current(href);
      if (list.rows.length > MAX_ROWS) delete s.lists[view];
      else s.lists[view] = { rows: list.rows, cursor: list.cursor, shownQuery: list.shownQuery };
    },
    restorable(href, account) {
      if (!snap) return null;
      if (expired(snap) || (account !== null && snap.account !== null && snap.account !== account)) {
        snap = null;
        return null;
      }
      if (snap.href !== href || !snap.view) return null;
      // The view on screen must have its rows, or there's nothing to show.
      if (!snap.lists[snap.view]) return null;
      return snap;
    },
    drop() {
      snap = null;
    },
    peek() {
      return snap;
    },
  };
}

/**
 * Re-reads the pages behind `have` (the rows a restored list shows) and
 * returns the fresh rows and cursor, or null when nothing changed. Page 1 is
 * fetched first; if it matches the head of `have` (same rows, same content)
 * that's it — one request. Otherwise pages are fetched until as many rows as
 * before are back (at most `maxPages`), so the list keeps its length and the
 * user's place.
 */
export async function revalidateRows<Row>(
  have: ListPart<Row>,
  fetchPage: (cursor?: string) => Promise<{ rows: Row[]; cursor?: string }>,
  combine: (acc: Row[], page: Row[]) => Row[],
  same: (a: Row, b: Row) => boolean,
  maxPages = Math.ceil(MAX_ROWS / 30),
): Promise<{ rows: Row[]; cursor?: string } | null> {
  const first = await fetchPage();
  let rows = combine([], first.rows);
  let cursor = first.cursor;
  const head = have.rows.slice(0, rows.length);
  const unchanged =
    head.length === rows.length &&
    rows.every((r, i) => same(r, head[i])) &&
    (have.rows.length > rows.length
      ? // More was loaded than page 1: page 1 must still lead on.
        cursor !== undefined
      : // Page 1 was everything before: same end (or not) now.
        Boolean(have.cursor) === Boolean(cursor));
  if (unchanged) return null;
  for (let i = 1; i < maxPages && cursor && rows.length < have.rows.length; i++) {
    const page = await fetchPage(cursor);
    rows = combine(rows, page.rows);
    cursor = page.cursor;
  }
  // Pages not in watched order (a diary read, not the appview) re-sort what's
  // loaded, so page 1 alone can't tell; the whole range can.
  if (
    rows.length === have.rows.length &&
    cursor === have.cursor &&
    rows.every((r, i) => same(r, have.rows[i]))
  ) {
    return null;
  }
  return { rows, cursor };
}

/** Rows compare equal when their JSON does (they're plain API data). */
export function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
