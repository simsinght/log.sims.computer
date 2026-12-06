/**
 * Offline check for the home Watching grid's selection rule — no network, no
 * accounts. Runs the EXACT pure functions the grid uses
 * (src/lib/watchingRank.ts) with a stubbed next-episode lookup, and the
 * index query that feeds them (store.lastDatedTvWatchesSince) on an
 * in-memory database. Run: node scripts/watching-check.ts (Node >= 22.18).
 * Exits non-zero on any failed check.
 */
import { WATCH } from "../src/lib/appview/derive.ts";
import { openStore } from "../src/lib/appview/store.ts";
import {
  WATCHING_FIRST_WAVE,
  WATCHING_MAX_CARDS,
  WATCHING_MAX_NEXT_LOOKUPS,
  WATCHING_STALE_DAYS,
  lastDatedTvWatches,
  pickWatchingCards,
  recentInProgress,
  watchingCutoffMs,
} from "../src/lib/watchingRank.ts";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-06T12:00:00Z");
const ago = (days: number, hours = 0) => new Date(NOW - days * DAY - hours * 3_600_000).toISOString();
const IMPORT_ADDED_AT = "2026-12-01T00:00:00Z"; // a Trakt import: every item the same

type Item = { tmdbId: number; addedAt: string };
const item = (tmdbId: number, addedAt = IMPORT_ADDED_AT): Item => ({ tmdbId, addedAt });
const ids = (xs: { tmdbId: number }[]) => xs.map((x) => x.tmdbId).join(",");

// A stubbed next-episode lookup: counts calls; shows in `caughtUp` have no next.
function stubLookup(caughtUp: Set<number> = new Set()) {
  const calls: number[] = [];
  const lookup = async (i: Item) => {
    calls.push(i.tmdbId);
    return caughtUp.has(i.tmdbId) ? null : { tmdbId: i.tmdbId };
  };
  return { calls, lookup };
}

console.log("constants");
check("cap of 8 cards", WATCHING_MAX_CARDS === 8);
check("180-day staleness cutoff", WATCHING_STALE_DAYS === 180);
check(
  "lookups: 10 up front, at most 16",
  WATCHING_FIRST_WAVE === 10 && WATCHING_MAX_NEXT_LOOKUPS === 16,
);

console.log("index: lastDatedTvWatchesSince");
{
  const s = openStore(":memory:");
  const A = "did:plc:alice";
  let n = 0;
  // rkeys in write order (as an import / log would get them).
  const w = (v: Record<string, unknown>, did = A) => {
    const rkey = `3k${String(n++).padStart(4, "0")}`;
    s.applyUpsert(did, WATCH, rkey, `c-${rkey}`, "repo", { mediaType: "tv", ...v });
  };
  // Show 20 watched 3 days ago, then a 60-episode binge of show 10 logged
  // after it (more than the old 50-log window), then show 30's last watch
  // (10 days ago) written last but backdated.
  w({ tmdbId: "20", season: 1, episode: 4, watchedAt: ago(3) });
  for (let e = 1; e <= 60; e++) w({ tmdbId: "10", season: 1, episode: e, watchedAt: ago(1, 60 - e) });
  w({ tmdbId: "30", season: 2, episode: 1, watchedAt: ago(10) });
  // 179 vs 181 days.
  w({ tmdbId: "40", season: 1, episode: 1, watchedAt: ago(179) });
  w({ tmdbId: "50", season: 1, episode: 1, watchedAt: ago(181) });
  // Undated only; undated now + dated long ago; coarse (month/year) recent;
  // day precision counts.
  w({ tmdbId: "60", season: 1, episode: 1 });
  w({ tmdbId: "70", season: 1, episode: 1, watchedAt: ago(400) });
  w({ tmdbId: "70", season: 1, episode: 2 });
  w({ tmdbId: "80", season: 1, episode: 1, watchedAt: ago(5), watchedAtPrecision: "month" });
  w({ tmdbId: "81", season: 1, episode: 1, watchedAt: ago(5), watchedAtPrecision: "year" });
  w({ tmdbId: "82", season: 1, episode: 1, watchedAt: ago(6), watchedAtPrecision: "day" });
  // An unknown precision reads as exact (watchDate.ts), so it counts.
  w({ tmdbId: "83", season: 1, episode: 1, watchedAt: ago(7), watchedAtPrecision: "decade" });
  // A movie with a recent date and another account's show: not counted.
  s.applyUpsert(A, WATCH, "3m0001", "c-m", "repo", { mediaType: "movie", tmdbId: "603", watchedAt: ago(1) });
  w({ tmdbId: "90", season: 1, episode: 1, watchedAt: ago(1) }, "did:plc:bob");

  const rows = s.lastDatedTvWatchesSince(A, watchingCutoffMs(NOW));
  const got = rows.map((r) => r.tmdbId).join(",");
  check("ranked by true last watch, beyond a 60-log binge", got === "10,20,82,83,30,40", got);
  check(
    "last watch is the binge's newest",
    rows[0]?.lastMs === Date.parse(ago(1)),
    rows[0],
  );
  const map = new Map(rows.map((r) => [Number(r.tmdbId), r.lastMs]));
  const items = [10, 20, 30, 40, 50, 60, 70, 80, 81, 82, 100].map((id) =>
    // Show 100: in progress, newest addedAt, never logged — no filler.
    item(id, id === 100 ? "2026-12-05T00:00:00Z" : IMPORT_ADDED_AT),
  );
  const recent = recentInProgress(items, map, NOW);
  check(
    "in-progress shows: recent only, no addedAt filler, no undated/coarse",
    ids(recent) === "10,20,82,30,40",
    ids(recent),
  );
  s.close();
}

