/**
 * Offline checks for Discover's wide season card ("your show is back"):
 *  - the rules (src/lib/discover.ts): previousSeasonsWatched (every aired
 *    regular episode of the earlier seasons logged), wideSeasonCard (a
 *    "returns" season, or a "new" one at most WIDE_AFTER_PREMIERE_DAYS after
 *    its premiere; never "episodes"), premiereLabel, and composeDiscover
 *    putting wide cards first, soonest first, and leaving out a season
 *    dismissed with the card's Dismiss (that season only);
 *  - the store: season-scoped dismissals next to the show-wide list, and
 *    the row's fingerprint seeing them;
 *  - end to end (discoverRowDetailed over a real in-memory index, TMDB
 *    stubbed): the season signal reaches the item, a finished show's next
 *    season is a wide card, a show not caught up stays a poster, the
 *    serve-time watchlist state, a bumped show's card dropped, the season dismissal.
 * No network, no accounts. Run: node scripts/discover-season-check.ts
 * (Node >= 22.18). Exits non-zero on any failure.
 */
import "./app-loader.ts";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

const discover = await import("../src/lib/discover.ts");
const { airedEpisodeCounts } = await import("../src/lib/showLog.ts");
const { composeDiscover, premiereLabel, previousSeasonsWatched, seasonKey, wideSeasonCard, WIDE_AFTER_PREMIERE_DAYS } = discover;
type DiscoverItem = import("../src/lib/discover.ts").DiscoverItem;

const TODAY = "2026-12-25";
const w = (pairs: [number, number][]) => new Map(pairs);

console.log("the previous seasons are finished");
{
  check("S1 all 8 watched, S2 next: finished", previousSeasonsWatched(2, { 1: 8, 2: 0 }, w([[1, 8]])));
  check("S1 7 of 8: not finished", !previousSeasonsWatched(2, { 1: 8, 2: 0 }, w([[1, 7]])));
  check("S1 and S2 for S3, S2 short: not finished", !previousSeasonsWatched(3, { 1: 8, 2: 10 }, w([[1, 8], [2, 9]])));
  check("S1 and S2 for S3, both done: finished", previousSeasonsWatched(3, { 1: 8, 2: 10 }, w([[1, 8], [2, 10]])));
  check("specials never count", previousSeasonsWatched(2, { 0: 4, 1: 8 }, w([[1, 8]])));
  check("no earlier season aired (a first season): not 'finished'", !previousSeasonsWatched(1, { 1: 0 }, w([])));
  check("a season with nothing aired is skipped", previousSeasonsWatched(3, { 1: 8, 2: 0 }, w([[1, 8]])));
  // The aired counts come from the show detail alone (the show page's rule).
  const detail = {
    seasons: [
      { seasonNumber: 0, episodeCount: 2, airDate: "2024-01-01" },
      { seasonNumber: 1, episodeCount: 8, airDate: "2024-01-01" },
      { seasonNumber: 2, episodeCount: 10, airDate: "2027-01-12" },
    ],
    lastAired: { season: 1, episode: 8 },
    nextToAir: { season: 2, episode: 1 },
  };
  const aired = airedEpisodeCounts(detail, TODAY);
  check("airedEpisodeCounts: S1 8, S2 0 before its premiere", aired[1] === 8 && aired[2] === 0, aired);
  check("…so S1 8/8 is finished for S2", previousSeasonsWatched(2, aired, w([[1, 8]])));
}

console.log("which season items get the wide card");
{
  const aired = { 1: 8, 2: 0 };
  const done = w([[1, 8]]);
  const returns = { kind: "returns" as const, season: 2, date: "2027-01-12" };
  check("returns, S1 finished: wide", wideSeasonCard(returns, "2027-01-12", aired, done, TODAY));
  check("returns, S1 not finished: a poster", !wideSeasonCard(returns, "2027-01-12", aired, w([[1, 5]]), TODAY));
  const out = { kind: "new" as const, season: 2, date: TODAY };
  check("new, premiered today, S1 finished: wide", wideSeasonCard(out, TODAY, { 1: 8, 2: 1 }, done, TODAY));
  check(
    `new, premiered ${WIDE_AFTER_PREMIERE_DAYS} days ago: still wide`,
    wideSeasonCard(out, "2026-12-18", { 1: 8, 2: 2 }, done, TODAY),
  );
  check("new, premiered 8 days ago: a poster", !wideSeasonCard(out, "2026-12-17", { 1: 8, 2: 2 }, done, TODAY));
  check("new, no premiere date: a poster", !wideSeasonCard(out, null, { 1: 8, 2: 2 }, done, TODAY));
  check(
    "episodes (started, behind): never wide",
    !wideSeasonCard({ kind: "episodes", season: 2, date: TODAY }, "2026-12-18", { 1: 8, 2: 3 }, w([[1, 8], [2, 1]]), TODAY),
  );
}

