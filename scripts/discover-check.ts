/**
 * Standalone checks for the home's Discover row: the trending list's
 * derivation and per-viewer filtering (src/lib/discover.ts), its shared,
 * allowance-free fetch through the TMDB cache (src/lib/tmdbCache/cache.ts,
 * `shared`), the guest token bucket staying untouched (src/lib/tiers/bucket.ts),
 * the "what this viewer already has" sources (appview store.knownTvIds and the
 * listItem cache keeping Watched Shows), and the failure path. No network,
 * no accounts. Run with `node scripts/discover-check.ts` (Node >= 22.18).
 * Exits non-zero on any failed check.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DISCOVER_MAX,
  deriveTrendingTv,
  pickDiscover,
  trendingWithin,
  type TrendingShow,
} from "../src/lib/discover.ts";
import { createTmdbCache, policyFor, type Hot } from "../src/lib/tmdbCache/cache.ts";
import { openCacheStore } from "../src/lib/tmdbCache/store.ts";
import { createTokenBuckets } from "../src/lib/tiers/bucket.ts";
import { LIST_ITEM, WATCH } from "../src/lib/appview/derive.ts";
import { openStore } from "../src/lib/appview/store.ts";
import { readListItemsCached } from "../src/lib/atproto/listItemCache.ts";
import { emptyKind, emptyLine, type EmptyKind, type EmptyPart } from "../src/lib/homeEmpty.ts";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

const HOUR = 3600_000;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "discover-check-"));

// A TMDB /trending/tv/week page: ids 1..n, TV, with posters.
function tv(id: number, extra: Record<string, unknown> = {}) {
  return { id, media_type: "tv", name: `Show ${id}`, first_air_date: "2025-03-01", poster_path: `/p${id}.jpg`, ...extra };
}
function page(results: unknown[]) {
  return { page: 1, results, total_pages: 1, total_results: results.length };
}

console.log("derive: TV only, posters only");
{
  const raw = page([
    tv(1),
    { id: 2, media_type: "movie", title: "A Movie", poster_path: "/m.jpg" },
    tv(3, { poster_path: null }),
    tv(4, { poster_path: "" }),
    tv(5, { name: "" }),
    tv(6, { media_type: "person" }),
    tv(7, { first_air_date: "" }),
    tv(1), // duplicate
    tv(8, { adult: true }),
    { id: "9", media_type: "tv", name: "Bad id", poster_path: "/x.jpg" },
    tv(10, { media_type: undefined }), // the tv endpoint may omit media_type
  ]);
  const shows = deriveTrendingTv(raw);
  check("keeps TV entries with a poster and a name", JSON.stringify(shows.map((s) => s.tmdbId)) === "[1,7,10]", shows);
  check("drops movies", !shows.some((s) => s.tmdbId === 2));
  check("drops entries without a poster", !shows.some((s) => s.tmdbId === 3 || s.tmdbId === 4));
  check("year from first_air_date, null when missing", shows[0].year === "2025" && shows[1].year === null);
  check("poster URL at w342", shows[0].posterUrl === "https://image.tmdb.org/t/p/w342/p1.jpg");
  check("garbage response is an empty list, not a throw", deriveTrendingTv(null).length === 0 && deriveTrendingTv({ results: "x" }).length === 0);
}

console.log("pick: per-viewer filtering and the cap");
{
  const trending = deriveTrendingTv(page(Array.from({ length: 20 }, (_, i) => tv(i + 1))));
  const fresh = pickDiscover(trending, []);
  check(`a new account sees the first ${DISCOVER_MAX}, in trending order`, fresh.length === DISCOVER_MAX && fresh[0].tmdbId === 1 && fresh[11].tmdbId === 12);
  const known = [1, 2, 5, 13]; // shelved or logged
  const picked = pickDiscover(trending, known);
  check("leaves out shelved and logged shows", !picked.some((s) => known.includes(s.tmdbId)), picked.map((s) => s.tmdbId));
  check("backfills from further down the list to the cap", picked.length === DISCOVER_MAX && picked[picked.length - 1].tmdbId === 16, picked.map((s) => s.tmdbId));
  const few = pickDiscover(trending, Array.from({ length: 18 }, (_, i) => i + 1));
  check("fewer than 4 left: still shown", few.length === 2 && few[0].tmdbId === 19);
  check("everything known: no row", pickDiscover(trending, trending.map((s) => s.tmdbId)).length === 0);
  check("accepts a Set", pickDiscover(trending, new Set([1])).length === DISCOVER_MAX);
}

console.log("cache: one upstream call for every viewer, guests' allowance untouched");
{
  check("trending path has a policy (persisted, ~6 h fresh)", policyFor("/trending/tv/week")?.freshMs === 6 * HOUR);
  let t = 1_000_000;
  const calls: string[] = [];
  let fail = false;
  // The guest bucket wired the way tmdb.ts wires admitLookup: a guest's
  // fetch spends a token, an empty bucket refuses.
  const buckets = createTokenBuckets({ capacity: 3, perMinute: 3, now: () => t });
  const GUEST = "did:plc:guest";
  let admitCalls = 0;
  const store = openCacheStore(path.join(tmp, "c.sqlite"));
  const cache = createTmdbCache({
    store,
    now: () => t,
    log: () => {},
    fetchRaw: async (p) => {
      calls.push(p);
      if (fail) throw Object.assign(new Error("TMDB request failed (503)"), { name: "TmdbError", upstream: 503 });
      return page([tv(1), tv(2), tv(3)]);
    },
    admit: () => {
      admitCalls++;
      if (!buckets.take(GUEST)) throw Object.assign(new Error("slow down"), { status: 429 });
    },
  });
  const map = new Map<string, Hot<TrendingShow[]>>();
  const get = () => cache.memo(map, "week", "/trending/tv/week", deriveTrendingTv, { shared: true });

  // Drain the guest's bucket first: the shared list must still load.
  while (buckets.take(GUEST)) {
    /* spend */
  }
  const many = await Promise.all(Array.from({ length: 25 }, () => get()));
  check("25 concurrent viewers: one upstream call", calls.length === 1, calls);
  check("every viewer gets the list", many.every((l) => l.length === 3));
  check("a guest with an empty bucket is not refused it", many[0].length === 3);
  check("the admit hook (guest allowance) was never asked", admitCalls === 0, admitCalls);
  check("…so nothing was spent: still empty, not refilled or overdrawn", buckets.retryAfterMs(GUEST) > 0);

  for (let i = 0; i < 10; i++) await get();
  check("later viewers within the fresh window: still one call", calls.length === 1);

  // A non-shared lookup in the same cache still goes through admit.
  const other = new Map<number, Hot<unknown>>();
  let refused = false;
  try {
    await cache.memo(other, 1, "/tv/1", (r) => r);
  } catch {
    refused = true;
  }
  check("an ordinary lookup by the same guest is still limited", refused && admitCalls === 1);

  // Stale-while-revalidate after 6 h: served at once, one background refresh.
  t += 7 * HOUR;
  const stale = await get();
  await new Promise((r) => setTimeout(r, 10));
  check("past 6 h: served at once and refreshed once in the background", stale.length === 3 && calls.length === 2, calls.length);

  // TMDB down with a cached copy: the copy is served.
  fail = true;
  t += 40 * HOUR;
  const onError = await get();
  check("TMDB failing past the grace window: last copy served", onError.length === 3);
  check("…and the failed refresh did not ask the guest allowance", admitCalls === 1);

  // A fresh process sharing the disk tier: no upstream call.
  fail = false;
  const before = calls.length;
  const cache2 = createTmdbCache({ store, now: () => t, log: () => {}, fetchRaw: async (p) => (calls.push(p), page([])) });
  t -= 40 * HOUR; // back inside the disk copy's window
  await cache2.memo(new Map(), "week", "/trending/tv/week", deriveTrendingTv, { shared: true });
  check("a restart reads the shared list from disk", calls.length === before);
  store.close();
}

