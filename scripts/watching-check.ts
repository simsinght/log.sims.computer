/**
 * Offline check for the home Watching grid's selection rule — no network, no
 * accounts. Runs the EXACT pure functions the grid uses
 * (src/lib/watchingRank.ts) with a stubbed next-episode lookup, and the
 * index query that feeds them (store.lastDatedTvWatchesSince) on an
 * in-memory database. Run: node scripts/watching-check.ts (Node >= 22.18).
 * Exits non-zero on any failed check.
 */
import "./app-loader.ts";
import { WATCH } from "../src/lib/appview/derive.ts";
import { pickNextEpisode } from "../src/lib/nextEpisode.ts";
import { openStore } from "../src/lib/appview/store.ts";
import {
  WATCHING_FIRST_WAVE,
  WATCHING_MAX_CARDS,
  WATCHING_MAX_NEXT_LOOKUPS,
  WATCHING_STALE_DAYS,
  NEXT_UP_WATCHING_FIRST,
  UPCOMING_HIGHEST,
  WATCHLIST_ADD_DAYS,
  WATCHLIST_ADD_MAX,
  arrangeNextUp,
  placeUpcoming,
  lastDatedTvWatches,
  NEXT_UP_FLOOR,
  floorPool,
  nextUpCandidates,
  pickNextUpCards,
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

console.log("Next up: the floor of four (shows started long ago)");
{
  // In-progress items: watched episodes or not, last watches far past 180 d.
  type P = { tmdbId: number; watchedEpisodes: unknown[] };
  const p = (tmdbId: number, watched = true): P => ({ tmdbId, watchedEpisodes: watched ? [{}] : [] });
  const old = new Map<number, number>([
    [101, NOW - 400 * DAY],
    [102, NOW - 250 * DAY],
    [103, NOW - 900 * DAY],
    [104, NOW - 300 * DAY],
  ]);
  const items = [p(101), p(102), p(103), p(104), p(105), p(106, false)];
  const pool = floorPool(items, old, new Set());
  check("pool: started shows only, most recently watched first, undated last", ids(pool) === "102,104,101,103,105", ids(pool));
  check("pool: skips shows already considered", ids(floorPool(items, old, new Set([102, 104]))) === "101,103,105");
  check("floor is 4", NEXT_UP_FLOOR === 4);

  const run = async (natural: number[], caughtUp: number[] = [], poolItems = items, taken = natural) => {
    const { calls, lookup } = stubLookup(new Set(caughtUp));
    let poolAsked = 0;
    const cards = await pickNextUpCards(
      natural.map((id) => ({ item: item(id), group: "watching" as const })),
      (c) => lookup(c.item),
      () => {
        poolAsked++;
        return floorPool(poolItems, old, new Set(taken));
      },
      (x: P) => lookup(item(x.tmdbId)),
    );
    return { cards, calls, poolAsked };
  };
  {
    const r = await run([]);
    check("0 natural: four from the pool, newest first", ids(r.cards) === "102,104,101,103" && r.calls.length === 4, { cards: ids(r.cards), calls: r.calls });
  }
  {
    const r = await run([1]);
    check("1 natural: it stays first, three from the pool", ids(r.cards) === "1,102,104,101" && r.calls.length === 4, ids(r.cards));
  }
  {
    const r = await run([1, 2]);
    check("2 natural: two from the pool", ids(r.cards) === "1,2,102,104" && r.calls.length === 4, ids(r.cards));
  }
  {
    const r = await run([1, 2, 3]);
    check("3 natural: one from the pool", ids(r.cards) === "1,2,3,102" && r.calls.length === 4, ids(r.cards));
  }
  {
    const r = await run([1, 2, 3, 4]);
    check("4 natural: the pool is not even asked", ids(r.cards) === "1,2,3,4" && r.poolAsked === 0 && r.calls.length === 4);
  }
  {
    const r = await run([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    check("a full grid: still the cap, same order", ids(r.cards) === "1,2,3,4,5,6,7,8" && r.poolAsked === 0);
  }
  {
    const r = await run([1], [], [p(106, false)]);
    check("none available (nothing started): the natural card alone", ids(r.cards) === "1" && r.calls.length === 1, ids(r.cards));
  }
  {
    // 102 is already a natural card: not repeated, the next one fills in.
    const r = await run([102], [], items, [102]);
    check("a show already listed is skipped", ids(r.cards) === "102,104,101,103" && r.calls.filter((c) => c === 102).length === 1, ids(r.cards));
  }
  {
    // Natural candidate 1 caught up (no card); pool show 102 caught up too.
    const r = await run([1, 2], [1, 102]);
    check("caught-up shows don't count; the next pool show is tried", ids(r.cards) === "2,104,101,103" && r.calls.join() === "1,2,102,104,101,103", r.calls);
  }
  {
    // Sixteen natural candidates all caught up: the lookup ceiling holds.
    const many = Array.from({ length: 16 }, (_, i) => i + 1);
    const r = await run(many, many);
    check("the floor never goes past 16 lookups in all", r.cards.length === 0 && r.calls.length === WATCHING_MAX_NEXT_LOOKUPS, r.calls.length);
  }
}

console.log("Next up: recent watchlist adds");
{
  const records = await import("../src/lib/atproto/records.ts");
  const ms = (iso: string) => Date.parse(iso);
  const li = (tmdbId: number, listType: string, addedAt: string, eps: [number, number][] = []) => ({
    value: {
      identifiers: { tmdbId: String(tmdbId) },
      creativeWorkType: "tv_show",
      listType,
      title: `Show ${tmdbId}`,
      addedAt,
      ...(eps.length ? { watchedEpisodes: eps.map(([s, e]) => ({ seasonNumber: s, episodeNumber: e })) } : {}),
    },
  });
  const EDGE = 105248;
  const s1: [number, number][] = Array.from({ length: 10 }, (_, i) => [1, i + 1]);
  const raw = [
    li(1, "currently_watching_tv_shows", ago(100), [[1, 1]]), // logged 2 days ago: fresh
    li(2, "currently_watching_tv_shows", ago(100), [[1, 1]]), // logged 40 days ago: older
    li(EDGE, "tv_show_watchlist", ago(0, 2), s1), // S1 seen long ago, added today
    li(10, "tv_show_watchlist", ago(1)), // never watched, added yesterday
    li(11, "tv_show_watchlist", ago(3)),
    li(12, "tv_show_watchlist", ago(5)),
    li(13, "tv_show_watchlist", ago(WATCHLIST_ADD_DAYS + 1)), // too old
    li(14, "tv_show_watchlist", "not a date"),
    li(15, "watched_tv_shows", ago(0)), // not the watchlist
    li(16, "tv_show_watchlist", ago(2), [[1, 1]]), // also logged 1 day ago: a fresh (1)
  ];
  const adds = records.toRecentWatchlistAdds(raw, NOW - WATCHLIST_ADD_DAYS * DAY);
  check("adds: the watchlist only, within the window, parseable addedAt", ids(adds.sort((a, b) => a.tmdbId - b.tmdbId)) === `10,11,12,16,${EDGE}`, ids(adds));
  const last = new Map<number, number>([
    [1, NOW - 2 * DAY],
    [2, NOW - 40 * DAY],
    [16, NOW - 1 * DAY],
  ]); // Edgerunners' S1 was 300 days ago: past the 180-day cut, so not here
  const inProgress = records.toCurrentlyWatching(raw);
  const recent = recentInProgress(inProgress, last, NOW);
  check("Edgerunners is not 'in progress lately' (its last watch is past 180 days): why it was missing", !recent.some((r) => r.tmdbId === EDGE) && inProgress.some((r) => r.tmdbId === EDGE));
  const order = nextUpCandidates(recent, last, adds, NOW);
  const tag = { watching: "", bumped: "b", add: "w" } as const;
  const o = order.map((c) => `${c.item.tmdbId}${tag[c.group]}`).join(",");
  check(
    `order: the ${NEXT_UP_WATCHING_FIRST} most recently watched, then the newest adds (up to ${WATCHLIST_ADD_MAX} cards, two spare looked up), then the rest`,
    NEXT_UP_WATCHING_FIRST === 3 && WATCHLIST_ADD_MAX === 4 && o === `16,1,2,${EDGE}w,10w,11w,12w`,
    o,
  );
  check("a show logged since it was added is being watched, not an add (16)", order.find((c) => c.item.tmdbId === 16)?.group === "watching");
  const older = nextUpCandidates(recent, last, [{ ...adds.find((a) => a.tmdbId === 10)!, tmdbId: 2 }], NOW);
  check("an add of a show logged before it was added is an add, once", older.map((c) => `${c.item.tmdbId}${tag[c.group]}`).join() === "16,1,2w", older.map((c) => c.item.tmdbId));
  check("future-dated adds are ignored", nextUpCandidates<{ tmdbId: number }>([], new Map(), [{ ...adds[0], addedMs: NOW + 3 * DAY }], NOW).length === 0);
  // The cards: S2E1 for Edgerunners (S1 all seen), S1E1 for a never-watched add.
  const season = (n: number, count: number) => ({ seasonNumber: n, episodes: Array.from({ length: count }, (_, i) => ({ episodeNumber: i + 1, name: `E${i + 1}`, airDate: "2025-01-01" })) });
  const edge = adds.find((a) => a.tmdbId === EDGE)!;
  const nextEdge = pickNextEpisode(edge.watchedEpisodes, [season(1, 10), season(2, 6)], "2026-12-06");
  check("Edgerunners → S2E1", nextEdge?.seasonNumber === 2 && nextEdge.episodeNumber === 1, nextEdge);
  const scratch = pickNextEpisode([{ seasonNumber: 1, episodeNumber: 0 }], [season(1, 8)], "2026-12-06");
  check("a never-watched add → S1E1 (the scratch start computeNext uses)", scratch?.seasonNumber === 1 && scratch.episodeNumber === 1, scratch);
  const unaired = pickNextEpisode([{ seasonNumber: 1, episodeNumber: 0 }], [{ seasonNumber: 1, episodes: [{ episodeNumber: 1, name: "E1", airDate: "2027-03-01" }] }], "2026-12-06");
  check("…but not one that hasn't aired (no card)", unaired === null);
  check("addedMs parsed", edge.addedMs === ms(ago(0, 2)));
}

console.log("Next up: the three watching slots reach past caught-up recent shows (the owner's Dec 28 home)");
{
  // Seven shows watched in the last 180 days, only Peep Show with an aired
  // next episode; Lain and The Bear started long ago with episodes to
  // watch; two recent adds, Common Side Effects upcoming, Fool Night S1E1.
  type K = { id: string; up?: boolean };
  const cards: Record<string, K | null> = {
    peep: { id: "peep" }, edge: null, hunt: null, body: null, adults: null, studio: null, beef: null,
    cse: { id: "cse", up: true }, fool: { id: "fool" },
    lain: { id: "lain" }, bear: { id: "bear" }, old1: null, old2: { id: "old2" },
  };
  const calls: string[] = [];
  const look = async (id: string) => {
    calls.push(id);
    return cards[id];
  };
  const cand = (id: string, group: "watching" | "add") => ({ item: id, group });
  const got = await pickNextUpCards(
    [cand("peep", "watching"), cand("edge", "watching"), cand("hunt", "watching"), cand("cse", "add"), cand("fool", "add"),
      cand("body", "watching"), cand("adults", "watching"), cand("studio", "watching"), cand("beef", "watching")],
    (c) => look(c.item),
    () => ["lain", "bear", "old1", "old2"],
    (id) => look(id),
    (c) => !!c.up,
    // Days ago of the last action: watches, adds (CSE 0.6 d, Fool Night 8.7 d).
    (c) => -({ peep: 4.5, edge: 12, hunt: 17, body: 21, adults: 31, studio: 57, beef: 135, cse: 0.6, fool: 8.7 } as Record<string, number>)[c.item],
    (id) => -({ lain: 315, bear: 500, old1: 600, old2: 700 } as Record<string, number>)[id],
  );
  const o = got.map((c) => c.id + (c.up ? "*" : "")).join(",");
  check(
    "the owner's case: the two most recently watched first, then by last action (adds by add date); The Bear (Aug 2025) last; 5 cards",
    o === "peep,lain,cse*,fool,bear",
    o,
  );
  check("…within the lookup ceiling", calls.length <= WATCHING_MAX_NEXT_LOOKUPS, calls.length);
  const two = await pickNextUpCards([cand("peep", "watching"), cand("fool", "add")], (c) => look(c.item), () => ["lain"], (id) => look(id), (c) => !!c.up);
  check("fewer started shows than three: as many as there are, then the adds (no padding by adds)", two.map((c) => c.id).join() === "peep,lain,fool", two.map((c) => c.id));
  const floor = await pickNextUpCards([cand("fool", "add")], (c) => look(c.item), () => ["lain", "bear", "old2"], (id) => look(id), (c) => !!c.up);
  check("the floor of four still holds: watching cards first, then the add", floor.map((c) => c.id).join() === "lain,bear,old2,fool", floor.map((c) => c.id));
}

console.log("Next up: places (arrangeNextUp, placeUpcoming)");
{
  type C = { id: string; up?: boolean };
  const w = (id: string) => ({ group: "watching" as const, card: { id } });
  const a = (id: string, up = false) => ({ group: "add" as const, card: { id, up } });
  const b = (id: string, up = false) => ({ group: "bumped" as const, card: { id, up } });
  const order = (cs: C[]) => cs.map((c) => c.id + (c.up ? "*" : "")).join(",");
  const place = (found: { group: "watching" | "add" | "bumped"; card: C }[]) =>
    placeUpcoming(arrangeNextUp(found), (c) => !!c.up).slice(0, WATCHING_MAX_CARDS);
  check(
    "two watched first, then bumped, then the rest (at most 4 adds; equal recency keeps watched before adds); cap 8",
    order(place([w("w1"), w("w2"), w("w3"), b("b1"), a("a1"), a("a2"), a("a3"), a("a4"), a("a5"), w("w4"), w("w5")])) === "w1,w2,b1,w3,w4,w5,a1,a2",
  );
  const at = (f: { group: "watching" | "add" | "bumped"; card: C }, t: number) => ({ ...f, at: t });
  check(
    "from place 3, by last action: a fresh add before an older third watched show",
    order(place([at(w("w1"), 10), at(w("w2"), 9), at(w("w3"), 3), at(a("cse", true), 11), at(w("w4"), 2)])) === "w1,w2,cse*,w3,w4",
  );
  check(
    "a bumped show sits right after the first two, even an old bump before fresh adds",
    order(place([at(w("w1"), 10), at(w("w2"), 9), at(w("w3"), 8), at(b("old"), 1), at(a("new"), 12)])) === "w1,w2,old,new,w3",
  );
  const { finishNextUp } = await import("../src/lib/watchingRank.ts");
  const capped = finishNextUp(
    [at(w("w1"), 100), at(w("w2"), 99), at(w("w3"), 1), ...[1, 2, 3].map((n) => at(b(`b${n}`), 50 - n)), ...[1, 2, 3, 4].map((n) => at(a(`a${n}`), 90 - n))],
    (c: C) => !!c.up,
  );
  check("cap of 8 never cuts the third guaranteed watching card (oldest): it takes the last place", order(capped) === "w1,w2,b1,b2,b3,a1,a2,w3", order(capped));
  check(
    "fewer than two watching shows: the one there is, then the rest by recency",
    order(place([at(w("w1"), 5), at(a("a1"), 9), at(a("a2"), 7)])) === "w1,a1,a2" && order(place([at(a("a1"), 9), at(a("a2"), 7)])) === "a1,a2",
  );
  check("bumped shows don't count against the 4 adds", order(place([b("b1"), b("b2"), a("a1"), a("a2"), a("a3"), a("a4")])) === "b1,b2,a1,a2,a3,a4");
  check(`an upcoming card is never above place ${UPCOMING_HIGHEST}: watchable cards move up past it`, UPCOMING_HIGHEST === 3 && order(place([w("w1"), a("u", true), a("a1"), a("a2")])) === "w1,a1,u*,a2");
  check("…a bumped upcoming show too", order(place([b("u", true), a("a1"), a("a2")])) === "a1,a2,u*");
  check("…two upcoming in a row wait together", order(place([a("u1", true), a("u2", true), w("w1"), a("a1")])) === "w1,a1,u1*,u2*");
  check("…with too few watchable cards it sits as high as it must (no empty places)", order(place([a("u", true), a("a1")])) === "a1,u*" && order(place([a("u", true)])) === "u*");
  check("…never moved when it is already low enough", order(place([w("w1"), w("w2"), a("u", true)])) === "w1,w2,u*");
}

console.log("Next up: upcoming episodes (pickUpcomingEpisode, upcomingLabel)");
{
  const { pickUpcomingEpisode, upcomingLabel } = await import("../src/lib/nextEpisode.ts");
  const s1 = Array.from({ length: 8 }, (_, i) => ({ seasonNumber: 1, episodeNumber: i + 1 }));
  const listed = [{ seasonNumber: 2, episodes: [{ episodeNumber: 1, name: "Premiere", airDate: "2027-01-24" }, { episodeNumber: 2, name: "Two", airDate: "2027-01-31" }] }];
  const u = pickUpcomingEpisode(s1, listed, null);
  check("S1 watched, S2 listed with dates: S2E1 with its name and date", u?.seasonNumber === 2 && u.episodeNumber === 1 && u.name === "Premiere" && u.airDate === "2027-01-24", u);
  const v = pickUpcomingEpisode(s1, [], { season: 2, episode: 1, airDate: "2027-01-24" });
  check("S2 not listed yet: TMDB's next scheduled episode", v?.seasonNumber === 2 && v.episodeNumber === 1 && v.airDate === "2027-01-24", v);
  check("nothing scheduled: none (no card)", pickUpcomingEpisode(s1, [], null) === null);
  const scratch = pickUpcomingEpisode([{ seasonNumber: 1, episodeNumber: 0 }], [{ seasonNumber: 1, episodes: [{ episodeNumber: 1, name: "Pilot", airDate: "2027-03-01" }] }], null);
  check("a never-watched add whose S1 hasn't aired: S1E1", scratch?.seasonNumber === 1 && scratch.episodeNumber === 1, scratch);
  check("a scheduled episode already watched: none", pickUpcomingEpisode(s1, [], { season: 1, episode: 8, airDate: null }) === null);
  check("label: 'Upcoming · Jan 24'", upcomingLabel("2027-01-24", "2026-12-27") === "Upcoming · Jan 24", upcomingLabel("2027-01-24", "2026-12-27"));
  check("label far ahead in another year: with the year", upcomingLabel("2027-06-01", "2026-12-27") === "Upcoming · Jun 1, 2027");
  check("label with no date: 'Upcoming · date TBA'", upcomingLabel(null, "2026-12-27") === "Upcoming · date TBA");
}

// --- Popfeed-only accounts ---------------------------------------------------
// The home's real read (readers.watching -> watchingFrom, TMDB stubbed: every
// show two seasons of ten aired episodes) for accounts shaped like the five
// measured Popfeed-only ones (December 2026): no at.stim.tv record, their
// Popfeed shelves in the stored snapshot, their dated Popfeed logs in the
// index (pf_logs, ingested for every account). Index path and PDS path.
const PF = await (async () => {
  const R = await import("../src/lib/sources/read.ts");
  const readers = await import("../src/lib/appview/readers.ts");
  const { withPopfeed } = await import("../src/lib/appview/withSources.ts");
  const { applyPopfeedRecord } = await import("../src/lib/sources/popfeedIngest.ts");
  const { POPFEED_LOG } = await import("../src/lib/sources/popfeedNotes.ts");
  const { invalidateListItems } = await import("../src/lib/atproto/listItemCache.ts");
  const L = await import("../src/lib/lists.ts");
  const G = globalThis as Record<string, unknown>;
  const T = Date.now();
  const dayAgo = (d: number) => new Date(T - d * DAY).toISOString().slice(0, 10);
  globalThis.fetch = (async (input: string | URL) => {
    const p = new URL(String(input)).pathname.replace(/^\/3/, "");
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "content-type": "application/json" } });
    let m = /^\/tv\/(\d+)$/.exec(p);
    if (m) return json({ id: Number(m[1]), name: `Show ${m[1]}`, seasons: [1, 2].map((n) => ({ season_number: n, episode_count: 10, name: `Season ${n}` })) });
    m = /^\/tv\/(\d+)\/season\/(\d+)$/.exec(p);
    if (m) return json({ episodes: Array.from({ length: 10 }, (_, i) => ({ episode_number: i + 1, name: `E${i + 1}`, air_date: "2020-01-01" })) });
    return new Response("{}", { status: 404 });
  }) as typeof fetch;

  type Shelf = "cw" | "wl" | "ws";
  const LT: Record<Shelf, string> = { cw: "currently_watching_tv_shows", wl: "tv_show_watchlist", ws: "watched_tv_shows" };
  interface Profile {
    items: { id: number; shelf: Shelf; ticks?: [number, number][]; addedDaysAgo?: number }[];
    logs: { id: number; s: number; e: number; daysAgo: number }[];
  }
  const snaps = new Map<string, unknown>();
  R.setPopfeedSnapshotBackend({ get: (d) => (snaps.get(d) as never) ?? null, set: () => {}, delete: () => {} });
  function setUp(did: string, p: Profile, withSnapshot: boolean) {
    const store = openStore(":memory:");
    p.logs.forEach((l, i) =>
      applyPopfeedRecord(store, did, POPFEED_LOG, `3l${String(i).padStart(5, "0")}`, "c", {
        creativeWorkType: "tv_episode",
        identifiers: { tmdbTvSeriesId: String(l.id), seasonNumber: l.s, episodeNumber: l.e },
        experiencedOn: dayAgo(l.daysAgo),
      }, T),
    );
    R.resetSources();
    R.setPopfeedSnapshotBackend({ get: (d) => (snaps.get(d) as never) ?? null, set: () => {}, delete: () => {} });
    snaps.delete(did);
    if (withSnapshot) {
      const lists = (Object.keys(LT) as Shelf[]).map((k) => ({ rkey: `3p${k}`, value: { $type: L.POPFEED_LIST_COLLECTION, name: k, listType: LT[k], createdAt: "2025-01-01T00:00:00.000Z" } }));
      const items = p.items.map((it) => ({
        rkey: `3i${it.id}`,
        value: {
          $type: L.POPFEED_LIST_ITEM_COLLECTION,
          creativeWorkType: "tv_show",
          identifiers: { tmdbId: String(it.id) },
          listUri: `at://${did}/${L.POPFEED_LIST_COLLECTION}/3p${it.shelf}`,
          title: `Show ${it.id}`,
          addedAt: new Date(T - (it.addedDaysAgo ?? 400) * DAY).toISOString(),
          ...(it.ticks ? { watchedEpisodes: it.ticks.map(([s, e]) => ({ seasonNumber: s, episodeNumber: e })) } : {}),
        },
      }));
      snaps.set(did, R.buildSnapshot(did, lists, items, [], T));
    }
    return store;
  }
  const agentFor = (did: string) =>
    ({ did, com: { atproto: { repo: { listRecords: async () => ({ data: { records: [] } }) } } } }) as never;
  const routingFor = (did: string) => ({ ownerDid: did, diary: { kind: "public" }, watchlist: { mode: "public" } }) as never;
  /** The home's Next up for `did`: "index" (ready) or "pds" (not yet). */
  async function home(did: string, store: ReturnType<typeof openStore>, path: "index" | "pds") {
    G.__tvlogFakeStore = store;
    G.__tvlogFakeReadyListStore = path === "index" ? withPopfeed(store, did) : null;
    invalidateListItems(did);
    try {
      return await readers.watching(agentFor(did), routingFor(did));
    } finally {
      G.__tvlogFakeStore = undefined;
      G.__tvlogFakeReadyListStore = undefined;
    }
  }
  const cards = (r: { shows: { tmdbId: number; next: { seasonNumber: number; episodeNumber: number } }[] }) =>
    r.shows.map((s) => `${s.tmdbId}:S${s.next.seasonNumber}E${s.next.episodeNumber}`).join(",");
  const range = (s: number, a: number, b: number): [number, number][] => Array.from({ length: b - a + 1 }, (_, i) => [s, a + i]);

  // 1: ticks mid-season, dated logs on most of the shows it is watching.
  const P1: Profile = {
    items: [101, 102, 103, 104, 105, 106, 107].map((id) => ({ id, shelf: "cw" as const, ticks: range(1, 1, 3) })),
    logs: [
      { id: 105, s: 1, e: 3, daysAgo: 1 },
      { id: 103, s: 1, e: 3, daysAgo: 3 },
      { id: 107, s: 1, e: 3, daysAgo: 10 },
      { id: 101, s: 1, e: 3, daysAgo: 40 },
      { id: 101, s: 1, e: 2, daysAgo: 41 },
    ],
  };
  // 2: watchlist only (no ticks, no logs), added lately.
  const P2: Profile = { items: [201, 202, 203, 204, 205].map((id, i) => ({ id, shelf: "wl" as const, addedDaysAgo: 2 + i })), logs: [] };
  // 3: dated logs but few ticks (one show ticked, logged a week ago).
  const P3: Profile = {
    items: [{ id: 301, shelf: "cw", ticks: range(1, 1, 2) }, ...[302, 303, 304, 305].map((id) => ({ id, shelf: "ws" as const }))],
    logs: [{ id: 301, s: 1, e: 1, daysAgo: 8 }, { id: 301, s: 1, e: 2, daysAgo: 7 }],
  };
  // 4: heavy: 280 shelf items, 217 with ticks, no logs.
  const P4: Profile = {
    items: Array.from({ length: 280 }, (_, i) => ({ id: 4000 + i, shelf: (i < 150 ? "cw" : i < 217 ? "ws" : "wl") as Shelf, ticks: i < 217 ? range(1, 1, 1 + (i % 5)) : undefined })),
    logs: [],
  };
  // 5: gaps in ticks (S1E1-3, E5, E8), logged lately.
  const P5: Profile = {
    items: [{ id: 501, shelf: "cw", ticks: [...range(1, 1, 3), [1, 5], [1, 8]] }, { id: 502, shelf: "cw", ticks: range(1, 1, 4) }],
    logs: [{ id: 501, s: 1, e: 8, daysAgo: 2 }, { id: 502, s: 1, e: 4, daysAgo: 5 }],
  };
  return { R, readers, withPopfeed, setUp, home, cards, range, P1, P2, P3, P4, P5, G, T, agentFor, routingFor };
})();