console.log("a watchlisted show's card: near air day only");
{
  const { watchlistCardDue, WATCHLIST_CARD_DAYS } = discover;
  check(`within ${WATCHLIST_CARD_DAYS} days ahead`, WATCHLIST_CARD_DAYS === 7 && watchlistCardDue("2027-01-01", TODAY) && !watchlistCardDue("2027-01-02", TODAY));
  check("…or behind", watchlistCardDue("2026-12-18", TODAY) && !watchlistCardDue("2026-12-17", TODAY));
  check("no date: never", !watchlistCardDue(null, TODAY));
}

console.log("the date on the card");
{
  check("ahead: 'Jan 12' (no year inside the window)", premiereLabel("2027-01-12", TODAY) === "Jan 12", premiereLabel("2027-01-12", TODAY));
  check("later in the same year: 'Dec 30'", premiereLabel("2026-12-30", TODAY) === "Dec 30");
  check("on the day: 'Out today'", premiereLabel(TODAY, TODAY) === "Out today");
  check("after it: 'Out now'", premiereLabel("2026-12-20", TODAY) === "Out now");
  check("unknown: nothing", premiereLabel(null, TODAY) === "" && premiereLabel("soon", TODAY) === "");
  check("far ahead in another year: with the year", premiereLabel("2027-06-01", TODAY) === "Jun 1, 2027", premiereLabel("2027-06-01", TODAY));
}

const item = (id: number, source: DiscoverItem["source"], season?: DiscoverItem["season"]): DiscoverItem => ({
  tmdbId: id,
  title: `Show ${id}`,
  year: null,
  posterUrl: `https://image.tmdb.org/t/p/w342/p${id}.jpg`,
  source,
  people: [],
  ...(season ? { season } : {}),
});
const wideS = (n: number, premiere: string) => ({ number: n, kind: "returns" as const, premiere, dateLabel: "", wide: true });
const plainS = (n: number) => ({ number: n, kind: "episodes" as const, premiere: null, dateLabel: "", wide: false });

console.log("compose: wide cards first, soonest first; season dismissals");
{
  const input = {
    friends: [item(100, "friends"), item(101, "friends")],
    sprinkle: [],
    season: [item(1, "season", plainS(4)), item(2, "season", wideS(2, "2027-01-12")), item(3, "season", wideS(3, "2026-12-28"))],
    similar: [],
    trending: [{ tmdbId: 500, title: "T", year: null, posterUrl: "x" }],
    exclude: [2, 3],
    dismissed: [],
    seed: 1,
  };
  const ids = composeDiscover(input).map((i) => i.tmdbId);
  check("wide cards lead the row, soonest premiere first", ids.slice(0, 2).join() === "3,2", ids);
  check("…ahead of the social picks; plain season items keep their place after them", ids.slice(2, 5).join() === "100,101,1", ids);
  check("…and a wide card's show is never excluded as 'already have it'", ids.includes(2) && ids.includes(3));
  const two = composeDiscover({ ...input, dismissedSeasons: [seasonKey(3, 3)] }).map((i) => i.tmdbId);
  check("Dismiss hides that season's card", !two.includes(3) && two[0] === 2, two);
  const later = composeDiscover({ ...input, season: [item(3, "season", wideS(4, "2027-01-02"))], dismissedSeasons: [seasonKey(3, 3)] });
  check("…a later season of the same show comes back", later[0]?.tmdbId === 3 && later[0].season?.number === 4, later.map((i) => i.tmdbId));
  const shown = composeDiscover({ ...input, friends: [item(3, "friends")], season: [], dismissedSeasons: [seasonKey(3, 3)], exclude: [] });
  check("…and the show still comes from other sources (only the season card is hidden)", shown.some((i) => i.tmdbId === 3), shown.map((i) => i.tmdbId));
}

console.log("store: season dismissals next to the show-wide list");
const { openStore } = await import("../src/lib/appview/store.ts");
const { WATCH, LIST_ITEM } = await import("../src/lib/appview/derive.ts");
{
  const s = openStore(":memory:");
  const V = "did:plc:v";
  const fp0 = s.discoverFingerprint(V);
  s.dismissDiscoverSeason(V, 77, 2, 1000);
  s.dismissDiscoverSeason(V, 78, 1, 2000);
  s.dismissDiscoverSeason(V, 77, 2, 3000);
  check("kept as '<tmdbId>:<season>', newest first, no duplicates", s.discoverDismissedSeasons(V).join() === "77:2,78:1", s.discoverDismissedSeasons(V));
  check("…apart from the show-wide list, which is unchanged", s.discoverDismissed(V).length === 0);
  check("…per viewer", s.discoverDismissedSeasons("did:plc:other").length === 0);
  check("the row's fingerprint sees a season dismissal", s.discoverFingerprint(V) !== fp0);
  s.close();
}

