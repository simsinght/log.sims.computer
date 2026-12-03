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
    level: s.bingeLevel,
    ...(want.progress !== undefined ? { progress: s.aired ? s.airedWatched / s.aired : null } : {}),
  };
  const bad = Object.keys(want).filter((k) => JSON.stringify(got[k]) !== JSON.stringify(want[k]));
  if (bad.length) failed++;
  console.log(`${bad.length ? "FAIL" : "ok  "} ${name}: ${JSON.stringify(got)}${bad.length ? `  want ${JSON.stringify(want)}` : ""}`);
}

// A whole season in one night, an episode an hour: complete, binged.
check("one-night binge", eps(1, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]), tenEps, {
  count: "All 10 episodes", pace: "in a day", level: 3,
});
// Weekly viewing: 10 episodes over 63 days. Not binged.
check("weekly", eps(1, [0, 168, 336, 504, 672, 840, 1008, 1176, 1344, 1512]), tenEps, {
  count: "All 10 episodes", pace: "in 63 days", level: 0,
});
// Partial: 4 of 10 over ~2 days (4 eps / 2 days = 2/day): level 1.
check("partial, 2/day", eps(1, [0, 1, 47, 48]), tenEps, {
  count: "4 of 10 episodes", pace: "in 2 days", level: 1, progress: 0.4,
});
// Gaps between seasons don't count: S1 in 1 day, S2 in 1 day, a year apart.
check("seasons a year apart", [...eps(1, [0, 1, 2, 3, 4, 5, 6, 7]), ...eps(2, [8760, 8761, 8762, 8763, 8764, 8765, 8766, 8767])], twoSeasons, {
  count: "All 16 episodes", pace: "in a day", level: 3,
});
// Specials don't count toward the totals when regular episodes were watched.
check("specials ignored", [...eps(0, [0, 1]), ...eps(1, [10, 11, 12])], twoSeasons, {
  count: "3 of 16 episodes", pace: "in a day", level: 0,
});
// Only specials: counted as specials, no "of M".
check("specials only", eps(0, [0, 30]), twoSeasons, { count: "2 specials", pace: "in a day" });
// One episode: a count, no pace.
check("single episode", eps(1, [0]), tenEps, { count: "1 of 10 episodes", pace: null, level: 0 });
// Rewatches never count: the first watch times the season.
check("rewatch ignored", [...eps(1, [0, 1, 2, 3]), { season: 1, episode: 1, watchedAt: at(2000) }], tenEps, {
  count: "4 of 10 episodes", pace: "in a day", level: 3,
});
// Bulk-marked: a whole season stamped in the same minute → count only.
check("bulk same minute", eps(1, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), tenEps, {
  count: "All 10 episodes", pace: null, level: 0,
});
// Too fast to be real: 10 episodes 2 minutes apart (no runtime known: <10 min each).
check("implausibly fast", eps(1, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => i / 30)), tenEps, {
  pace: null, level: 0,
});
// Same, but with a known 3-minute runtime it is plausible.
check("short runtime ok", eps(1, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => i * 3 / 60)), { ...tenEps, runtime: 3 }, {
  pace: "in a day", level: 3,
});
// Imported S1 (bulk) + a real S2 binge: pace and binge from S2 only.
check("bulk S1, real S2", [...eps(1, [0, 0, 0, 0, 0, 0, 0, 0]), ...eps(2, [100, 101, 102, 103, 124, 125, 126, 127])], twoSeasons, {
  count: "All 16 episodes", pace: "in a day", level: 3,
});
// Unknown aired count (no last aired episode): plain count.
check("aired unknown", eps(1, [0, 30]), { seasons: [], lastAired: null }, { count: "2 episodes", pace: "in a day" });
// A season still airing: aired = up to the last aired episode.
check("airing season", eps(1, [0, 24, 48]), { seasons: [{ seasonNumber: 1, episodeCount: 10 }], lastAired: { season: 1, episode: 3 } }, {
  count: "All 3 episodes", pace: "in 2 days", level: 0,
});
// Level thresholds: >1/day binged, >=3/day red, >=4/day (or >=3 h/day) fiery.
// 6 episodes over exactly 2 days = 3/day: level 2 (inclusive).
check("level 2 threshold", eps(1, [0, 1, 2, 46, 47, 48]), tenEps, { pace: "in 2 days", level: 2 });
check("just under 3/day", eps(1, [0, 1, 2, 47, 48, 49]), tenEps, { pace: "in 2 days", level: 1 });
// 8 over exactly 2 days = 4/day: fiery.
check("level 3 threshold", eps(1, [0, 1, 2, 3, 45, 46, 47, 48]), tenEps, { pace: "in 2 days", level: 3 });
// 4 over 4 days = exactly 1/day: no badge (level 1 is strictly more).
check("1/day is no binge", eps(1, [0, 24, 48, 96]), tenEps, { pace: "in 4 days", level: 0 });
// Reference: 8 one-hour episodes in 2 days → fiery (4/day and 4 h/day).
check("8 hour-long in 2 days", eps(1, [0, 1, 2, 3, 45, 46, 47, 48]), { ...tenEps, runtime: 60 }, { pace: "in 2 days", level: 3 });
// Hours alone: 6 one-hour episodes in 2 days = 3/day but 3 h/day → fiery;
// the same with no runtime known stays red.
check("3 h/day fiery", eps(1, [0, 1, 2, 46, 47, 48]), { ...tenEps, runtime: 60 }, { pace: "in 2 days", level: 3 });
check("3/day, runtime unknown", eps(1, [0, 1, 2, 46, 47, 48]), tenEps, { pace: "in 2 days", level: 2 });
// Reference: 5 episodes in 1.57 days → red, with no runtime or 45 minutes
// (3.2/day; 2.4 h/day).
const body = eps(1, [0, 1, 2, 36.68, 37.68]);
check("5 in 1.57 days", body, { seasons: [{ seasonNumber: 1, episodeCount: 8 }], lastAired: { season: 1, episode: 8 } }, {
  count: "5 of 8 episodes", pace: "in 2 days", level: 2,
});
check("5 in 1.57 days, 45 min", body, { seasons: [{ seasonNumber: 1, episodeCount: 8 }], lastAired: { season: 1, episode: 8 }, runtime: 45 }, {
  pace: "in 2 days", level: 2,
});