console.log("failure path: no row, no throw, no wait");
{
  const failing = createTmdbCache({
    store: null,
    log: () => {},
    fetchRaw: async () => {
      throw Object.assign(new Error("TMDB request failed (network)"), { name: "TmdbError" });
    },
  });
  let threw = false;
  let errors = 0;
  let got: TrendingShow[] | null = null;
  try {
    got = await trendingWithin(
      failing.memo(new Map(), "week", "/trending/tv/week", deriveTrendingTv, { shared: true }),
      1500,
      () => errors++,
    );
  } catch {
    threw = true;
  }
  check("TMDB down and nothing cached: an empty list (no row)", !threw && Array.isArray(got) && got.length === 0);
  check("…and the error is reported once", errors === 1);

  const started = Date.now();
  const hung = new Promise<TrendingShow[]>(() => {});
  const late = await trendingWithin(hung, 50);
  const waited = Date.now() - started;
  check("a hung fetch gives up after the wait (page not held)", late.length === 0 && waited < 500, waited);

  const ok = await trendingWithin(Promise.resolve(deriveTrendingTv(page([tv(1)]))), 50);
  check("a cached list passes straight through", ok.length === 1);

  const noKey = createTmdbCache({
    store: null,
    log: () => {},
    fetchRaw: async () => {
      throw Object.assign(new Error("TMDB_API_KEY not configured"), { name: "TmdbError", status: 503 });
    },
  });
  const none = await trendingWithin(noKey.memo(new Map(), "week", "/trending/tv/week", deriveTrendingTv, { shared: true }), 200);
  check("no API key configured: no row, no throw", none.length === 0);
}