console.log("end to end: discoverRowDetailed (index + stubbed TMDB)");
{
  const NOW = Date.parse(`${TODAY}T12:00:00Z`);
  const V = "did:plc:viewer";
  // TMDB: every show has S1 of 8 aired episodes; S2 per show below.
  const s2: Record<number, { premiere: string; aired: number }> = {
    1: { premiere: "2027-01-12", aired: 0 }, // returns, S1 finished: wide
    2: { premiere: "2026-12-28", aired: 0 }, // returns sooner, S1 finished: wide, first
    3: { premiere: "2027-01-05", aired: 0 }, // returns, S1 only 5/8: a poster
    4: { premiere: TODAY, aired: 1 }, // out today, S1 finished: wide "Out today"
  };
  globalThis.fetch = (async (input: string | URL) => {
    const url = new URL(String(input));
    const p = url.pathname.replace(/^\/3/, "");
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "content-type": "application/json" } });
    const m = /^\/tv\/(\d+)$/.exec(p);
    if (m) {
      const id = Number(m[1]);
      const next = s2[id];
      if (!next) return new Response("{}", { status: 404 });
      return json({
        id,
        name: `Show ${id}`,
        first_air_date: "2024-01-01",
        poster_path: `/p${id}.jpg`,
        status: "Returning Series",
        seasons: [
          { season_number: 1, episode_count: 8, air_date: "2024-01-01" },
          { season_number: 2, episode_count: 10, air_date: next.premiere },
        ],
        last_episode_to_air:
          next.aired > 0
            ? { season_number: 2, episode_number: next.aired, air_date: next.premiere }
            : { season_number: 1, episode_number: 8, air_date: "2024-02-20" },
        next_episode_to_air:
          next.aired > 0
            ? { season_number: 2, episode_number: next.aired + 1, air_date: "2027-01-01" }
            : { season_number: 2, episode_number: 1, air_date: next.premiere },
      });
    }
    // Recommendations, trending: nothing.
    return json({ page: 1, results: [], total_pages: 1, total_results: 0 });
  }) as typeof fetch;

  const s = openStore(":memory:");
  (globalThis as Record<string, unknown>).__tvlogFakeStore = s;
  (globalThis as Record<string, unknown>).__tvlogFakeReadyStore = s;
  s.upsertAccount({ did: V, handle: "v.test", pds: "https://pds.test", routing: "public", diarySpace: null, watchlistSpace: null });
  let n = 0;
  const log = (tmdbId: number, season: number, episode: number) =>
    s.applyUpsert(V, WATCH, `3w${String(n++).padStart(4, "0")}`, `c${n}`, "repo", {
      tmdbId: String(tmdbId),
      mediaType: "tv",
      season,
      episode,
      watchedAt: `2026-0${1 + (tmdbId % 8)}-01T00:00:00Z`,
    });
  for (const id of [1, 2, 4]) for (let e = 1; e <= 8; e++) log(id, 1, e);
  for (let e = 1; e <= 5; e++) log(3, 1, e);
  // Show 1 is on the watchlist (moved there with its episodes).
  s.applyUpsert(V, LIST_ITEM, "1", "cl1", "repo", {
    identifiers: { tmdbId: "1" }, creativeWorkType: "tv_show", listType: "tv_show_watchlist",
    listUri: `at://${V}/at.stim.tv.list/tv_show_watchlist`, title: "Show 1", addedAt: "2026-12-01T00:00:00Z",
  });

  const { discoverRowDetailed, dismissDiscoverSeason, forgetDiscoverRow } = await import("../src/lib/discoverServer.ts");
  const ctx = (extra: Record<string, unknown> = {}) => ({
    did: V,
    known: [1, 2, 3, 4],
    onGrid: [],
    trending: Promise.resolve([]),
    now: NOW,
    ...extra,
  });
  // The first composition warms the TMDB memo; the second is the full row.
  await discoverRowDetailed(ctx());
  forgetDiscoverRow(V);
  const r = await discoverRowDetailed(ctx({ watchlist: [], bumped: [] }));
  const ids = r.items.map((i) => i.tmdbId);
  const by = (id: number) => r.items.find((i) => i.tmdbId === id);
  check("composed", r.mode === "composed" || r.mode === "partial", r.mode);
  check("the season signal reaches the item (season, kind, premiere)", by(1)?.season?.number === 2 && by(1)?.season?.kind === "returns" && by(1)?.season?.premiere === "2027-01-12", by(1));
  check("finished S1, S2 returning: wide; 'Jan 12'", by(1)?.season?.wide === true && by(1)?.season?.dateLabel === "Jan 12", by(1)?.season);
  check("S1 not finished: a plain poster", by(3)?.season?.wide === false, by(3)?.season);
  check("S2 out today, S1 finished: wide, 'Out today'", by(4)?.season?.wide === true && by(4)?.season?.dateLabel === "Out today", by(4)?.season);
  check("wide cards first, by premiere (today, Dec 28, Jan 12), then the poster", ids.join() === "4,2,1,3", ids);
  check("serve-time state: not on the watchlist", by(1)?.onWatchlist === false && by(2)?.onWatchlist === false, [by(1), by(2)]);
  // On the watchlist: a card only near air day (a week either way) and only
  // without a Next up card (a recent add has one, upcoming or not).
  const wl = await discoverRowDetailed(ctx({ watchlist: [1, 2] }));
  const wlBy = (id: number) => wl.items.find((i) => i.tmdbId === id);
  check("on the watchlist, premiere 18 days out: no card (same cached row)", wl.mode === "cached" && !wlBy(1), wl.items.map((i) => i.tmdbId));
  check("on the watchlist, premiere 3 days out, not in Next up: the card, with Bump next's state", wlBy(2)?.onWatchlist === true, wlBy(2));
  const wlGrid = await discoverRowDetailed(ctx({ watchlist: [2], onGrid: [2] }));
  check("…but not when it has a Next up card (a recent add)", !wlGrid.items.some((i) => i.tmdbId === 2));
  const wlToday = await discoverRowDetailed(ctx({ watchlist: [4] }));
  check("on the watchlist, out today (the week after counts): the card", wlToday.items.some((i) => i.tmdbId === 4));
  const bumped = await discoverRowDetailed(ctx({ watchlist: [2], bumped: [2] }));
  check("a bumped show's card is dropped when the row is served (same cached row)", bumped.mode === "cached" && !bumped.items.some((i) => i.tmdbId === 2), bumped.items.map((i) => i.tmdbId));
  check("a plain season poster carries no button state", by(3)?.onWatchlist === undefined);

  dismissDiscoverSeason(V, 2, 2);
  const after = await discoverRowDetailed(ctx());
  check("Dismiss: that season's card is gone", !after.items.some((i) => i.tmdbId === 2), after.items.map((i) => i.tmdbId));
  check("…the others stay", after.items.map((i) => i.tmdbId).join() === "4,1,3", after.items.map((i) => i.tmdbId));
  check("…and 'Not interested' (show-wide) is untouched", s.discoverDismissed(V).length === 0);
  const onGrid = await discoverRowDetailed(ctx({ onGrid: [4] }));
  check("a show on the Next up grid is left out, wide or not", !onGrid.items.some((i) => i.tmdbId === 4));
  s.close();
}

