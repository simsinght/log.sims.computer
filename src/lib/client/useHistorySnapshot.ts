"use client";

/**
 * The browser side of src/lib/historySnapshot.ts: the one snapshot store,
 * telling a back/forward return to /history from a fresh visit, and the
 * hooks HistoryView / HistoryList / HistoryShows use to restore from it.
 */
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import {
  TRAVERSAL_MS,
  createSnapshotStore,
  type HistorySnapshot,
  type ListPart,
  type SnapshotStore,
  type SnapshotView,
} from "@/lib/historySnapshot";

export const historySnapshots = createSnapshotStore();

// Someone else's history (/profile/<actor>/history) keeps its place in a
// store of its own, keyed by whose history it is (its API base), so visiting
// theirs never replaces the slot of your own /history. A few kept, newest last.
const OTHER_HISTORIES_KEPT = 4;
const otherHistories = new Map<string, SnapshotStore>();

/** The snapshot store for a history: yours (`null`), or someone else's by key. */
export function historySnapshotsFor(key: string | null): SnapshotStore {
  if (key === null) return historySnapshots;
  let s = otherHistories.get(key);
  if (s) {
    otherHistories.delete(key);
  } else {
    s = createSnapshotStore();
    while (otherHistories.size >= OTHER_HISTORIES_KEPT) otherHistories.delete(otherHistories.keys().next().value as string);
  }
  otherHistories.set(key, s);
  return s;
}

/**
 * The store the hooks below use when none is passed: History's, or the one
 * HistoryViewProvider provides for the history on screen.
 */
export const SnapshotStoreContext = createContext<SnapshotStore>(historySnapshots);

// The same machinery for another paged list that should come back as it was
// left (/profile/notes): its own store, passed to the hooks below in place
// of History's (`store`, History's by default).
export { createSnapshotStore };

const isBrowser = typeof window !== "undefined";

function here(): string {
  return `${window.location.pathname}${window.location.search}`;
}

// The URL the last back/forward traversal landed on. A tap on any link is a
// fresh visit, so it clears this; so does time.
let traversal: { href: string; at: number } | null = null;
if (isBrowser) {
  window.addEventListener("popstate", () => {
    traversal = { href: here(), at: Date.now() };
  });
  document.addEventListener(
    "click",
    (e) => {
      if ((e.target as Element | null)?.closest?.("a[href]")) traversal = null;
    },
    true,
  );
}

function returningTo(href: string): boolean {
  return traversal !== null && traversal.href === href && Date.now() - traversal.at < TRAVERSAL_MS;
}

/**
 * Decides, once per mount, whether this /history is a return to the page as
 * it was left: the snapshot to restore, or null. A fresh visit (`account`
 * given: the page itself, not its loading fallback) starts a new snapshot.
 */
export function useRestoreDecision(
  account?: string | null,
  store: SnapshotStore = historySnapshots,
): HistorySnapshot | null {
  const [restore] = useState<HistorySnapshot | null>(() => {
    if (!isBrowser) return null;
    const href = here();
    const snap = returningTo(href) ? store.restorable(href, account ?? null) : null;
    if (snap) return snap;
    if (account !== undefined) store.begin(account, href);
    return null;
  });
  return restore;
}

/** For history/loading.tsx: the snapshot to show while the page is fetched again, if any. */
export function peekRestore(store: SnapshotStore = historySnapshots): HistorySnapshot | null {
  if (!isBrowser) return null;
  const href = here();
  return returningTo(href) ? store.restorable(href, null) : null;
}

export const RestoreContext = createContext<HistorySnapshot | null>(null);

/** This list's rows as they were left, when the page is being restored (fixed for the mount). */
export function useRestoredList<Row>(view: SnapshotView): ListPart<Row> | null {
  const restore = useContext(RestoreContext);
  const [part] = useState(() => (restore?.lists[view] as ListPart<Row> | undefined) ?? null);
  return part;
}