console.log("Popfeed-only accounts: Next up ranks by their dated Popfeed logs");
{
  const { setUp, home, cards, P1, P3, P4 } = PF;
  for (const path of ["index", "pds"] as const) {
    const st = setUp("did:plc:pfbaaaaaaaaaaaaaaaaaaaaa", P1, true);
    const r = await home("did:plc:pfbaaaaaaaaaaaaaaaaaaaaa", st, path);
    check(`${path}: 1 (ticks mid-season): the logged shows, most recently watched first`, cards(r).startsWith("105:S1E4,103:S1E4,107:S1E4,101:S1E4"), cards(r));
    check(`${path}: 1: recent and logged`, r.recentCount === 4 && r.hasLogs === true, { recent: r.recentCount, hasLogs: r.hasLogs });
    st.close();
    const s3 = setUp("did:plc:pfcaaaaaaaaaaaaaaaaaaaaa", P3, true);
    const r3 = await home("did:plc:pfcaaaaaaaaaaaaaaaaaaaaa", s3, path);
    check(`${path}: 3 (logs, few ticks): its ticked show, recent`, cards(r3) === "301:S1E3" && r3.recentCount === 1 && r3.hasLogs === true, { c: cards(r3), recent: r3.recentCount });
    s3.close();
    const s4 = setUp("did:plc:pfdaaaaaaaaaaaaaaaaaaaaa", P4, true);
    const r4 = await home("did:plc:pfdaaaaaaaaaaaaaaaaaaaaa", s4, path);
    check(`${path}: 4 (280 items, no logs): the floor of four, nothing recent`, r4.shows.length === 4 && r4.recentCount === 0 && r4.hasLogs === false, { c: cards(r4), recent: r4.recentCount });
    s4.close();
  }
}