// Real data: a 22-minute sitcom whose nights were logged together (3-5
// episodes in one minute, "mark up to here" 1 s apart). Both seasons count:
// S1 ~5.0 days + S2 ~2.1 days ≈ 7 days; 17 episodes / 7.1 days = 2.4/day.
const real = (season, list) =>
  list.map(([episode, iso]) => ({ season, episode, watchedAt: `2026-${iso}Z` }));
const adults = [
  ...real(1, [
    [1, "11-16T08:19:00"], [6, "11-16T08:23:00"], [2, "11-16T09:13:00"],
    [3, "11-20T09:00:08"], [4, "11-20T09:00:09"], [5, "11-20T09:00:10"],
    [7, "11-21T08:57:41"], [8, "11-21T08:57:42"], [9, "11-21T08:57:43"],
  ]),
  ...real(2, [
    [1, "11-25T07:35:20"], [2, "11-25T07:35:21"], [3, "11-25T07:35:22"], [4, "11-25T07:35:23"],
    [5, "11-25T07:35:29"], [6, "11-27T09:33:28"], [7, "11-27T09:33:39"], [8, "11-27T09:53:00"],
  ]),
];
const adultsInfo = {
  seasons: [{ seasonNumber: 1, episodeCount: 9 }, { seasonNumber: 2, episodeCount: 8 }],
  lastAired: { season: 2, episode: 8 },
};
check("night logged together (22 min)", adults, { ...adultsInfo, runtime: 22 }, {
  count: "All 17 episodes", pace: "in 7 days", level: 1,
});
check("night logged together (no runtime)", adults, adultsInfo, {
  count: "All 17 episodes", pace: "in 7 days", level: 1,
});
// A 10-episode season marked in one minute is still a bulk mark (22 min too:
// it also fails the back-to-back rule).
const tenInAMinute = eps(1, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => i / 3600));
check("10 in one minute", tenInAMinute, tenEps, { pace: null, level: 0 });
check("10 in one minute (22 min)", tenInAMinute, { ...tenEps, runtime: 22 }, { pace: null, level: 0 });
// An hour-long show with 8 in one minute (8 h > 6 h) is a bulk mark even when
// later watches spread the span out; with 5 in the minute (5 h) it is not.
check("hour-long, 8 in one minute", eps(1, [...[0, 1, 2, 3, 4, 5, 6, 7].map((i) => i / 3600), 120, 144]), { ...tenEps, runtime: 60 }, {
  pace: null, level: 0,
});
check("hour-long, 5 in one minute", eps(1, [...[0, 1, 2, 3, 4].map((i) => i / 3600), 120, 144]), { ...tenEps, runtime: 60 }, {
  pace: "in 6 days", level: 1,
});
// No runtime: 8 in one minute is a bulk mark, 7 is not.
check("no runtime, 8 in one minute", eps(1, [...[0, 1, 2, 3, 4, 5, 6, 7].map((i) => i / 3600), 120, 144]), tenEps, { pace: null });
check("no runtime, 7 in one minute", eps(1, [...[0, 1, 2, 3, 4, 5, 6].map((i) => i / 3600), 120, 144]), tenEps, { pace: "in 6 days", level: 1 });

console.log(failed ? `\n${failed} FAILED` : "\nall passed");
process.exit(failed ? 1 : 0);