/** Keeps this list's rows in the snapshot (null: nothing loaded yet). */
export function useKeepList<Row>(
  view: SnapshotView,
  part: ListPart<Row> | null,
  given?: SnapshotStore,
): void {
  const ctx = useContext(SnapshotStoreContext);
  const store = given ?? ctx;
  const { rows, cursor, shownQuery } = part ?? {};
  useEffect(() => {
    if (rows) store.patchList(here(), view, { rows, cursor, shownQuery: shownQuery ?? null });
  }, [view, rows, cursor, shownQuery, store]);
}

/** Keeps the rest of the page's state in the snapshot. */
export function useKeepPage(
  part: Parameters<typeof historySnapshots.patch>[1],
  deps: unknown[],
  given?: SnapshotStore,
): void {
  const ctx = useContext(SnapshotStoreContext);
  const store = given ?? ctx;
  useEffect(() => {
    store.patch(here(), part);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

/**
 * Puts the scroll position back when restoring (before the first paint), and
 * keeps it in the snapshot while the page is up. A layout effect, so it stops
 * listening before the next page scrolls to its top.
 */
export function useKeepScroll(restore: HistorySnapshot | null, given?: SnapshotStore): void {
  const ctx = useContext(SnapshotStoreContext);
  const store = given ?? ctx;
  const target = useRef(restore?.scrollY ?? null);
  useLayoutEffect(() => {
    const y = target.current;
    let fix = 0;
    if (y !== null) {
      window.scrollTo(0, y);
      // The browser's own restoration (or a late layout) may move it again.
      fix = requestAnimationFrame(() => {
        if (Math.abs(window.scrollY - y) > 2) window.scrollTo(0, y);
      });
    }
    let raf = 0;
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        store.patch(here(), { scrollY: Math.round(window.scrollY) });
      });
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(raf);
      cancelAnimationFrame(fix);
    };
    // `store` is fixed for a page (a module constant, or its history's): this still runs once per mount.
  }, [store]);
}

// One re-check per list per return: the loading fallback, the Episodes
// Suspense fallback and the page itself may each mount a restored list in
// turn, and they share the answer.
const rechecks = new Map<SnapshotView, { token: object; result: Promise<unknown> }>();

/**
 * A restored list re-checks its rows once, the first time it is showing
 * (stale-while-revalidate: what's on screen stays until `apply` swaps).
 * `check` resolves to the fresh rows, or null when nothing changed.
 */
export function useRevalidateRestored<R>(
  view: SnapshotView,
  restored: boolean,
  active: boolean,
  check: () => Promise<R | null>,
  apply: (fresh: R) => void,
): void {
  const [token] = useState(() => traversal);
  const done = useRef(!restored);
  const latest = useRef({ check, apply });
  latest.current = { check, apply };
  useEffect(() => {
    if (done.current || !active) return;
    done.current = true;
    let live = true;
    let entry = rechecks.get(view);
    if (!token || entry?.token !== token) {
      entry = { token: token ?? {}, result: latest.current.check() };
      rechecks.set(view, entry);
    }
    entry.result.then(
      (fresh) => {
        if (live && fresh !== null) latest.current.apply(fresh as R);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [view, active, token]);
}

const ROW_LINKS = 'li > a[href^="/show/"]';

/**
 * Applies `update` (new rows) synchronously and scrolls by however much the
 * row at the top of the screen moved, so a quiet refresh never jumps.
 */
export function swapKeepingPlace(update: () => void): void {
  const visible = () =>
    [...document.querySelectorAll<HTMLAnchorElement>(ROW_LINKS)].filter((a) => a.offsetParent !== null);
  const anchor = visible().find((a) => a.getBoundingClientRect().bottom > 0);
  const href = anchor?.getAttribute("href");
  const top = anchor?.getBoundingClientRect().top ?? 0;
  flushSync(update);
  if (!href) return;
  const again = visible().find((a) => a.getAttribute("href") === href);
  if (again) window.scrollBy(0, again.getBoundingClientRect().top - top);
}