console.log("Popfeed-only accounts: gaps in Popfeed's ticks go on from the highest");
{
  const { setUp, home, cards, P5 } = PF;
  const LIST_ITEM = (await import("../src/lib/lists.ts")).LIST_ITEM_COLLECTION;
  const D = "did:plc:pfgapsaaaaaaaaaaaaaaaaaa";
  for (const path of ["index", "pds"] as const) {
    const st = setUp(D, P5, true);
    // tvlog's own item for another show, with a gap of its own: tvlog's rule (fill it).
    st.applyUpsert(D, LIST_ITEM, "503", "c503", "repo", { $type: LIST_ITEM, creativeWorkType: "tv_show", identifiers: { tmdbId: "503" }, listType: "currently_watching_tv_shows", title: "Show 503", addedAt: "2025-01-01T00:00:00.000Z", watchedEpisodes: [[1, 1], [1, 2], [1, 3], [1, 5]].map(([s, e]) => ({ seasonNumber: s, episodeNumber: e })) });
    const r = await home(D, st, path);
    const got = cards(r).split(",");
    check(`${path}: 5 (gaps in ticks): the episode after the highest tick (S1E9, not the gap S1E4)`, got.includes("501:S1E9") && !got.includes("501:S1E4"), got);
    check(`${path}: 5: a show ticked without gaps goes on as before`, got.includes("502:S1E5"), got);
    // (The PDS path reads tvlog's own items from the repo, empty here.)
    if (path === "index") check(`${path}: tvlog's own item keeps tvlog's rule: its gap first (S1E4)`, got.includes("503:S1E4"), got);
    st.close();
  }
}