console.log("PDS: lastDatedTvWatches (diary record values)");
{
  const values: Record<string, unknown>[] = [
    // A binge of 60 episodes: every one counts toward show 10 only.
    ...Array.from({ length: 60 }, (_, i) => ({ mediaType: "tv", tmdbId: "10", watchedAt: ago(1, i) })),
    { mediaType: "tv", tmdbId: "20", watchedAt: ago(3) },
    { mediaType: "tv", tmdbId: 20, watchedAt: ago(30) },
    { mediaType: "tv", tmdbId: "60" },
    { mediaType: "tv", tmdbId: "61", watchedAt: "" },
    { mediaType: "tv", tmdbId: "62", watchedAt: "not a date" },
    { mediaType: "tv", tmdbId: "80", watchedAt: ago(2), watchedAtPrecision: "month" },
    { mediaType: "tv", tmdbId: "82", watchedAt: ago(2), watchedAtPrecision: "day" },
    { mediaType: "movie", tmdbId: "603", watchedAt: ago(1) },
  ];
  const map = lastDatedTvWatches(values);
  check("one entry per dated TV show", [...map.keys()].sort().join(",") === "10,20,82", [...map.keys()]);
  check("newest dated watch wins", map.get(20) === Date.parse(ago(3)) && map.get(10) === Date.parse(ago(1)));
  const recent = recentInProgress([item(60), item(20), item(10), item(82)], map, NOW);
  check("binge doesn't hide the others", ids(recent) === "10,82,20", ids(recent));
}

console.log("cutoff edge");
{
  const cutoff = watchingCutoffMs(NOW);
  const map = new Map([[1, cutoff], [2, cutoff - 1]]);
  check("exactly 180 days counts, a moment older doesn't", ids(recentInProgress([item(1), item(2)], map, NOW)) === "1");
  check("no watches at all: nothing", recentInProgress([item(1)], new Map(), NOW).length === 0);
}

// N recent shows, show i watched i hours ago (so ids are already in rank order).
const recentShows = (n: number) => {
  const map = new Map<number, number>();
  const items: Item[] = [];
  for (let i = 1; i <= n; i++) {
    map.set(i, NOW - i * 3_600_000);
    items.push(item(i));
  }
  return recentInProgress(items.reverse(), map, NOW);
};

console.log("cards: cap and lookup bound (stubbed TMDB)");
{
  const { calls, lookup } = stubLookup();
  const cards = await pickWatchingCards(recentShows(30), lookup);
  check("cap of 8 cards, most recent first", ids(cards) === "1,2,3,4,5,6,7,8", ids(cards));
  check("only the first wave looked up when it fills the grid", calls.length === WATCHING_FIRST_WAVE, calls.length);
}
{
  // Four caught-up shows among the first ten: the second wave fills in.
  const { calls, lookup } = stubLookup(new Set([1, 3, 5, 7]));
  const cards = await pickWatchingCards(recentShows(30), lookup);
  check(
    "caught-up shows don't shorten the list when more candidates exist",
    ids(cards) === "2,4,6,8,9,10,11,12",
    ids(cards),
  );
  check("lookups stop at 16", calls.length === WATCHING_MAX_NEXT_LOOKUPS, calls.length);
}
{
  const { calls, lookup } = stubLookup(new Set(Array.from({ length: 30 }, (_, i) => i + 1)));
  const cards = await pickWatchingCards(recentShows(30), lookup);
  check("all caught up: no cards, still at most 16 lookups", cards.length === 0 && calls.length === 16, calls.length);
}
{
  const { calls, lookup } = stubLookup(new Set([2]));
  const cards = await pickWatchingCards(recentShows(5), lookup);
  check("fewer recent shows than the cap: each looked up once", ids(cards) === "1,3,4,5" && calls.length === 5, { cards, calls });
}
{
  // 500 in-progress shows from an import, only 3 watched lately.
  const items = Array.from({ length: 500 }, (_, i) => item(i + 1));
  const map = new Map([[7, NOW - DAY], [300, NOW - 2 * DAY], [499, NOW - 3 * DAY]]);
  const { calls, lookup } = stubLookup();
  const cards = await pickWatchingCards(recentInProgress(items, map, NOW), lookup);
  check("big import: lookups only for recent shows", ids(cards) === "7,300,499" && calls.length === 3, calls);
}

if (failures > 0) {
  console.log(`\n${failures} check(s) FAILED`);
  process.exit(1);
}
console.log("\nall checks passed");
