"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { revalidateRows, sameJson, type ListPart, type SnapshotStore, type SnapshotView } from "@/lib/historySnapshot";
import { swapKeepingPlace, useKeepList, useRevalidateRestored } from "@/lib/client/useHistorySnapshot";

// What /history's views (Episodes: HistoryList; Shows and Seasons:
// HistoryShows) share: the paged fetch, the status line over the rows, the
// empty state and the "Load more" footer.

// Phones: the "History" title sits in the app header's row (HistoryTitle) and
// its three-label switch hangs 27px below that row at the right, so the list
// starts a little lower (the first heading sits beside the lowest label, and
// the first row starts just under the switch).
export const listTop = "pt-3 sm:pt-0";

// After this long waiting on a new search/filter, say what's happening (a
// cold TMDB cache can take seconds: every watched season's listing).
const SLOW_FILTER_MS = 1500;

/** One page of a view: `endpoint` with the search/filter query `q` and cursor `from`. */
async function fetchPage(endpoint: string, q: string, from?: string): Promise<unknown> {
  const params = new URLSearchParams(q);
  if (from) params.set("cursor", from);
  const qs = params.toString();
  const res = await fetch(`${endpoint}${qs ? `?${qs}` : ""}`);
  if (!res.ok) throw new Error(String(res.status));
  return res.json();
}

/**
 * Loads pages of a view from `endpoint` with the search/filter query `q`
 * (and `from`, the next page's cursor). Only the newest request may land
 * (an older query's page arriving late must not replace a newer one's):
 * `land` gets the parsed body of the newest. `loading`/`failed` describe the
 * newest request. `load` is stable while `endpoint` and `land` are.
 */
export function usePagedLoad(
  endpoint: string,
  land: (page: unknown, q: string, from?: string) => void,
) {
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const seq = useRef(0);
  const load = useCallback(
    async (q: string, from?: string) => {
      const mine = ++seq.current;
      setLoading(true);
      setFailed(false);
      try {
        const page = await fetchPage(endpoint, q, from);
        if (mine !== seq.current) return;
        land(page, q, from);
      } catch {
        if (mine === seq.current) setFailed(true);
      } finally {
        if (mine === seq.current) setLoading(false);
      }
    },
    [endpoint, land],
  );
  // `started`: how many loads this view has made (0: none since mount).
  return { load, loading, failed, started: seq };
}

/**
 * Going back to /history (src/lib/historySnapshot.ts): keeps this view's
 * rows (`part`, null while none) in the snapshot, and when the view was
 * restored from it (`restored`), re-reads its pages once it is showing and
 * hands `apply` fresh rows (keeping the row at the top of the screen in
 * place) only if something changed and no load of the user's own has
 * `started` meanwhile.
 */
export function useKeptPages<Row>({
  view,
  endpoint,
  active,
  restored,
  part,
  toPage,
  combine,
  started,
  apply,
  store,
}: {
  view: SnapshotView;
  endpoint: string;
  active: boolean;
  restored: ListPart<Row> | null;
  part: ListPart<Row> | null;
  toPage: (body: unknown) => { rows: Row[]; cursor?: string };
  combine: (have: Row[], rows: Row[]) => Row[];
  started: RefObject<number>;
  apply: (fresh: { rows: Row[]; cursor?: string }) => void;
  // Another page's snapshot store (/profile/notes); History's by default.
  store?: SnapshotStore;
}): void {
  useKeepList(view, part, store);
  useRevalidateRestored(
    view,
    restored !== null,
    active,
    () =>
      restored
        ? revalidateRows(
            restored,
            async (from) => toPage(await fetchPage(endpoint, restored.shownQuery ?? "", from)),
            combine,
            sameJson,
          )
        : Promise.resolve(null),
    (fresh) => {
      if (started.current === 0) swapKeepingPlace(() => apply(fresh));
    },
  );
}

/**
 * The line above a view's rows while its page for a new search/filter is
 * on the way (after SLOW_FILTER_MS), or when that page failed.
 */
export function FilterStatus({
  stale,
  failed,
  onRetry,
}: {
  stale: boolean;
  failed: boolean;
  onRetry: () => void;
}) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!stale) return;
    const id = setTimeout(() => setSlow(true), SLOW_FILTER_MS);
    return () => clearTimeout(id);
  }, [stale]);
  if (!stale || (!failed && !slow)) return null;
  return (
    <p role="status" className="-mt-1 mb-3 text-sm text-gray-500">
      {failed ? (
        <>
          Couldn’t search your history.{" "}
          <button type="button" onClick={onRetry} className="text-gray-300 hover:text-white">
            Try again
          </button>
        </>
      ) : (
        "Looking through everything you’ve watched…"
      )}
    </p>
  );
}

/** A view with no rows (for the query on screen, dimmed while a new one loads). */
export function PagedEmpty({ status, stale, children }: { status: ReactNode; stale: boolean; children: ReactNode }) {
  return (
    <div className={listTop}>
      {status}
      <p className={`text-sm text-gray-500 ${stale ? "opacity-50" : ""}`}>{children}</p>
    </div>
  );
}

/**
 * A view's rows (`children`: the grouped sections) under the status line,
 * dimmed while a new query's page loads, then "Load more" (or "That's
 * everything" on the last page, unless `endLine` is off).
 */
export function PagedRows({
  status,
  stale,
  cursor,
  loading,
  failed,
  onMore,
  endLine = true,
  children,
}: {
  status: ReactNode;
  stale: boolean;
  cursor: string | undefined;
  loading: boolean;
  failed: boolean;
  onMore: () => void;
  // "That's everything." under the last page (History's views); off on /profile/notes.
  endLine?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={listTop}>
      {status}
      <div className={`transition-opacity ${stale ? "opacity-50" : ""}`} aria-busy={stale}>
        {children}
        <div className="mt-8">
          {cursor ? (
            <>
              <button
                type="button"
                onClick={onMore}
                disabled={loading || stale}
                className="flex min-h-11 w-full items-center justify-center rounded-full border border-gray-800 bg-surface text-sm font-medium text-gray-200 transition-colors hover:bg-gray-800 disabled:opacity-60"
              >
                {loading ? "Loading…" : "Load more"}
              </button>
              {failed && !stale && (
                <p role="status" className="mt-3 text-center text-sm text-gray-500">
                  Couldn’t load more. Try again.
                </p>
              )}
            </>
          ) : endLine ? (
            <p className="text-center text-sm text-gray-600">That’s everything.</p>
          ) : null}
        </div>
      </div>
    </div>
  );
}
