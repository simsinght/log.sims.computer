/**
 * Offline checks for going back to /history (src/lib/historySnapshot.ts):
 *  - the store: a fresh visit starts over; a snapshot restores only for its
 *    own URL, its own account, within the TTL, and only when the view on
 *    screen has its rows; a view past MAX_ROWS isn't kept;
 *  - revalidateRows: one request when nothing changed; a new log, a deleted
 *    one or an edit re-reads as many pages as were loaded; pages that aren't
 *    in watched order (re-sorted on the client) only swap when the range
 *    really differs.
 * No network, no accounts. Run: node scripts/history-snapshot-check.ts
 * (Node >= 22.18). Exits non-zero on any failure.
 */
import {
  MAX_ROWS,
  TTL_MS,
  createSnapshotStore,
  revalidateRows,
  sameJson,
} from "../src/lib/historySnapshot.ts";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}`, detail ?? "");
  }
}

console.log("store");
{
  let t = 1_000_000;
  const store = createSnapshotStore(() => t);
  const rows = [{ id: 1 }, { id: 2 }];

  store.begin("did:a", "/history");
  store.patch("/history", { view: "episodes", scrollY: 1400 });
  check("no rows for the view yet: nothing to restore", store.restorable("/history", "did:a") === null);
  store.patchList("/history", "episodes", { rows, cursor: "c2", shownQuery: "" });
  const s = store.restorable("/history", "did:a");
  check("restores its own URL and account", s !== null && s.scrollY === 1400 && s.lists.episodes?.cursor === "c2");
  check("the loading fallback (no account) restores too", store.restorable("/history", null) !== null);
  check("another URL doesn't", store.restorable("/history?q=x", "did:a") === null);

  // A search typed rewrites the URL in place: the snapshot follows it.
  store.patch("/history?q=the", { filter: { q: "the", tags: [], binge: null, genres: [], rating: null, liked: false } });
  check("follows the URL", store.restorable("/history?q=the", "did:a") !== null && store.restorable("/history", "did:a") === null);

  check("the view on screen needs its rows", (() => {
    store.patch("/history?q=the", { view: "shows" });
    const none = store.restorable("/history?q=the", "did:a") === null;
    store.patch("/history?q=the", { view: "episodes" });
    return none;
  })());

  t += TTL_MS - 1;
  check("still there just inside the TTL", store.restorable("/history?q=the", "did:a") !== null);
  // restorable() doesn't refresh the clock; patches do.
  t += 2;
  check("gone after the TTL", store.restorable("/history?q=the", "did:a") === null && store.peek() === null);

  store.begin("did:a", "/history");
  store.patch("/history", { view: "episodes" });
  store.patchList("/history", "episodes", { rows, shownQuery: "" });
  check("another account never restores it (and drops it)", store.restorable("/history", "did:b") === null && store.peek() === null);

  store.begin("did:a", "/history");
  store.patch("/history", { view: "shows" });
  store.patchList("/history", "shows", { rows, shownQuery: "" });
  store.patchList("/history", "episodes", { rows, shownQuery: "" });
  store.begin("did:a", "/history");
  check("a fresh visit starts over", store.peek()?.lists.shows === undefined && store.peek()?.view === null);

  store.patch("/history", { view: "episodes" });
  store.patchList("/history", "episodes", { rows, shownQuery: "" });
  const big = Array.from({ length: MAX_ROWS + 1 }, (_, i) => ({ id: i }));
  store.patchList("/history", "episodes", { rows: big, shownQuery: "" });
  check("past MAX_ROWS the view isn't kept", store.peek()?.lists.episodes === undefined && store.restorable("/history", "did:a") === null);
}

type Row = { id: string; at: number; note?: string };
const byAtDesc = (a: Row, b: Row) => b.at - a.at;
function server(all: Row[], size: number) {
  let calls = 0;
  const fetchPage = async (cursor?: string) => {
    calls++;
    const start = cursor ? Number(cursor) : 0;
    const rows = all.slice(start, start + size);
    const next = start + size < all.length ? String(start + size) : undefined;
    return { rows, cursor: next };
  };
  return { fetchPage, calls: () => calls };
}
const append = (acc: Row[], page: Row[]) => {
  const seen = new Set(acc.map((r) => r.id));
  return [...acc, ...page.filter((r) => !seen.has(r.id))];
};
const rowsN = (n: number, from = 1000): Row[] => Array.from({ length: n }, (_, i) => ({ id: `r${i}`, at: from - i }));

console.log("revalidateRows");
await (async () => {
  const all = rowsN(25);
  // Two pages of 10 loaded.
  const have = { rows: all.slice(0, 20), cursor: "20", shownQuery: "" };

  let srv = server(all, 10);
  let res = await revalidateRows(have, srv.fetchPage, append, sameJson);
  check("unchanged: null, one request", res === null && srv.calls() === 1, { res, calls: srv.calls() });

  const logged = [{ id: "new", at: 2000 }, ...all];
  srv = server(logged, 10);
  res = await revalidateRows(have, srv.fetchPage, append, sameJson);
  check("a new log: re-reads the loaded range", res !== null && res.rows[0].id === "new" && res.rows.length >= 20 && srv.calls() === 2, { n: res?.rows.length, calls: srv.calls() });

  const deleted = all.filter((r) => r.id !== "r3");
  srv = server(deleted, 10);
  res = await revalidateRows(have, srv.fetchPage, append, sameJson);
  check("a deleted log goes", res !== null && !res.rows.some((r) => r.id === "r3"), res?.rows.map((r) => r.id));

  const edited = all.map((r) => (r.id === "r5" ? { ...r, note: "hi" } : r));
  srv = server(edited, 10);
  res = await revalidateRows(have, srv.fetchPage, append, sameJson);
  check("an edit shows", res !== null && res.rows.find((r) => r.id === "r5")?.note === "hi");

  // Page 1 was everything, and still is.
  const short = rowsN(6);
  srv = server(short, 10);
  res = await revalidateRows({ rows: short, shownQuery: "" }, srv.fetchPage, append, sameJson);
  check("a single page, unchanged: null", res === null && srv.calls() === 1);
  // ...and now there's more than a page.
  srv = server(rowsN(12), 10);
  res = await revalidateRows({ rows: short, shownQuery: "" }, srv.fetchPage, append, sameJson);
  check("a single page that grew past one page: swaps", res !== null && res.cursor === "10");

  // More was loaded than there is now.
  srv = server(all.slice(0, 8), 10);
  res = await revalidateRows(have, srv.fetchPage, append, sameJson);
  check("rows gone from the end: swaps", res !== null && res.rows.length === 8 && res.cursor === undefined);

  // Pages in creation order, re-sorted on the client (the diary read): page
  // 1 never matches the sorted head, but an unchanged range must not swap.
  const scrambled = [...all.slice(10, 20), ...all.slice(0, 10), ...all.slice(20)];
  const sortMerge = (acc: Row[], page: Row[]) => append(acc, page).sort(byAtDesc);
  const haveSorted = { rows: scrambled.slice(0, 20).sort(byAtDesc), cursor: "20", shownQuery: "" };
  srv = server(scrambled, 10);
  res = await revalidateRows(haveSorted, srv.fetchPage, sortMerge, sameJson);
  check("unordered pages, unchanged: null (after re-reading)", res === null && srv.calls() === 2, { calls: srv.calls() });
})();

if (failures) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nall ok");
