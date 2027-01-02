/**
 * Standalone checks for the home's Discover row: the social ranking (what
 * people you follow watched, by how many, how recently, favorites), the
 * favorites sprinkle's daily rotation, the exclusions, the avatars, and the
 * acceptance case (a followed person's show first, with them on it); the
 * trending list's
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
  TRENDING_ONLY_MAX as DISCOVER_MAX,
  DISCOVER_MAX as PERSONAL_MAX,
  by,
  bySeasonUrgency,
  composeDiscover,
  dailySeed,
  dayKey,
  deriveRecommendations,
  activityRowShows,
  type ActivityCard,
  FAVORITE_BONUS,
  MAX_AVATARS,
  mergeRecommendations,
  newSeasonSignal,
  pickSprinkle,
  scoreFriendShows,
  SOCIAL_MAX,
  SPRINKLE_MIN_CYCLE_DAYS,
  watchersByShow,
  type AiringFacts,
  type DiscoverItem,
  deriveTrendingTv,
  pickDiscover,
  trendingWithin,
  type TrendingShow,
} from "../src/lib/discover.ts";
import { createTmdbCache, policyFor, type Hot } from "../src/lib/tmdbCache/cache.ts";
import { openCacheStore } from "../src/lib/tmdbCache/store.ts";
import { createTokenBuckets } from "../src/lib/tiers/bucket.ts";
import { FAVORITE, LIST_ITEM, WATCH } from "../src/lib/appview/derive.ts";
import { openStore } from "../src/lib/appview/store.ts";
import { readListItemsCached } from "../src/lib/atproto/listItemCache.ts";
import { FRIENDS_MAX, RETENTION_MS, collapseEvents, collapseFriendsItems } from "../src/lib/friends/feed.ts";
import { HOLD_MS, MOVE_SLOP_PX, createHoldTracker, isMenuKey } from "../src/lib/discoverHold.ts";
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
  check("recommendations have a policy (persisted, 3 days fresh)", policyFor("/tv/1396/recommendations")?.freshMs === 72 * HOUR);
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


console.log("fill: new seasons of shows you watch");
{
  const TODAY = "2026-12-10";
  const seasons = [
    { seasonNumber: 1, episodeCount: 8, airDate: "2024-01-01" },
    { seasonNumber: 2, episodeCount: 8, airDate: "2026-11-20" },
  ];
  const airing: AiringFacts = {
    seasons,
    lastAired: { season: 2, episode: 3 },
    lastAiredDate: "2026-12-04",
    nextToAir: { season: 2, episode: 4, airDate: "2026-12-11" },
  };
  const w = (pairs: [number, number][]) => new Map(pairs);
  const s1 = newSeasonSignal(airing, w([[1, 8]]), TODAY);
  check("airing season not started: new", s1?.kind === "new" && s1.season === 2, s1);
  const behind = newSeasonSignal(airing, w([[1, 8], [2, 1]]), TODAY);
  check("started but behind the aired episodes: episodes", behind?.kind === "episodes", behind);
  check("caught up with what has aired: nothing", newSeasonSignal(airing, w([[1, 8], [2, 3]]), TODAY) === null);
  const returning: AiringFacts = {
    seasons: [{ seasonNumber: 1, episodeCount: 8, airDate: "2024-01-01" }],
    lastAired: { season: 1, episode: 8 },
    lastAiredDate: "2024-02-20",
    nextToAir: { season: 2, episode: 1, airDate: "2026-12-18" },
  };
  const r = newSeasonSignal(returning, w([[1, 8]]), TODAY);
  check("premiering within 30 days: returns, with the date", r?.kind === "returns" && r.date === "2026-12-18", r);
  check(
    "premiering in 2 months: nothing yet",
    newSeasonSignal({ ...returning, nextToAir: { season: 2, episode: 1, airDate: "2027-02-10" } }, w([[1, 8]]), TODAY) === null,
  );
  check(
    "announced with no date: nothing",
    newSeasonSignal({ ...returning, nextToAir: { season: 2, episode: 1, airDate: null } }, w([[1, 8]]), TODAY) === null,
  );
  const dropped: AiringFacts = {
    seasons: [
      { seasonNumber: 1, episodeCount: 8, airDate: "2025-01-01" },
      { seasonNumber: 2, episodeCount: 8, airDate: "2026-11-25" },
    ],
    lastAired: { season: 2, episode: 8 },
    lastAiredDate: "2026-11-25",
    nextToAir: null,
  };
  check("whole season dropped 15 days ago, not started: New season", newSeasonSignal(dropped, w([[1, 8]]), TODAY)?.kind === "new");
  check("…and 40 days ago: nothing", newSeasonSignal({ ...dropped, lastAiredDate: "2026-10-31" }, w([[1, 8]]), TODAY) === null);
  const talk: AiringFacts = {
    seasons: [{ seasonNumber: 31, episodeCount: 150, airDate: "2026-01-05" }],
    lastAired: { season: 31, episode: 140 },
    lastAiredDate: "2026-12-09",
    nextToAir: { season: 31, episode: 141, airDate: "2026-12-10" },
  };
  check("a year-long season airing nightly, not started: not news", newSeasonSignal(talk, w([[30, 2]]), TODAY) === null);
  check("ended show: nothing", newSeasonSignal({ ...dropped, lastAiredDate: "2025-03-01" }, w([[1, 8]]), TODAY) === null);
  const order = [
    { id: 1, signal: { kind: "returns" as const, season: 2, date: "2026-12-30" } },
    { id: 2, signal: { kind: "new" as const, season: 2, date: "2026-11-25" } },
    { id: 3, signal: { kind: "returns" as const, season: 3, date: "2026-12-12" } },
    { id: 4, signal: { kind: "episodes" as const, season: 4, date: "2026-12-08" } },
  ].sort(bySeasonUrgency);
  check("order: out now (latest first), then returning (soonest first)", order.map((o) => o.id).join() === "4,2,3,1", order.map((o) => o.id));
}

console.log("social: what people you follow watched");
{
  const NOW = Date.parse("2026-12-10T12:00:00Z");
  const D = 86_400_000;
  const SEED = dailySeed("did:plc:viewer", "2026-12-10");
  const ranked = scoreFriendShows(
    [
      { tmdbId: 10, did: "a", atMs: NOW - 1 * D },
      { tmdbId: 11, did: "a", atMs: NOW - 2 * D },
      { tmdbId: 11, did: "b", atMs: NOW - 3 * D },
      { tmdbId: 12, did: "c", atMs: NOW - 25 * D },
      { tmdbId: 13, did: "b", atMs: NOW - 1 * D },
      { tmdbId: 14, did: "c", atMs: NOW - 20 * D },
    ],
    [
      { tmdbId: 14, did: "c", show: true }, // c's favorite, watched weeks ago
      { tmdbId: 99, did: "a", show: true }, // a favorite with no log in the window: not a pick
    ],
    SEED,
  );
  const ids = ranked.map((r) => r.tmdbId);
  check("two people beat one", ids[0] === 11, ranked);
  check("a favorite beats a plain log, however much newer the log", ids[1] === 14, ids);
  check("a favorite with no log in the window is not a social pick", !ids.includes(99));
  const score = (id: number) => ranked.find((r) => r.tmdbId === id)!.score;
  check("flat: 1 per person, whatever the day of the log", score(10) === 1 && score(12) === 1 && score(13) === 1 && score(11) === 2, ranked);
  check(`favorite adds ${FAVORITE_BONUS}`, score(14) === 1 + FAVORITE_BONUS);
  check("people most recent first (for the avatars)", ranked[0].people.join() === "a,b");
  const same = scoreFriendShows([{ tmdbId: 5, did: "a", atMs: NOW - D }, { tmdbId: 5, did: "a", atMs: NOW - 9 * D }], [], SEED);
  check("one person counts once", same.length === 1 && same[0].people.length === 1 && same[0].score === 1);
  // Ties: 3 people vs 2 people who both favorited it (both 3): more people first.
  const tie = scoreFriendShows(
    [
      ...["a", "b", "c"].map((did) => ({ tmdbId: 20, did, atMs: NOW - 20 * D })),
      ...["a", "b"].map((did) => ({ tmdbId: 21, did, atMs: NOW })),
    ],
    [{ tmdbId: 21, did: "a", show: true }, { tmdbId: 21, did: "b", show: true }],
    SEED,
  );
  check("ties: more people first", tie[0].tmdbId === 20 && tie[0].score === tie[1].score, tie);
  // Equal shows: a daily shuffle, not the most recent log.
  const flat = Array.from({ length: 12 }, (_, i) => ({ tmdbId: 30 + i, did: "a", atMs: NOW - i * D }));
  const orders = ["2026-12-10", "2026-12-11", "2026-12-12"].map((d) =>
    scoreFriendShows(flat, [], dailySeed("did:plc:viewer", d)).map((r) => r.tmdbId).join(),
  );
  check("equal shows: a daily shuffle (stable within the day)", scoreFriendShows(flat, [], SEED).map((r) => r.tmdbId).join() === orders[0]);
  check("…that changes across days", new Set(orders).size > 1, orders);
  check("…and is not newest first", orders[0] !== flat.map((r) => r.tmdbId).join(), orders[0]);

  check(
    "Activity cards: a log card's show, a favorite card's shown subject, once each",
    activityRowShows([
      { kind: "log", tmdbId: 1 },
      { kind: "favorite", subject: { tmdbId: 2 } },
      { kind: "log", tmdbId: 1 },
    ]).join() === "1,2",
  );
  check(
    "Activity cards: a Watchlist add card's shown subject too",
    activityRowShows([
      { kind: "watchlist", subject: { tmdbId: 3 } },
      { kind: "log", tmdbId: 1 },
    ]).join() === "3,1",
  );

  const w = watchersByShow(
    [
      { tmdbId: 1, did: "old", atMs: NOW - 5 * D },
      { tmdbId: 1, did: "new", atMs: NOW - D },
    ],
    [
      { tmdbId: 1, did: "fan", show: true },
      { tmdbId: 1, did: "new", show: true },
      { tmdbId: 2, did: "fan", show: false },
    ],
  );
  check("watchers: loggers most recent first, then favoriters, no repeats", w.get(1)?.join() === "new,old,fan", w.get(1));
  check("watchers: a season or episode favorite counts as watched", w.get(2)?.join() === "fan");
}

console.log("sprinkle: followed people's favorites, rotating by day");
{
  const V = "did:plc:viewer";
  const pool = Array.from({ length: 12 }, (_, i) => 700 + i);
  const days = Array.from({ length: 6 }, (_, i) => `2026-12-${String(10 + i).padStart(2, "0")}`);
  const picks = days.map((d) => pickSprinkle(pool, V, d));
  check("two a day", picks.every((p) => p.length === 2), picks);
  check("stable within a day, whatever the pool's order", JSON.stringify(pickSprinkle([...pool].reverse(), V, days[0])) === JSON.stringify(picks[0]));
  const all = picks.flat();
  check("a 12-favorite pool: every one shown once in 6 days, none twice", new Set(all).size === 12 && all.length === 12, picks);
  check("…then the cycle starts over", JSON.stringify(pickSprinkle(pool, V, "2026-12-16")) === JSON.stringify(picks[0]));
  check("another viewer walks the pool in another order", JSON.stringify(pickSprinkle(pool, "did:plc:other", days[0])) !== JSON.stringify(picks[0]));
  const small = Array.from({ length: 2 * SPRINKLE_MIN_CYCLE_DAYS }, (_, i) =>
    pickSprinkle([801, 802, 803], V, `2026-12-${String(10 + i).padStart(2, "0")}`),
  );
  const shownOn = (id: number) => small.map((p, i) => (p.includes(id) ? i : -1)).filter((i) => i >= 0);
  const gaps = [801, 802, 803].map((id) => shownOn(id));
  check(
    `a small pool: each favorite back no sooner than ${SPRINKLE_MIN_CYCLE_DAYS} days`,
    gaps.every((g) => g.length === 2 && g[1] - g[0] === SPRINKLE_MIN_CYCLE_DAYS),
    gaps,
  );
  check("…and on some days none at all", small.some((p) => p.length === 0));
  check("empty pool: nothing", pickSprinkle([], V, days[0]).length === 0);
}

console.log("fill: more like what you watch");
{
  const rec = (id: number, popularity: number, votes = 100) => ({ ...tv(id), popularity, vote_average: 7, vote_count: votes });
  const d = deriveRecommendations(page([rec(1, 5), rec(2, 9, 3), { ...rec(3, 1), adult: true }, { ...rec(4, 1), poster_path: null }]));
  check("derive: TV with poster, not adult, rated enough", d.map((x) => x.tmdbId).join() === "1", d);
  const A = deriveRecommendations(page([rec(20, 10), rec(21, 50), rec(22, 5), rec(99, 1)]));
  const B = deriveRecommendations(page([rec(22, 5), rec(23, 80), rec(20, 10)]));
  const merged = mergeRecommendations([
    { seedId: 1, seedTitle: "Severance", shows: A },
    { seedId: 99, seedTitle: "Andor", shows: B },
  ]);
  check("ranked by how many seeds recommend it, then popularity", merged.map((m) => m.tmdbId).join() === "20,22,23,21", merged.map((m) => m.tmdbId));
  check("a seed is never recommended", !merged.some((m) => m.tmdbId === 99));
  check("reason names the first seed", merged[0].because.join() === "Severance,Andor" && merged[2].because.join() === "Andor");
}

console.log("compose: social first, sprinkle, fill, exclusions, dismissals, cap, daily shuffle");
{
  const person = { avatar: "https://cdn.bsky.app/img/avatar/plain/did:plc:x/a@jpeg", name: "Sam" };
  const item = (id: number, source: DiscoverItem["source"], people = source === "friends" ? [person] : []): DiscoverItem => ({
    tmdbId: id,
    title: `Show ${id}`,
    year: null,
    posterUrl: `https://image.tmdb.org/t/p/w342/p${id}.jpg`,
    source,
    people,
  });
  const trending = deriveTrendingTv(page(Array.from({ length: 30 }, (_, i) => tv(500 + i))));
  const input = {
    friends: [item(100, "friends"), item(101, "friends"), item(1, "friends"), item(102, "friends"), item(103, "friends"), item(104, "friends")],
    sprinkle: [item(300, "favorite"), item(301, "favorite")],
    season: [item(1, "season"), item(2, "season"), item(3, "season")],
    similar: [item(200, "similar"), item(100, "similar"), item(201, "similar"), item(202, "similar")],
    trending,
    exclude: [1, 102, 501],
    dismissed: [2, 201, 503, 104],
    seed: dailySeed("did:plc:viewer", "2026-12-10"),
  };
  const row = composeDiscover(input);
  const ids = row.map((r) => r.tmdbId);
  check("social picks first, in score order (excluded / dismissed left out)", ids.slice(0, 3).join() === "100,101,103", ids);
  check("the sprinkle set in at 3 and after the picks", row[3].source === "favorite" && ids[3] === 300 && ids[4] === 301, ids);
  check("then the fill: new seasons (own shows, even logged), dismissed one left out", ids[5] === 1 && ids[6] === 3 && !ids.includes(2), ids);
  check("excluded (logged / on a list) left out of the social picks and the fill", !ids.slice(0, 5).includes(1) && !ids.includes(102) && !ids.includes(501));
  check("dismissed left out of every source", !ids.includes(201) && !ids.includes(503) && !ids.includes(104));
  check("deduped by show (the social pick wins)", ids.filter((i) => i === 100).length === 1 && row.find((r) => r.tmdbId === 100)?.source === "friends");
  check(`capped at ${PERSONAL_MAX}, trending fills`, row.length === PERSONAL_MAX, row.length);
  const tailSources = row.slice(7).map((r) => r.source);
  check("similar and trending interleaved after that", tailSources.includes("similar") && tailSources.includes("trending") && tailSources[0] !== tailSources[tailSources.length - 1], tailSources);
  check("avatars ride along; trending without anyone has none", row[0].people.length === 1 && row.filter((r) => r.source === "trending").every((r) => r.people.length === 0));
  const again = composeDiscover(input).map((r) => r.tmdbId);
  check("stable for a viewer within a day", JSON.stringify(again) === JSON.stringify(ids));
  const days = ["2026-12-11", "2026-12-12", "2026-12-13"].map((d) =>
    JSON.stringify(composeDiscover({ ...input, seed: dailySeed("did:plc:viewer", d) }).map((r) => r.tmdbId)),
  );
  check("the fill changes across days", days.some((d) => d !== JSON.stringify(ids)), days);
  check("the day is the UTC date", dayKey(Date.parse("2026-12-10T23:59:00Z")) === "2026-12-10" && dayKey(Date.parse("2026-12-11T00:00:00Z")) === "2026-12-11");

  const many = Array.from({ length: 30 }, (_, i) => item(1000 + i, "friends"));
  const lots = composeDiscover({ ...input, friends: many, sprinkle: [item(300, "favorite")] });
  check(`at most ${SOCIAL_MAX} social picks before the fill`, lots.slice(0, SOCIAL_MAX + 1).filter((r) => r.source === "friends").length === SOCIAL_MAX, lots.map((r) => r.source));
  check("…with the sprinkle at position 3", lots[3].tmdbId === 300);
  const sprinkleOnly = composeDiscover({ ...input, friends: [] });
  check("no social picks: the sprinkle leads, then the fill", sprinkleOnly[0].tmdbId === 300 && sprinkleOnly[1].tmdbId === 301 && sprinkleOnly[2].tmdbId === 1);

  const nobody = composeDiscover({ friends: [], sprinkle: [], season: [], similar: [item(200, "similar")], trending, exclude: [], dismissed: [], seed: 1 });
  check("follows nobody: the row is still full (similar + trending)", nobody.length === PERSONAL_MAX && nobody.some((r) => r.source === "similar"));
  const noTrend = composeDiscover({ friends: many, sprinkle: [], season: [], similar: [], trending: [], exclude: [], dismissed: [], seed: 1 });
  check("trending exhausted: more social picks fill the rest", noTrend.length === PERSONAL_MAX);
}

console.log("guest / no history / time budget");
{
  const trending = deriveTrendingTv(page(Array.from({ length: 20 }, (_, i) => tv(i + 1))));
  const guest = pickDiscover(trending, [3]);
  check("guest row: trending minus what they have, 12 as before", guest.length === DISCOVER_MAX && !guest.some((s) => s.tmdbId === 3));
  const t0 = Date.now();
  const late = await by(new Promise<string>(() => {}), Date.now() + 50, "fallback");
  check("a lookup not ready by the deadline: fallback, page not held", late === "fallback" && Date.now() - t0 < 300, Date.now() - t0);
  const ready = await by(Promise.resolve("cached"), Date.now(), "fallback");
  check("a cached lookup answers even at the deadline", ready === "cached");
  const failed = await by(Promise.reject(new Error("x")), Date.now() + 50, "fallback");
  check("a failed lookup: fallback, no throw", failed === "fallback");
}

console.log("store: the viewer's inputs, followed people's logs and favorites, dismissals");
{
  const s = openStore(":memory:");
  const V = "did:plc:viewer";
  const F1 = "did:plc:f1";
  const F2 = "did:plc:f2";
  s.upsertAccount({ did: V, handle: "v.test", pds: "https://pds.test", routing: "public", diarySpace: null, watchlistSpace: null });
  let n = 0;
  const log = (tmdbId: string, season: number, episode: number, at: string) =>
    s.applyUpsert(V, WATCH, `3w${n++}`, `c${n}`, "repo", { tmdbId, mediaType: "tv", season, episode, watchedAt: at });
  log("10", 1, 1, "2026-12-01T00:00:00Z");
  log("10", 1, 2, "2026-12-02T00:00:00Z");
  log("10", 1, 2, "2026-12-03T00:00:00Z"); // a rewatch: still 2 distinct
  log("11", 2, 1, "2026-11-01T00:00:00Z");
  log("12", 1, 1, "");
  s.applyUpsert(V, LIST_ITEM, "3l1", "cl1", "repo", {
    identifiers: { tmdbId: "20" }, creativeWorkType: "tv_show", listType: "tv_show_watchlist",
    listUri: `at://${V}/at.stim.tv.list/w`, title: "W", addedAt: "2026-01-01T00:00:00Z",
  });
  s.applyUpsert(V, LIST_ITEM, "3l2", "cl2", "repo", {
    identifiers: { tmdbId: "21" }, creativeWorkType: "tv_show", listType: "default",
    listUri: `at://${V}/at.stim.tv.list/x`, title: "X", addedAt: "2026-01-01T00:00:00Z",
  });
  s.applyUpsert(V, FAVORITE, "11", "cf1", "repo", { tmdbId: "11", mediaType: "tv", title: "Eleven", createdAt: "2026-01-01T00:00:00Z" });
  const v = s.discoverViewer(V, 2);
  check("logged shows", JSON.stringify([...v.logged].sort()) === "[10,11,12]", v.logged);
  check("watchlist and other lists apart", v.watchlist.join() === "20" && v.listed.join() === "21", v);
  check("recent: most recently watched first, bounded", v.recent.map((r) => r.tmdbId).join() === "10,11", v.recent.map((r) => r.tmdbId));
  check("distinct episodes per season", v.recent[0].watched.get(1) === 2 && v.recent[1].watched.get(2) === 1);
  check("favorite shows with titles", v.favorites.length === 1 && v.favorites[0].tmdbId === 11 && v.favorites[0].title === "Eleven", v.favorites);

  const fp1 = s.discoverFingerprint(V);
  s.dismissDiscover(V, 77, 1000);
  s.dismissDiscover(V, 78, 2000);
  s.dismissDiscover(V, 77, 3000);
  check("dismissals kept, newest first, no duplicates", s.discoverDismissed(V).join() === "77,78", s.discoverDismissed(V));
  check("…per viewer", s.discoverDismissed(F1).length === 0);
  const fp2 = s.discoverFingerprint(V);
  log("13", 1, 1, "2026-12-09T00:00:00Z");
  const fp3 = s.discoverFingerprint(V);
  check("fingerprint changes with a dismissal and with a log", fp1 !== fp2 && fp2 !== fp3, [fp1, fp2, fp3]);
  check("…and the dismissal is not a migration anyone else reads", s.migrationCompletedAt(V, "discover.dismissed") === 3000);

  const NOW = Date.parse("2026-12-10T00:00:00Z");
  const D = 86_400_000;
  const nl = (did: string, rkey: string, tmdbId: number, createdMs: number) =>
    s.networkUpsert(did, { rkey, note: null, tmdbId, season: 1, episode: 1, watchedMs: createdMs, watchedAtPrecision: null, createdMs }, NOW, 100);
  nl(F1, "a1", 300, NOW - 2 * D);
  nl(F1, "a2", 300, NOW - 1 * D); // same person twice: one row
  nl(F2, "b1", 300, NOW - 5 * D);
  nl(F2, "b2", 301, NOW - 90 * D); // outside the window
  nl("did:plc:stranger", "c1", 302, NOW - D); // not followed
  s.networkEventUpsert(F2, "at.stim.tv.favorite", { rkey: "e1", kind: "favorite", tmdbId: 303, season: null, episode: null, createdMs: NOW - 3 * D }, NOW);
  s.networkEventUpsert(F2, "at.stim.tv.listItem", { rkey: "e2", kind: "watchlist", tmdbId: 304, season: null, episode: null, createdMs: NOW - 3 * D }, NOW);
  // F2's favorites: one indexed from their repo (they signed in here), one
  // kept in a space (never used), and a season favorite on the feed.
  s.applyUpsert(F2, FAVORITE, "305", "cf2", "repo", { tmdbId: "305", mediaType: "tv", title: "Fav", createdAt: "2025-01-01T00:00:00Z" });
  s.applyUpsert(F2, FAVORITE, "306", "cf3", "space", { tmdbId: "306", mediaType: "tv", title: "Private", createdAt: "2025-01-01T00:00:00Z" });
  s.networkEventUpsert(F1, "at.stim.tv.favoriteSeason", { rkey: "e3", kind: "favorite", tmdbId: 300, season: 2, episode: null, createdMs: NOW - 3 * D }, NOW);
  const none = s.discoverFriendSignals(V, NOW - 30 * D, 100);
  check("no follows: nothing", none.logs.length === 0 && none.favorites.length === 0, none);
  s.setTvlogRowFollows(V, [F1, F2]);
  const sig = s.discoverFriendSignals(V, NOW - 30 * D, 100);
  const tag = (d: string) => (d === F1 ? "f1" : "f2");
  const logKey = sig.logs.map((r) => `${r.tmdbId}:${tag(r.did)}`).sort().join();
  check("logs: followed people in the window, one row per show and person", logKey === "300:f1,300:f2", sig.logs);
  check("…with that person's latest log", sig.logs.find((r) => r.tmdbId === 300 && r.did === F1)?.atMs === NOW - D);
  check("…a stranger's log is not there", !sig.logs.some((r) => r.tmdbId === 302));
  const favKey = sig.favorites.map((r) => `${r.tmdbId}:${tag(r.did)}:${r.show ? "show" : "part"}`).sort().join();
  check(
    "favorites: the feed's and the repo index's, show or part; never a space; a Watchlist add is not one",
    favKey === "300:f1:part,303:f2:show,305:f2:show",
    sig.favorites,
  );

  // The acceptance case: the viewer follows one person who just watched
  // show X (244447) and hasn't watched it themself. (a) While X is one of
  // the cards on the home's Activity row (built here from the same query
  // and collapse as friendsRowFor, same limit), it is not in Discover.
  // (b) Once newer activity has pushed it off the row, while still in the
  // 30-day window, it is the first Discover pick, with that person on it.
  const X = 244447;
  const W = "did:plc:watcher";
  const OWNER = "did:plc:owner";
  s.upsertAccount({ did: W, handle: "w.test", pds: "https://pds.test", routing: "public", diarySpace: null, watchlistSpace: null });
  s.applyUpsert(W, WATCH, "3x1", "cx1", "repo", { tmdbId: "1399", mediaType: "tv", season: 1, episode: 1, watchedAt: "2026-11-01T00:00:00Z" });
  s.setTvlogRowFollows(W, [OWNER]);
  const ownerLog = (rkey: string, tmdbId: number, createdMs: number) =>
    s.networkUpsert(OWNER, { rkey, note: null, tmdbId, season: 1, episode: 1, watchedMs: createdMs, watchedAtPrecision: null, createdMs }, NOW, 100);
  ownerLog("o1", X, NOW - 3 * HOUR);
  ownerLog("o2", 1399, NOW - 4 * HOUR);
  for (const [i, id] of [133342, 204284, 60625].entries()) {
    s.networkEventUpsert(OWNER, "at.stim.tv.favorite", { rkey: `of${i}`, kind: "favorite", tmdbId: id, season: null, episode: null, createdMs: NOW - 2 * D }, NOW);
  }
  const activityCards = (): ActivityCard[] => {
    const logs = collapseFriendsItems(s.friendsCandidates(W, NOW - RETENTION_MS, 500), FRIENDS_MAX).map((i) => ({ kind: "log" as const, tmdbId: i.tmdbId, createdMs: i.createdMs }));
    const favs = collapseEvents(s.friendsEvents(W, NOW - RETENTION_MS, 200).filter((e) => e.kind === "favorite"))
      .slice(0, FRIENDS_MAX)
      .map((e) => ({ kind: "favorite" as const, subject: { tmdbId: e.subjects[0].tmdbId }, createdMs: e.createdMs }));
    return [...logs, ...favs].sort((a, b) => b.createdMs - a.createdMs).slice(0, FRIENDS_MAX);
  };
  const rowFor = (activity: number[]) => {
    const wsig = s.discoverFriendSignals(W, NOW - RETENTION_MS, 1000);
    const viewer = s.discoverViewer(W, 40);
    const exclude = new Set([...viewer.logged, ...viewer.watchlist, ...viewer.listed]);
    const gone = new Set([...s.discoverDismissed(W), ...activity]);
    const watchers = watchersByShow(wsig.logs, wsig.favorites);
    const asItem = (id: number, source: DiscoverItem["source"]): DiscoverItem => ({
      tmdbId: id,
      title: `Show ${id}`,
      year: null,
      posterUrl: `https://image.tmdb.org/t/p/w342/p${id}.jpg`,
      source,
      people: (watchers.get(id) ?? []).slice(0, MAX_AVATARS).map((d) => ({ avatar: null, name: d === OWNER ? "Owner" : null })),
    });
    const seed = dailySeed(W, dayKey(NOW));
    const picks = scoreFriendShows(wsig.logs, wsig.favorites, seed).filter((f) => !exclude.has(f.tmdbId) && !gone.has(f.tmdbId));
    const sprinkle = pickSprinkle(
      wsig.favorites.filter((f) => f.show && !exclude.has(f.tmdbId) && !gone.has(f.tmdbId)).map((f) => f.tmdbId),
      W,
      dayKey(NOW),
    );
    return composeDiscover({
      friends: picks.map((f) => asItem(f.tmdbId, "friends")),
      sprinkle: sprinkle.map((id) => asItem(id, "favorite")),
      season: [],
      similar: [],
      trending: deriveTrendingTv(page(Array.from({ length: 30 }, (_, i) => tv(500 + i)))),
      exclude,
      dismissed: gone,
      seed,
    });
  };
  const cardsA = activityRowShows(activityCards());
  check("acceptance (a): X is a card on the Activity row", cardsA.includes(X), cardsA);
  const rowA = rowFor(cardsA);
  check("…so it is not in Discover", !rowA.some((r) => r.tmdbId === X), rowA.slice(0, 5).map((r) => r.tmdbId));
  check("…nor is any other show on the Activity row", !rowA.some((r) => cardsA.includes(r.tmdbId)));
  // Ten newer logs of other shows (each its own card) push X off the row.
  for (let i = 0; i < FRIENDS_MAX; i++) ownerLog(`o3${i}`, 800 + i, NOW - 2 * HOUR + i * 60_000);
  const cardsB = activityRowShows(activityCards());
  check("acceptance (b): X is no longer on the Activity row", !cardsB.includes(X), cardsB);
  const rowB = rowFor(cardsB);
  check("…and is the first Discover pick, still in the 30-day window", rowB[0]?.tmdbId === X && rowB[0].source === "friends", rowB.slice(0, 5).map((r) => r.tmdbId));
  check("…with the person who watched it on it", rowB[0]?.people.length === 1 && rowB[0].people[0].name === "Owner", rowB[0]?.people);
  check("…a show the friend already watched is not there", !rowB.some((r) => r.tmdbId === 1399));
  s.dismissDiscover(W, X, NOW);
  check("…and once dismissed, it is gone", !rowFor(cardsB).some((r) => r.tmdbId === X));
  s.close();
}

console.log("press and hold for the menu: the gesture and the row's source");
{
  // A fake clock for the tracker's timer.
  let t = 0;
  let pending: { at: number; fn: () => void } | null = null;
  const timers = {
    set: (fn: () => void, ms: number) => (pending = { at: t + ms, fn }),
    clear: (h: unknown) => {
      if (pending === h) pending = null;
    },
  };
  const advance = (ms: number) => {
    t += ms;
    if (pending && pending.at <= t) {
      const p = pending;
      pending = null;
      p.fn();
    }
  };
  let holds = 0;
  const h = createHoldTracker(() => holds++, timers);

  h.down(10, 10, "touch", 0);
  advance(HOLD_MS - 1);
  check("not yet a hold just before HOLD_MS", holds === 0 && h.pending());
  advance(1);
  check(`a still touch for ${HOLD_MS} ms is a hold`, holds === 1);
  check("…and the click that ends it is swallowed", h.up() === true);

  holds = 0;
  h.down(10, 10, "touch", 0);
  advance(100);
  check("a quick tap is not a hold, and its click goes through (opens the show)", h.up() === false && holds === 0);
  advance(HOLD_MS);
  check("…no hold fires later", holds === 0);

  h.down(10, 10, "touch", 0);
  h.move(10 + MOVE_SLOP_PX, 10);
  advance(HOLD_MS);
  check(`moving ${MOVE_SLOP_PX} px still holds`, holds === 1);
  h.up();
  holds = 0;
  h.down(10, 10, "touch", 0);
  h.move(10 + MOVE_SLOP_PX + 1, 10);
  advance(HOLD_MS);
  check("a horizontal drag past the slop (scrolling the row) never holds", holds === 0 && h.up() === false);
  h.down(10, 10, "touch", 0);
  h.move(10, 10 + MOVE_SLOP_PX + 1);
  advance(HOLD_MS);
  check("…nor a vertical one", holds === 0);
  h.up();
  h.down(10, 10, "touch", 0);
  advance(200);
  h.cancel(); // pointercancel: the browser took the touch for its scroll
  advance(HOLD_MS);
  check("pointercancel abandons the hold", holds === 0 && h.up() === false);
  h.down(10, 10, "mouse", 2);
  advance(HOLD_MS);
  check("a mouse's right button is not a hold (right-click has its own path)", holds === 0 && !h.pending());
  h.down(10, 10, "mouse", 0);
  advance(HOLD_MS);
  check("a left mouse press held still is a hold", holds === 1);
  h.up();
  check("menu keys: ContextMenu and Shift+F10 only", isMenuKey({ key: "ContextMenu", shiftKey: false }) && isMenuKey({ key: "F10", shiftKey: true }) && !isMenuKey({ key: "F10", shiftKey: false }) && !isMenuKey({ key: "Enter", shiftKey: false }));

  // The row and the shared hold menu it opens (src/components/HoldMenu.tsx).
  const row =
    fs.readFileSync(new URL("../src/components/DiscoverRow.tsx", import.meta.url), "utf8") +
    fs.readFileSync(new URL("../src/components/HoldMenu.tsx", import.meta.url), "utf8");
  const code = row.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  check("no control on the posters: no always-visible x (the close icon is only in the menu)", (code.match(/<CloseIcon/g) ?? []).length === 1 && /function PosterMenu[\s\S]*<CloseIcon/.test(code));
  check("the menu: watchlist toggle first, 'Not interested' last", /Add to watchlist/.test(code) && /On watchlist/.test(code) && code.indexOf("Add to watchlist") < code.indexOf("Not interested"));
  check("…a real menu of menuitems, opened from a hold, right-click, the menu key, or a hidden button", /role="menu"/.test(code) && (code.match(/type="button" role="menuitem"/g) ?? []).length === 2 && /onContextMenu/.test(code) && /isMenuKey\(e\)/.test(code) && /className="sr-only"/.test(code));
  check("…the same APIs as before: /api/watchlist and /api/discover/dismiss", /\/api\/watchlist/.test(code) && /\/api\/discover\/dismiss/.test(code));
  check("dismissed by Escape, a tap outside, any scroll", /"Escape"/.test(code) && /bg-black\/60" onClick=\{onClose\}/.test(code) && /addEventListener\("scroll"/.test(code));
  check("iOS callout, selection and image drag suppressed", /\[-webkit-touch-callout:none\]/.test(code) && /select-none/.test(code) && /\[-webkit-user-drag:none\]/.test(code) && /draggable: false/.test(code));
  check("contextmenu prevented", /onContextMenu: \(e\) => \{\s*e\.preventDefault\(\)/.test(code));
  check("pointercancel handled; the row's native scroll left alone", /onPointerCancel/.test(code) && !/touch-action|touch-none|onTouch(Start|Move)/.test(code) && !/onPointer(Down|Move): \(e\) => \{[^}]*preventDefault/.test(code));
  check("the press that opens the menu opens nothing", (code.match(/swallowNextClick\(\)/g) ?? []).length >= 2);
  const hap = fs.readFileSync(new URL("../src/lib/client/haptic.ts", import.meta.url), "utf8");
  check("haptic: vibrate where it exists, else a hidden native switch toggled through its label", /navigator\.vibrate\(10\)/.test(hap) && /setAttribute\("switch", ""\)/.test(hap) && /l\.click\(\)/.test(hap));
  check("…never visible, focusable or announced, never throws", /tabIndex = -1/.test(hap) && (hap.match(/aria-hidden/g) ?? []).length >= 2 && /opacity:0;pointer-events:none/.test(hap) && /try \{[\s\S]*\} catch/.test(hap));
  check("…played when the hold opens the menu; its click is never swallowed", /if \(HAPTIC_AT === "open"\) haptic\(\)/.test(code) && /\[data-haptic\]/.test(code));
  const poster = fs.readFileSync(new URL("../src/components/PosterRow.tsx", import.meta.url), "utf8");
  check("the row passes draggable=false to the poster image", /draggable=\{item\.linkProps\?\.draggable === false/.test(poster));
}

fs.rmSync(tmp, { recursive: true, force: true });
if (failures) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall discover checks passed");