console.log("Popfeed-only accounts: dated Popfeed episode logs count as watched; a logged show off every shelf comes in");
{
  const { setUp, home, P1 } = PF;
  const LIST_ITEM = (await import("../src/lib/lists.ts")).LIST_ITEM_COLLECTION;
  const D = "did:plc:pflogsaaaaaaaaaaaaaaaaaa";
  const profile = {
    items: P1.items,
    logs: [
      ...P1.logs,
      { id: 105, s: 1, e: 5, daysAgo: 1 }, // logged past its ticks (S1E1-3)
      { id: 108, s: 1, e: 2, daysAgo: 2 }, // on no shelf: logged only
      { id: 109, s: 1, e: 1, daysAgo: 400 }, // logged only, long ago
      { id: 110, s: 1, e: 6, daysAgo: 4 }, // tvlog's own item (S1E1-2): tvlog's alone
    ],
  };
  for (const path of ["index", "pds"] as const) {
    const st = setUp(D, profile, true);
    if (path === "index") st.applyUpsert(D, LIST_ITEM, "110", "c110", "repo", { $type: LIST_ITEM, creativeWorkType: "tv_show", identifiers: { tmdbId: "110" }, listType: "currently_watching_tv_shows", title: "Show 110", addedAt: "2025-01-01T00:00:00.000Z", watchedEpisodes: [{ seasonNumber: 1, episodeNumber: 1 }, { seasonNumber: 1, episodeNumber: 2 }] });
    const r = await home(D, st, path);
    const by = new Map(r.shows.map((x) => [x.tmdbId, x]));
    check(`${path}: a Popfeed show logged past its ticks goes on from the log (S1E6)`, by.get(105)?.next.episodeNumber === 6, PF.cards(r));
    check(`${path}: a show logged lately but on no shelf: a card, with TMDB's title`, by.get(108)?.next.episodeNumber === 3 && by.get(108)?.title === "Show 108", PF.cards(r));
    check(`${path}: a show logged only long ago: none`, !by.has(109), PF.cards(r));
    if (path === "index") check(`${path}: tvlog's own item ignores Popfeed's logs (S1E3)`, by.get(110)?.next.episodeNumber === 3, PF.cards(r));
    check(`${path}: still most recently watched first`, r.shows[0]?.tmdbId === 105, PF.cards(r));
    st.close();
  }
}