console.log("what the viewer already has: index and the PDS listItem scan");
{
  const s = openStore(":memory:");
  const DID = "did:plc:viewer";
  s.upsertAccount({ did: DID, handle: "v.test", pds: "https://pds.test", routing: "public", diarySpace: null, watchlistSpace: null });
  const item = (tmdbId: string, listType: string, creativeWorkType = "tv_show") => ({
    identifiers: { tmdbId },
    creativeWorkType,
    listType,
    listUri: `at://${DID}/social.popfeed.feed.list/${listType}`,
    title: `T${tmdbId}`,
    addedAt: "2026-01-01T00:00:00Z",
  });
  s.applyUpsert(DID, LIST_ITEM, "3a", "c1", "repo", item("101", "currently_watching_tv_shows"));
  s.applyUpsert(DID, LIST_ITEM, "3b", "c2", "repo", item("102", "tv_show_watchlist"));
  s.applyUpsert(DID, LIST_ITEM, "3c", "c3", "repo", item("103", "watched_tv_shows"));
  s.applyUpsert(DID, LIST_ITEM, "3d", "c4", "repo", item("603", "watched_movies", "movie"));
  s.applyUpsert(DID, WATCH, "3e", "c5", "repo", { tmdbId: "104", mediaType: "tv", watchedAt: "2020-01-01T00:00:00Z" });
  s.applyUpsert(DID, WATCH, "3f", "c6", "repo", { tmdbId: "105", mediaType: "tv", watchedAt: "" });
  s.applyUpsert(DID, WATCH, "3g", "c7", "repo", { tmdbId: "550", mediaType: "movie", watchedAt: "2020-01-01T00:00:00Z" });
  s.applyUpsert("did:plc:someoneelse", WATCH, "3h", "c8", "repo", { tmdbId: "106", mediaType: "tv", watchedAt: "2020-01-01T00:00:00Z" });
  const known = s.knownTvIds(DID).map(Number).sort((a, b) => a - b);
  check("index: every shelf and every logged TV show (dated or not)", JSON.stringify(known) === "[101,102,103,104,105]", known);
  check("index: a brand-new account knows nothing", s.knownTvIds("did:plc:new").length === 0);
  s.close();

  const scanned = await readListItemsCached("did:plc:pds", async () => [
    { value: item("201", "currently_watching_tv_shows") },
    { value: item("202", "tv_show_watchlist") },
    { value: { ...item("203", "watched_tv_shows"), posterUrl: "https://x", watchedEpisodes: [{ seasonNumber: 1, episodeNumber: 1 }] } },
    { value: item("604", "watched_movies", "movie") },
  ]);
  const types = scanned.map((i) => i.value.listType);
  check(
    "PDS scan cache keeps Watched Shows (for Discover) alongside the two shelves",
    JSON.stringify(types) === JSON.stringify(["currently_watching_tv_shows", "tv_show_watchlist", "watched_tv_shows"]),
    types,
  );
  const ws = scanned[2].value;
  check("…slim: only which show it is", Object.keys(ws).sort().join() === "creativeWorkType,identifiers,listType", Object.keys(ws));
}

