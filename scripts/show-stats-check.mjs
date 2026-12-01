// Offline check for the /history Shows view's per-show stats — no network, no
// accounts. Imports the EXACT pure functions the view uses (src/lib/showStats.ts,
// loaded via Node's native type-stripping) and runs them against hand-built
// watches. Run: node scripts/show-stats-check.mjs
import { countLabel, paceLabel, showStats } from "../src/lib/showStats.ts";

const H = 3_600_000;
const T0 = Date.parse("2026-01-05T20:00:00Z");
const at = (hours) => new Date(T0 + hours * H).toISOString();
// Watches of `season`, episode i at hours[i].
const eps = (season, hours, from = 1) =>
  hours.map((h, i) => ({ season, episode: from + i, watchedAt: at(h) }));

const tenEps = { seasons: [{ seasonNumber: 1, episodeCount: 10 }], lastAired: { season: 1, episode: 10 } };
const twoSeasons = {
  seasons: [
    { seasonNumber: 0, episodeCount: 3 },
    { seasonNumber: 1, episodeCount: 8 },
    { seasonNumber: 2, episodeCount: 8 },
  ],
  lastAired: { season: 2, episode: 8 },
};

let failed = 0;
function check(name, watches, info, want) {
  const s = showStats(watches, info);
  const got = {
    count: countLabel(s),
    pace: s.paceMs === null ? null : paceLabel(s.paceMs),
    binged: s.binged,
    ...(want.progress !== undefined ? { progress: s.aired ? s.airedWatched / s.aired : null } : {}),
  };
  const bad = Object.keys(want).filter((k) => JSON.stringify(got[k]) !== JSON.stringify(want[k]));
  if (bad.length) failed++;
  console.log(`${bad.length ? "FAIL" : "ok  "} ${name}: ${JSON.stringify(got)}${bad.length ? `  want ${JSON.stringify(want)}` : ""}`);
}

// A whole season in one night, an episode an hour: complete, binged.
check("one-night binge", eps(1, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]), tenEps, {
  count: "All 10 episodes", pace: "in a day", binged: true,
});
// Weekly viewing: 10 episodes over 63 days. Not binged.
check("weekly", eps(1, [0, 168, 336, 504, 672, 840, 1008, 1176, 1344, 1512]), tenEps, {
  count: "All 10 episodes", pace: "in 63 days", binged: false,
});
// Partial: 4 of 10 over ~2 days (4 eps / 2 days = 2/day): not binged.
check("partial, 2/day", eps(1, [0, 1, 47, 48]), tenEps, {
  count: "4 of 10 episodes", pace: "in 2 days", binged: false, progress: 0.4,
});
// Gaps between seasons don't count: S1 in 1 day, S2 in 1 day, a year apart.
check("seasons a year apart", [...eps(1, [0, 1, 2, 3, 4, 5, 6, 7]), ...eps(2, [8760, 8761, 8762, 8763, 8764, 8765, 8766, 8767])], twoSeasons, {
  count: "All 16 episodes", pace: "in a day", binged: true,
});
// Specials don't count toward the totals when regular episodes were watched.
check("specials ignored", [...eps(0, [0, 1]), ...eps(1, [10, 11, 12])], twoSeasons, {
  count: "3 of 16 episodes", pace: "in a day", binged: false,
});
// Only specials: counted as specials, no "of M".
check("specials only", eps(0, [0, 30]), twoSeasons, { count: "2 specials", pace: "in a day" });
// One episode: a count, no pace.
check("single episode", eps(1, [0]), tenEps, { count: "1 of 10 episodes", pace: null, binged: false });
// Rewatches never count: the first watch times the season.
check("rewatch ignored", [...eps(1, [0, 1, 2, 3]), { season: 1, episode: 1, watchedAt: at(2000) }], tenEps, {
  count: "4 of 10 episodes", pace: "in a day", binged: true,
});
// Bulk-marked: a whole season stamped in the same minute → count only.
check("bulk same minute", eps(1, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), tenEps, {
  count: "All 10 episodes", pace: null, binged: false,
});
// Too fast to be real: 10 episodes 2 minutes apart (no runtime known: <10 min each).
check("implausibly fast", eps(1, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => i / 30)), tenEps, {
  pace: null, binged: false,
});
// Same, but with a known 3-minute runtime it is plausible.
check("short runtime ok", eps(1, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => i * 3 / 60)), { ...tenEps, runtime: 3 }, {
  pace: "in a day", binged: true,
});
// Imported S1 (bulk) + a real S2 binge: pace and binge from S2 only.
check("bulk S1, real S2", [...eps(1, [0, 0, 0, 0, 0, 0, 0, 0]), ...eps(2, [100, 101, 102, 103, 124, 125, 126, 127])], twoSeasons, {
  count: "All 16 episodes", pace: "in a day", binged: true,
});
// Unknown aired count (no last aired episode): plain count.
check("aired unknown", eps(1, [0, 30]), { seasons: [], lastAired: null }, { count: "2 episodes", pace: "in a day" });
// A season still airing: aired = up to the last aired episode.
check("airing season", eps(1, [0, 24, 48]), { seasons: [{ seasonNumber: 1, episodeCount: 10 }], lastAired: { season: 1, episode: 3 } }, {
  count: "All 3 episodes", pace: "in 2 days", binged: false,
});
// Exactly 3 per day across ≥4 episodes: binged (the threshold is inclusive).
// 6 episodes over exactly 2 days = 3/day.
check("binge threshold", eps(1, [0, 1, 2, 46, 47, 48]), tenEps, { pace: "in 2 days", binged: true });
check("just under", eps(1, [0, 1, 2, 47, 48, 49]), tenEps, { pace: "in 2 days", binged: false });

console.log(failed ? `\n${failed} FAILED` : "\nall passed");
process.exit(failed ? 1 : 0);