console.log("the card leaves when the show gets a Next up card (source)");
{
  const fs = await import("node:fs");
  const strip = (f: string) => fs.readFileSync(new URL(f, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  const row = strip("../src/components/DiscoverRow.tsx");
  check("a season card's successful add makes it leave, with an Undo", /if \(!on && now && show\.season\?\.wide\) \{\s*leave\(id\);[\s\S]*?label: "Undo"/.test(row));
  check("…a bump too", /if \(on\) \{\s*leave\(id\);[\s\S]*?"Bumped into Next up"/.test(row));
  check("Dismiss and Not interested fold away through the same leave()", (row.match(/leave\(show\.tmdbId\)/g) ?? []).length === 2);
  check("leaving: width, margin and opacity transition, none under reduced motion", /transition-\[width,margin,opacity\][^`]*motion-reduce:transition-none/.test(row) && /if \(reducedMotion\(\)\) return hide\(\);/.test(row));
  const flip = strip("../src/lib/client/flipList.ts");
  check("Next up's FLIP: nothing on first render or under reduced motion", /if \(!before \|\| reducedMotion\(\)/.test(flip));
  check("…and Next up uses it", /useFlipList\(grid,/.test(strip("../src/components/Watching.tsx")));
}

if (failures > 0) {
  console.log(`\n${failures} check(s) FAILED`);
  process.exit(1);
}
console.log("\nall checks passed");