console.log("empty Next up line: watchlist pointer, Trakt only with no logs");
{
  const plain = (parts: EmptyPart[]) => parts.map((p) => p.text).join("");
  const links = (parts: EmptyPart[]) => parts.filter((p) => "link" in p).map((p) => (p as { link: string }).link);
  check("kinds", emptyKind(0, 0) === "none" && emptyKind(3, 0) === "stale" && emptyKind(2, 2) === "caughtUp");
  const kinds: EmptyKind[] = ["none", "stale", "caughtUp"];
  for (const kind of kinds) {
    for (const hasWatchlist of [false, true]) {
      for (const hasLogs of [false, true]) {
        const parts = emptyLine({ kind, hasWatchlist, hasLogs });
        const l = links(parts);
        const tag = `${kind}, ${hasWatchlist ? "watchlist" : "no watchlist"}, ${hasLogs ? "logs" : "no logs"}`;
        check(`${tag}: watchlist link iff a watchlist`, l.includes("watchlist") === hasWatchlist, plain(parts));
        check(`${tag}: Trakt link iff no logs`, l.includes("trakt") === !hasLogs, plain(parts));
        // ~56 characters of text-sm fit one line in 370px (402pt phone
        // minus the gutters); the harness screenshots confirm the longest.
        check(`${tag}: one short line (${plain(parts).length} chars)`, plain(parts).length <= 56, plain(parts));
      }
    }
  }
  check(
    "logs, nothing in progress, watchlist: status kept, then the pointer",
    plain(emptyLine({ kind: "none", hasWatchlist: true, hasLogs: true })) === "Nothing in progress. Pick from your watchlist",
  );
  check(
    "no logs + watchlist: both ways in, one sentence",
    plain(emptyLine({ kind: "none", hasWatchlist: true, hasLogs: false })) === "Start from your watchlist, or import from Trakt.",
  );
  check(
    "logs, no watchlist: just the status",
    plain(emptyLine({ kind: "caughtUp", hasWatchlist: false, hasLogs: true })) === "You're all caught up.",
  );

  const s = openStore(":memory:");
  const A = "did:plc:withlogs";
  const B = "did:plc:watchlistonly";
  const C = "did:plc:movieonly";
  const wl = (tmdbId: string, creativeWorkType = "tv_show", listType = "tv_show_watchlist") => ({
    identifiers: { tmdbId },
    creativeWorkType,
    listType,
    listUri: `at://x/social.popfeed.feed.list/${listType}`,
    title: "T",
    addedAt: "2026-01-01T00:00:00Z",
  });
  s.applyUpsert(A, WATCH, "3a", "c1", "repo", { tmdbId: "1", mediaType: "tv", watchedAt: "" });
  s.applyUpsert(B, LIST_ITEM, "3b", "c2", "repo", wl("2"));
  s.applyUpsert(B, LIST_ITEM, "3c", "c3", "repo", wl("3", "tv_show", "watched_tv_shows"));
  s.applyUpsert(C, WATCH, "3d", "c4", "repo", { tmdbId: "550", mediaType: "movie", watchedAt: "2020-01-01T00:00:00Z" });
  s.applyUpsert(C, LIST_ITEM, "3e", "c5", "repo", wl("603", "movie"));
  const fa = s.homeFlags(A);
  const fb = s.homeFlags(B);
  const fc = s.homeFlags(C);
  check("index: an undated TV log counts as a log", fa.hasLogs && !fa.hasWatchlist, fa);
  check("index: shelves alone are not logs; a TV watchlist item is a watchlist", !fb.hasLogs && fb.hasWatchlist, fb);
  check("index: movie logs and movie watchlist items count for neither", !fc.hasLogs && !fc.hasWatchlist, fc);
  check("index: a new account has neither", JSON.stringify(s.homeFlags("did:plc:none")) === '{"hasLogs":false,"hasWatchlist":false}');
  s.close();
}

fs.rmSync(tmp, { recursive: true, force: true });
if (failures) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall discover checks passed");