console.log("a tvlog-only account: the recency read and Next up unchanged");
{
  const { readers, withPopfeed, G, T, agentFor, routingFor } = PF;
  const { withPopfeedNextUp } = await import("../src/lib/appview/withSources.ts");
  const LIST_ITEM = (await import("../src/lib/lists.ts")).LIST_ITEM_COLLECTION;
  const { watchingFrom } = await import("../src/lib/watching.ts");
  PF.R.resetSources();
  const st = openStore(":memory:");
  const D = "did:plc:tvlogonlyaaaaaaaaaaaaaaa";
  // 3,000 logs over 40 shows across two years, and 40 shows in progress.
  let n = 0;
  for (let i = 0; i < 3000; i++) {
    const show = 9000 + (i % 40);
    st.applyUpsert(D, WATCH, `3k${String(n++).padStart(6, "0")}`, "c", "repo", { mediaType: "tv", tmdbId: String(show), season: 1, episode: 1 + (i % 9), watchedAt: new Date(T - (i % 700) * DAY - i * 1000).toISOString() });
  }
  for (let i = 0; i < 40; i++) {
    const id = 9000 + i;
    st.applyUpsert(D, LIST_ITEM, String(id), `c${id}`, "repo", { $type: LIST_ITEM, creativeWorkType: "tv_show", identifiers: { tmdbId: String(id) }, listType: "currently_watching_tv_shows", title: `Show ${id}`, addedAt: "2025-01-01T00:00:00.000Z", watchedEpisodes: [{ seasonNumber: 1, episodeNumber: 1 + (i % 6) }] });
  }
  // Someone else's Popfeed logs in the same index.
  PF.setUp("did:plc:someoneaaaaaaaaaaaaaaaaa", PF.P1, false);
  const plain = st.lastDatedTvWatchesSince(D, 0);
  check("the recency query with Popfeed on but no Popfeed logs: same rows", JSON.stringify(st.lastDatedTvWatchesSince(D, 0, true)) === JSON.stringify(plain) && plain.length === 40);
  check("the wrapper leaves the plain query (no Popfeed logs)", JSON.stringify(withPopfeedNextUp(st, D).lastDatedTvWatchesSince(D, 0)) === JSON.stringify(plain));
  const now = Date.now();
  const inputs = readers.watchingInputsFromIndex(st, D, now);
  const before = { ...(await watchingFrom(inputs.items, inputs.lastWatched, now, inputs.recentAdds, inputs.olderLastWatched)), ...st.homeFlags(D) };
  G.__tvlogFakeStore = st;
  G.__tvlogFakeReadyListStore = withPopfeed(st, D);
  const after = await readers.watching(agentFor(D), routingFor(D));
  G.__tvlogFakeStore = undefined;
  G.__tvlogFakeReadyListStore = undefined;
  const pick = (r: { shows: unknown[]; inProgressCount: number; recentCount: number; hasLogs?: boolean; hasWatchlist?: boolean }) =>
    JSON.stringify({ s: r.shows, i: r.inProgressCount, r: r.recentCount, l: r.hasLogs, w: r.hasWatchlist });
  check("the home read: the same cards, counts and flags as the store alone", pick(after) === pick(before) && after.shows.length === WATCHING_MAX_CARDS, { a: pick(after).slice(0, 200), b: pick(before).slice(0, 200) });
  st.close();
}

if (failures > 0) {
  console.log(`\n${failures} check(s) FAILED`);
  process.exit(1);
}
console.log("\nall checks passed");
