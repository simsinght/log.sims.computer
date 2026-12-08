// Offline check for the /history Shows view's per-show stats — no network, no
// accounts. Imports the EXACT pure functions the view uses (src/lib/showStats.ts,
// loaded via Node's native type-stripping) and runs them against hand-built
// watches. Run: node scripts/show-stats-check.mjs
import {
  BINGE_LEVEL_MIN,
  BINGE_STAGES,
  BINGE_STANDARD_EPISODE_MINUTES,
  bingeLevel,
  bingeStage,
  countLabel,
  paceLabel,
  showStats,
} from "../src/lib/showStats.ts";
import { watchRangeLines } from "../src/lib/watchRange.ts";
import { UNDATED_LABEL, groupByTimeBucket } from "../src/lib/timeBuckets.ts";

// Date ranges are formatted in the viewer's zone: pin one for the check.
process.env.TZ = "America/Los_Angeles";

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
  count: "All 10 episodes", pace: "in a day", level: 4,
});
// Weekly viewing: 10 episodes over 63 days. Not binged.
check("weekly", eps(1, [0, 168, 336, 504, 672, 840, 1008, 1176, 1344, 1512]), tenEps, {
  count: "All 10 episodes", pace: "in 63 days", level: 0,
});
// Partial: 4 of 10 over 2 days (no runtime: 45 min each, 2 a day): level 2.
check("partial, 2/day", eps(1, [0, 1, 47, 48]), tenEps, {
  count: "4 of 10 episodes", pace: "in 2 days", level: 2, progress: 0.4,
});
// Gaps between seasons don't count: S1 in 1 day, S2 in 1 day, a year apart.
check("seasons a year apart", [...eps(1, [0, 1, 2, 3, 4, 5, 6, 7]), ...eps(2, [8760, 8761, 8762, 8763, 8764, 8765, 8766, 8767])], twoSeasons, {
  count: "All 16 episodes", pace: "in a day", level: 4,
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
  count: "4 of 10 episodes", pace: "in a day", level: 4,
});
// Bulk-marked: a whole season stamped in the same minute → count only.
check("bulk same minute", eps(1, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), tenEps, {
  count: "All 10 episodes", pace: null, level: 0,
});
// Too fast to be real: 10 episodes 2 minutes apart (no runtime known: <10 min each).
check("implausibly fast", eps(1, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => i / 30)), tenEps, {
  pace: null, level: 0,
});
// Same, but with a known 3-minute runtime it is plausible; 30 minutes in a
// day is no binge.
check("short runtime ok", eps(1, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => i * 3 / 60)), { ...tenEps, runtime: 3 }, {
  pace: "in a day", level: 0,
});
// Imported S1 (bulk) + a real S2 binge: pace and binge from S2 only.
check("bulk S1, real S2", [...eps(1, [0, 0, 0, 0, 0, 0, 0, 0]), ...eps(2, [100, 101, 102, 103, 124, 125, 126, 127])], twoSeasons, {
  count: "All 16 episodes", pace: "in a day", level: 4,
});
// Unknown aired count (no last aired episode): plain count.
check("aired unknown", eps(1, [0, 30]), { seasons: [], lastAired: null }, { count: "2 episodes", pace: "in a day" });
// A season still airing: aired = up to the last aired episode.
check("airing season", eps(1, [0, 24, 48]), { seasons: [{ seasonNumber: 1, episodeCount: 10 }], lastAired: { season: 1, episode: 3 } }, {
  count: "All 3 episodes", pace: "in 2 days", level: 0,
});
// Level thresholds, in standard (45-minute) episodes a day: > 1 level 1,
// >= 2 level 2, >= 3 level 3, >= 4 level 4. No runtime known: each episode
// counts as one.
check("1/day is no binge", eps(1, [0, 24, 48, 96]), tenEps, { pace: "in 4 days", level: 0 });
check("just over 1/day", eps(1, [0, 24, 48, 95]), tenEps, { level: 1 });
check("level 2 threshold", eps(1, [0, 1, 47, 48]), tenEps, { pace: "in 2 days", level: 2 });
check("just under 2/day", eps(1, [0, 1, 48, 49]), tenEps, { level: 1 });
check("level 3 threshold", eps(1, [0, 1, 2, 46, 47, 48]), tenEps, { pace: "in 2 days", level: 3 });
check("just under 3/day", eps(1, [0, 1, 2, 47, 48, 49]), tenEps, { level: 2 });
check("level 4 threshold", eps(1, [0, 1, 2, 3, 45, 46, 47, 48]), tenEps, { pace: "in 2 days", level: 4 });
check("just under 4/day", eps(1, [0, 1, 2, 3, 46, 47, 48, 49]), tenEps, { level: 3 });
// Runtime counts: an hour-long episode is 1.33 standard ones. 8 one-hour
// episodes in 2 days (5.3 a day) is the top; 6 (4 a day, 3 h) too; the same
// 6 with no runtime known is 3 a day.
check("8 hour-long in 2 days", eps(1, [0, 1, 2, 3, 45, 46, 47, 48]), { ...tenEps, runtime: 60 }, { pace: "in 2 days", level: 4 });
check("3 h/day is the top", eps(1, [0, 1, 2, 46, 47, 48]), { ...tenEps, runtime: 60 }, { pace: "in 2 days", level: 4 });
check("3/day, runtime unknown", eps(1, [0, 1, 2, 46, 47, 48]), tenEps, { pace: "in 2 days", level: 3 });
// The middle levels are reachable for hour-long shows (the old rule's gap):
// 4 one-hour episodes in 2 days is 2.7 a day.
check("hour-long, 2/day", eps(1, [0, 1, 47, 48]), { ...tenEps, runtime: 60 }, { level: 2 });
// One hour-long episode a day earns level 1 (1.33 a day): intended.
check("one hour-long a day", eps(1, [0, 24, 48, 72]), { ...tenEps, runtime: 60 }, { pace: "in 3 days", level: 1 });
check("one 45-min a day", eps(1, [0, 24, 48, 72]), { ...tenEps, runtime: 45 }, { level: 1 });
check("one 22-min a day", eps(1, [0, 24, 48, 72]), { ...tenEps, runtime: 22 }, { level: 0 });
// Reference: 5 episodes in 1.57 days, with no runtime or 45 minutes: 3.2 a day.
const body = eps(1, [0, 1, 2, 36.68, 37.68]);
check("5 in 1.57 days", body, { seasons: [{ seasonNumber: 1, episodeCount: 8 }], lastAired: { season: 1, episode: 8 } }, {
  count: "5 of 8 episodes", pace: "in 2 days", level: 3,
});
check("5 in 1.57 days, 45 min", body, { seasons: [{ seasonNumber: 1, episodeCount: 8 }], lastAired: { season: 1, episode: 8 }, runtime: 45 }, {
  pace: "in 2 days", level: 3,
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
// Pooled: 17 episodes over the seasons' spans summed (~5.0 + ~2.1 days) is
// ~2.4/day; at 22 minutes that is ~1.2 standard episodes a day: level 1.
// (Per season, S1 alone would be ~0.9: no binge; the Seasons view shows
// that.) With no runtime known they count 45 minutes each: 2.4, level 2.
check("night logged together (22 min)", adults, { ...adultsInfo, runtime: 22 }, {
  count: "All 17 episodes", pace: "in 7 days", level: 1,
});
check("night logged together (no runtime)", adults, adultsInfo, {
  count: "All 17 episodes", pace: "in 7 days", level: 2,
});
// Short episodes count for less: a 22-minute one is ~0.49 of a standard
// episode, so a sitcom needs > ~2 a day for level 1, ~4.1 for 2, ~6.2 for
// 3, ~8.2 for 4.
const sitcomDays = (perDay, days) =>
  eps(1, Array.from({ length: Math.round(perDay * days) }, (_, i) => (i * days * 24) / (perDay * days - 1)));
const sitcom = { seasons: [{ seasonNumber: 1, episodeCount: 30 }], lastAired: { season: 1, episode: 30 }, runtime: 22 };
check("22 min, 1.5/day", sitcomDays(1.5, 4), sitcom, { pace: "in 4 days", level: 0 });
check("22 min, 3/day", sitcomDays(3, 2), sitcom, { pace: "in 2 days", level: 1 });
check("22 min, 5/day", sitcomDays(5, 2), sitcom, { pace: "in 2 days", level: 2 });
check("22 min, 7/day", sitcomDays(7, 2), sitcom, { pace: "in 2 days", level: 3 });
check("22 min, 9 in one day", eps(1, [0, 1, 2, 3, 4, 5, 6, 7, 8]), sitcom, { pace: "in a day", level: 4 });
// Four in an evening: 30 minutes each is 2.7 a day, 22 minutes 1.96.
check("30 min, 4 in a day", eps(1, [0, 1, 2, 3]), { ...sitcom, runtime: 30 }, { level: 2 });
check("22 min, 4 in a day", eps(1, [0, 1, 2, 3]), sitcom, { level: 1 });
// Multi-season: the show's rate pools the qualifying seasons (their spans
// summed, gaps between seasons ignored), so a fast season and a slow one
// average out. The per-season truth is in the Seasons view.
const spread = (season, n, startH, days) =>
  eps(season, Array.from({ length: n }, (_, i) => startH + (i * days * 24) / (n - 1)));
const fiveSeasons = {
  seasons: [1, 2, 3, 4, 5].map((n) => ({ seasonNumber: n, episodeCount: 10 })),
  lastAired: { season: 5, episode: 10 },
};
// Same shape, synthetic: 22-minute episodes, S1 9 over 5 days and S2 8 over
// 2 days: 17 / 7 = 2.4/day, 1.2 standard episodes a day: level 1.
check("22 min, 9 in 5 days + 8 in 2 days", [...spread(1, 9, 0, 5), ...spread(2, 8, 500, 2)], { ...twoSeasons, runtime: 22 }, {
  pace: "in 7 days", level: 1,
});
// Four seasons binged to catch up (10 in 3 days each, 3.3/day: level 3), then the
// fifth weekly over 70 days: pooled, 50 in 82 days (0.6/day): no badge. The
// slow season drags the binged ones down; that is the price of pooling.
check("catch-up binge, then weekly", [
  ...spread(1, 10, 0, 3), ...spread(2, 10, 100, 3), ...spread(3, 10, 200, 3), ...spread(4, 10, 300, 3),
  ...spread(5, 10, 400, 70),
], fiveSeasons, { pace: "in 82 days", level: 0 });
// And the reverse: a fast season carries a slow one. S1 10 in a day, S2 10
// over 9 days (1.1/day alone, barely a binge): 20 in 10 days, 2/day: level 2.
check("fast season carries a slow one", [...spread(1, 10, 0, 0.5), ...spread(2, 10, 500, 9)], twoSeasons, { level: 2 });
// One binged season (10 in a day) and three weekly ones: 40 in 190 days.
check("one binged season of four", [
  ...spread(1, 10, 0, 0.5), ...spread(2, 10, 1000, 63), ...spread(3, 10, 3000, 63), ...spread(4, 10, 5000, 63),
], fiveSeasons, { level: 0 });
// A season a year as it aired, each 8 one-hour episodes in two days: the top.
check("a season a year, each in a weekend", [...spread(1, 8, 0, 2), ...spread(2, 8, 8760, 2)], { ...twoSeasons, runtime: 60 }, {
  count: "All 16 episodes", pace: "in 4 days", level: 4,
});
// Bulk-imported S1 is ignored on both sides: S2 alone (6 in 2 days: 3/day).
check("bulk S1, kindling S2", [...eps(1, [0, 0, 0, 0, 0, 0, 0, 0]), ...spread(2, 6, 100, 2)], twoSeasons, { level: 3 });
// S1 on fire on its own (8 in a day), S2 level 1 (8 over 5 days): pooled,
// 16 in 6 days (2.7/day): level 2, not the fire.
check("fire season + binged season", [...spread(1, 8, 0, 0.3), ...spread(2, 8, 200, 5)], twoSeasons, { level: 2 });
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

// "As it aired": weekly releases watched within a week of each air date.
{
  const DAYMS = 86_400_000;
  const A0 = Date.UTC(2026, 0, 5);
  const ymd = (ms) => new Date(ms).toISOString().slice(0, 10);
  // Air dates for `n` episodes, `gap` days apart from `startDay` days after A0.
  const airs = (n, gap, startDay = 0) =>
    Object.fromEntries(Array.from({ length: n }, (_, i) => [i + 1, ymd(A0 + (startDay + i * gap) * DAYMS)]));
  // Watches: episode i at its air date + offsetHours(i).
  const watchedAfter = (season, air, offsetHours) =>
    Object.entries(air).map(([ep, d], i) => ({
      season, episode: Number(ep), watchedAt: new Date(Date.parse(`${d}T00:00:00Z`) + offsetHours(i) * 3_600_000).toISOString(),
    }));
  const one = { seasons: [{ seasonNumber: 1, episodeCount: 8 }], lastAired: { season: 1, episode: 8 } };
  const aa = (name, watches, info, want) => {
    const st = showStats(watches, info);
    eq(name, { asAired: st.asAired, level: st.bingeLevel }, want);
  };
  const weekly = airs(8, 7);
  aa("aired: weekly, each the next evening", watchedAfter(1, weekly, () => 44), { ...one, airDatesBySeason: { 1: weekly } }, { asAired: true, level: 0 });
  aa("aired: no listing, not judged", watchedAfter(1, weekly, () => 44), one, { asAired: false, level: 0 });
  // A few hours before the UTC air date (a time zone ahead): still in window.
  aa("aired: hours before the air date", watchedAfter(1, weekly, () => -5), { ...one, airDatesBySeason: { 1: weekly } }, { asAired: true, level: 0 });
  // The 7th day after counts; the 8th doesn't.
  aa("aired: on the 7th day after", watchedAfter(1, weekly, () => 7 * 24 + 20), { ...one, airDatesBySeason: { 1: weekly } }, { asAired: true, level: 0 });
  aa("aired: on the 8th day after", watchedAfter(1, weekly, () => 8 * 24 + 1), { ...one, airDatesBySeason: { 1: weekly } }, { asAired: false, level: 0 });
  // All at once (one release day): never, even watched right away.
  const drop = airs(8, 0);
  aa("aired: all-at-once drop", watchedAfter(1, drop, (i) => 20 + i * 24), { ...one, airDatesBySeason: { 1: drop } }, { asAired: false, level: 1 });
  // Caught up months later in two days: binged, not as it aired.
  aa("aired: caught up later", watchedAfter(1, weekly, (i) => 4000 - i * 168 + i * 6), { ...one, airDatesBySeason: { 1: weekly } }, { asAired: false, level: 4 });
  // 6 of 8 in window (75%) qualifies; 5 of 8 doesn't.
  aa("aired: 6 of 8 on time", watchedAfter(1, weekly, (i) => (i < 6 ? 30 : 400)), { ...one, airDatesBySeason: { 1: weekly } }, { asAired: true, level: 0 });
  aa("aired: 5 of 8 on time", watchedAfter(1, weekly, (i) => (i < 5 ? 30 : 400)), { ...one, airDatesBySeason: { 1: weekly } }, { asAired: false, level: 0 });
  // Only 3 watched: can't be judged.
  aa("aired: 3 episodes, not judged", watchedAfter(1, weekly, () => 30).slice(0, 3), { ...one, airDatesBySeason: { 1: weekly } }, { asAired: false, level: 0 });
  // Show share: S1 as it aired (8), S2 caught up later (8): exactly half: yes.
  // (Binge pools both: 16 in ~51 days, no badge.)
  const w2 = airs(8, 7, 365);
  const two = { ...twoSeasons, airDatesBySeason: { 1: weekly, 2: w2 } };
  aa("aired: half the judged episodes", [...watchedAfter(1, weekly, () => 30), ...watchedAfter(2, w2, (i) => 3000 - i * 168 + i * 6)], two, { asAired: true, level: 0 });
  // S1 as it aired (8) of S1-S3 judged (24): no.
  const w3 = airs(8, 7, 730);
  const three = {
    seasons: [1, 2, 3].map((n) => ({ seasonNumber: n, episodeCount: 8 })),
    lastAired: { season: 3, episode: 8 },
    airDatesBySeason: { 1: weekly, 2: w2, 3: w3 },
  };
  aa("aired: a third of the judged episodes", [
    ...watchedAfter(1, weekly, () => 30),
    ...watchedAfter(2, w2, (i) => 3000 - i * 168 + i * 6),
    ...watchedAfter(3, w3, (i) => 3000 - i * 168 + i * 6),
  ], three, { asAired: false, level: 0 });
}

// Watch range: earliest and latest first-watch of the counted episodes.
function eq(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}: ${JSON.stringify(got)}${ok ? "" : `  want ${JSON.stringify(want)}`}`);
}
{
  const s = showStats([...eps(1, [5, 1, 30]), { season: 1, episode: 1, watchedAt: at(2000) }], tenEps);
  eq("range: first watches, rewatch ignored", [s.firstWatchedAt, s.lastWatchedAt], [at(1), at(30)]);
  const sp = showStats([...eps(0, [-500]), ...eps(1, [3, 9])], twoSeasons);
  eq("range: specials not counted", [sp.firstWatchedAt, sp.lastWatchedAt], [at(3), at(9)]);
  const bad = showStats([{ season: 1, episode: 1, watchedAt: "" }, ...eps(1, [4], 2)], tenEps);
  eq("range: unparseable time ignored", [bad.firstWatchedAt, bad.lastWatchedAt], [at(4), at(4)]);
  const none = showStats([{ season: 1, episode: 1, watchedAt: "" }], tenEps);
  eq("range: no times", [none.firstWatchedAt, none.lastWatchedAt], [null, null]);
}
// Undated logs ("Date unknown": no watchedAt): they count toward the episode
// count and completion, never toward a span, pace, binge or "as it aired";
// and an undated watch is an episode's FIRST watch, so a dated one is a rewatch.
{
  const u = (season, episode) => ({ season, episode, watchedAt: "" });
  const only = showStats([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((e) => u(1, e)), tenEps);
  eq("undated only: complete, no pace/badge/range",
    { count: countLabel(only), complete: only.complete, pace: only.paceMs, level: only.bingeLevel, asAired: only.asAired, range: [only.firstWatchedAt, only.lastWatchedAt] },
    { count: "All 10 episodes", complete: true, pace: null, level: 0, asAired: false, range: [null, null] });
  eq("undated only: no range lines", watchRangeLines(only.firstWatchedAt, only.lastWatchedAt, new Date()), null);
  const some = showStats([u(1, 1), u(1, 2), ...eps(1, [0, 1, 2, 3], 3)], tenEps);
  eq("undated + dated: counted, only dated timed",
    { count: countLabel(some), pace: some.paceMs === null ? null : paceLabel(some.paceMs), level: some.bingeLevel, range: [some.firstWatchedAt, some.lastWatchedAt] },
    { count: "6 of 10 episodes", pace: "in a day", level: 4, range: [at(0), at(3)] });
  // E1-E4 first watched undated, rewatched in one night: no pace from the
  // rewatches (they are not first watches).
  const re = showStats([u(1, 1), u(1, 2), u(1, 3), u(1, 4), ...eps(1, [0, 1, 2, 3])], tenEps);
  eq("undated first, dated rewatch ignored",
    { count: countLabel(re), pace: re.paceMs, level: re.bingeLevel, range: [re.firstWatchedAt, re.lastWatchedAt] },
    { count: "4 of 10 episodes", pace: null, level: 0, range: [null, null] });
  // Order doesn't matter: the dated watch listed first still loses to the undated one.
  const re2 = showStats([...eps(1, [0, 1, 2, 3]), u(1, 1), u(1, 2), u(1, 3), u(1, 4)], tenEps);
  eq("undated first regardless of order", [re2.paceMs, re2.firstWatchedAt], [null, null]);
  // As it aired: weekly episodes with undated first watches are not judged.
  const weeklyU = { 1: "2026-01-05", 2: "2026-01-12", 3: "2026-01-19", 4: "2026-01-26" };
  const aired4 = { seasons: [{ seasonNumber: 1, episodeCount: 4 }], lastAired: { season: 1, episode: 4 }, airDatesBySeason: { 1: weeklyU } };
  const au = showStats([u(1, 1), u(1, 2), u(1, 3), u(1, 4)], aired4);
  eq("undated: not judged as it aired", [au.asAired, au.complete], [false, true]);
}

const wrLines = (st) => watchRangeLines(
  st.firstWatchedAt && { watchedAt: st.firstWatchedAt, watchedAtPrecision: st.firstWatchedPrecision },
  st.lastWatchedAt && { watchedAt: st.lastWatchedAt, watchedAtPrecision: st.lastWatchedPrecision },
  new Date("2026-12-03T20:00:00Z"),
);
// Coarse first watches (watchedAtPrecision): month / year ones count like
// undated ones (count, completion) and time nothing, but bound the range at
// their precision; day ones time at day resolution.
{
  const yr = (season, episode, y) => ({ season, episode, watchedAt: new Date(y, 0, 1).toISOString(), watchedAtPrecision: "year" });
  const mo = (season, episode, y, m) => ({ season, episode, watchedAt: new Date(y, m, 1).toISOString(), watchedAtPrecision: "month" });
  const dy = (season, episode, y, m, d) => ({ season, episode, watchedAt: new Date(y, m, d).toISOString(), watchedAtPrecision: "day" });
  // All ten first watched "in 2019" (stored Jan 1 2019 00:00): one minute,
  // but no bulk-mark judgement, pace or badge from the fake timestamps.
  const allYear = showStats([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((e) => yr(1, e, 2019)), tenEps);
  eq("year-only: complete, no pace/badge, range at its precision",
    { count: countLabel(allYear), complete: allYear.complete, pace: allYear.paceMs, level: allYear.bingeLevel, range: wrLines(allYear) },
    { count: "All 10 episodes", complete: true, pace: null, level: 0, range: ["2019"] });
  // Partly coarse: E1-E6 month-precision (Mar 2021), E7-E10 exact in one
  // night. Pace/badge only from the four exact ones; range "Mar 2021 –".
  const part = showStats([...[1, 2, 3, 4, 5, 6].map((e) => mo(1, e, 2021, 2)), ...eps(1, [0, 1, 2, 3], 7)], tenEps);
  eq("month + exact: counted, only exact timed",
    { count: countLabel(part), pace: part.paceMs === null ? null : paceLabel(part.paceMs), level: part.bingeLevel, range: wrLines(part), firstP: part.firstWatchedPrecision, lastP: part.lastWatchedPrecision ?? null },
    { count: "All 10 episodes", pace: "in a day", level: 4, range: ["Mar 2021 –", "Jan 5"], firstP: "month", lastP: null });
  // Two coarse watches only: no span at all (a fake Jan 1 to Mar 1 would read
  // as "in 59 days").
  const two = showStats([yr(1, 1, 2019), mo(1, 2, 2019, 2)], tenEps);
  eq("year + month only: no pace", [two.paceMs, two.bingeLevel, wrLines(two)], [null, 0, ["2019 –", "Mar 2019"]]);
  // Day precision times at day resolution: ten days, one a day.
  const days = showStats([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((e) => dy(1, e, 2025, 4, e)), tenEps);
  eq("day precision: dated at day resolution",
    { pace: days.paceMs === null ? null : paceLabel(days.paceMs), level: days.bingeLevel, range: wrLines(days) },
    { pace: "in 9 days", level: 1, range: ["May 1 –", "May 10 2025"] });
  // An earlier coarse watch is the first watch; a later exact one a rewatch.
  const re = showStats([...eps(1, [0, 1, 2, 3]), yr(1, 1, 2019), yr(1, 2, 2019), yr(1, 3, 2019), yr(1, 4, 2019)], tenEps);
  eq("year-precision first, exact rewatch ignored", [re.paceMs, re.bingeLevel, re.firstWatchedPrecision, re.lastWatchedPrecision], [null, 0, "year", "year"]);
  // An exact watch BEFORE a coarse one stays the first watch.
  const ex = showStats([{ season: 1, episode: 1, watchedAt: "2018-06-01T20:00:00.000Z" }, yr(1, 1, 2019)], tenEps);
  eq("exact earlier than coarse stays first", [ex.firstWatchedAt, ex.firstWatchedPrecision ?? null], ["2018-06-01T20:00:00.000Z", null]);
  // As it aired: month-precision first watches are never judged.
  const weeklyC = { 1: "2026-01-05", 2: "2026-01-12", 3: "2026-01-19", 4: "2026-01-26" };
  const airedC = { seasons: [{ seasonNumber: 1, episodeCount: 4 }], lastAired: { season: 1, episode: 4 }, airDatesBySeason: { 1: weeklyC } };
  const ac = showStats([1, 2, 3, 4].map((e) => mo(1, e, 2026, 0)), airedC);
  eq("month precision: not judged as it aired", [ac.asAired, ac.complete], [false, true]);
}

// Formatting, in America/Los_Angeles, "now" = Dec 3 2026.
const NOW = new Date("2026-12-03T20:00:00Z");
const wr = (a, b) => watchRangeLines(a, b, NOW);
eq("fmt: one day", wr("2026-11-27T18:00:00Z", "2026-11-28T05:00:00Z"), ["Nov 27"]);
eq("fmt: one day, past year", wr("2024-11-27T18:00:00Z", "2024-11-27T19:00:00Z"), ["Nov 27 2024"]);
eq("fmt: same month", wr("2026-11-16T18:00:00Z", "2026-11-27T18:00:00Z"), ["Nov 16 –", "Nov 27"]);
eq("fmt: same year", wr("2026-06-22T18:00:00Z", "2026-11-01T18:00:00Z"), ["Jun 22 –", "Nov 1"]);
eq("fmt: same year, past", wr("2024-06-22T18:00:00Z", "2024-11-01T18:00:00Z"), ["Jun 22 –", "Nov 1 2024"]);
eq("fmt: across years", wr("2024-06-22T18:00:00Z", "2025-11-01T18:00:00Z"), ["Jun 22 2024 –", "Nov 1 2025"]);
eq("fmt: across into this year", wr("2025-12-30T18:00:00Z", "2026-01-02T18:00:00Z"), ["Dec 30 2025 –", "Jan 2 2026"]);
// The viewer's zone decides the day: 07:30Z on Nov 27 is still Nov 26 in LA.
eq("fmt: local day", wr("2026-11-27T07:30:00Z", "2026-11-27T07:30:00Z"), ["Nov 26"]);
eq("fmt: local new year", wr("2026-01-01T05:00:00Z", "2026-01-01T06:00:00Z"), ["Dec 31 2025"]);
eq("fmt: missing", wr(null, "2026-11-27T18:00:00Z"), null);
eq("fmt: invalid", wr("nope", "2026-11-27T18:00:00Z"), null);
eq("fmt: reversed", wr("2026-11-27T18:00:00Z", "2026-11-16T18:00:00Z"), ["Nov 16 –", "Nov 27"]);
// Coarse ends show only what is known.
const Y = (y) => ({ watchedAt: new Date(y, 0, 1).toISOString(), watchedAtPrecision: "year" });
const Mo = (y, m) => ({ watchedAt: new Date(y, m, 1).toISOString(), watchedAtPrecision: "month" });
const Dy = (y, m, d) => ({ watchedAt: new Date(y, m, d).toISOString(), watchedAtPrecision: "day" });
eq("fmt coarse: year to month", wr(Y(2019), Mo(2021, 2)), ["2019 –", "Mar 2021"]);
eq("fmt coarse: one year", wr(Y(2019), Y(2019)), ["2019"]);
eq("fmt coarse: one month", wr(Mo(2021, 2), Mo(2021, 2)), ["Mar 2021"]);
eq("fmt coarse: month to a day this year", wr(Mo(2021, 2), "2026-11-01T18:00:00Z"), ["Mar 2021 –", "Nov 1"]);
eq("fmt coarse: exact to year (reversed input)", wr(Y(2026), "2025-06-22T18:00:00Z"), ["Jun 22 2025 –", "2026"]);
eq("fmt coarse: day precision is a day", wr(Dy(2026, 10, 16), Dy(2026, 10, 27)), ["Nov 16 –", "Nov 27"]);

// /history grouping: undated rows (Episodes, or a Shows row with only undated
// logs) form one last group, "Date unknown", with no stamp; without the
// label they are dropped (the old behaviour, still the default).
{
  const rows = [
    { id: "u1", at: "" },
    { id: "d1", at: "2026-12-03T18:00:00Z" },
    { id: "u2", at: "nope" },
    { id: "d2", at: "2025-06-01T18:00:00Z" },
  ];
  const g = groupByTimeBucket(rows, (r) => r.at, NOW, UNDATED_LABEL);
  const last = g[g.length - 1];
  eq("groups: undated last, labelled, unstamped",
    { n: g.length, label: last.bucket.label, ids: last.rows.map((r) => r.item.id), stamps: last.rows.map((r) => r.stamp) },
    { n: 3, label: "Date unknown", ids: ["u1", "u2"], stamps: ["", ""] });
  eq("groups: dated ones keep their buckets", g.slice(0, 2).map((x) => x.rows.map((r) => r.item.id)), [["d1"], ["d2"]]);
  eq("groups: without a label undated rows are dropped", groupByTimeBucket(rows, (r) => r.at, NOW).flatMap((x) => x.rows.map((r) => r.item.id)), ["d1", "d2"]);
  eq("groups: only undated", groupByTimeBucket([{ at: "" }], (r) => r.at, NOW, UNDATED_LABEL).map((x) => x.bucket.label), ["Date unknown"]);
}

// Binge stages: the picture each level gets, one fire growing (BingeBadge).
eq("stages: one per level", [0, 1, 2, 3, 4].map(bingeStage), [null, "smoldering", "flickering", "kindling", "fire"]);
eq("stages: no level, no stage", [undefined, null, NaN, -1, 0.5].map(bingeStage), [null, null, null, null, null]);
eq("stages: past the top is still the fire", bingeStage(7), "fire");
eq("stages: the fire is the top stage", BINGE_STAGES[BINGE_STAGES.length - 1], "fire");
// Old ?binge= values keep their pictures: kindling is the lopsided small
// fire (now level 3), fire the big one (now level 4).
eq("stages: old names keep their pictures", [bingeStage(3), bingeStage(4)], ["kindling", "fire"]);
eq("constants: 45-minute episodes, levels from 1/2/3/4 a day",
  [BINGE_STANDARD_EPISODE_MINUTES, [...BINGE_LEVEL_MIN]], [45, [1, 2, 3, 4]]);
// The docs' worked examples, as stages (minutes watched, days).
eq("stages: worked examples",
  [
    bingeLevel(10 * 60, 20), // 10 hour-long over 20 days: 0.7 a day
    bingeLevel(4 * 60, 4), // one hour-long a day: 1.3
    bingeLevel(10 * 60, 5), // 10 hour-long over 5 days: 2.7
    bingeLevel(10 * 45, 3), // 10 of 45 min over 3 days: 3.3
    bingeLevel(8 * 60, 2), // 8 hour-long over 2 days: 5.3
    bingeLevel(10 * 22, 2), // sitcom, 5 a day: 2.4
    bingeLevel(4 * 22, 4), // one sitcom episode a day: 0.5
  ].map(bingeStage),
  [null, "smoldering", "flickering", "kindling", "fire", "flickering", null]);
eq("level: exact edges", [45, 46, 90, 135, 180].map((m) => bingeLevel(m, 1)), [0, 1, 2, 3, 4]);
eq("level: nothing timed", [bingeLevel(0, 3), bingeLevel(100, 0)], [0, 0]);
// The stage never shrinks as the rate grows, whatever the runtime.
{
  const order = (st) => (st === null ? 0 : BINGE_STAGES.indexOf(st) + 1);
  let bad = [];
  for (const minutes of [11, 22, 45, 60]) {
    let prev = 0;
    for (let eps = 4; eps <= 40; eps++) {
      const st = order(bingeStage(bingeLevel(eps * minutes, 4)));
      if (st < prev) bad.push([minutes, eps]);
      prev = st;
    }
  }
  eq("stages: grow with the rate", bad, []);
}

console.log(failed ? `\n${failed} FAILED` : "\nall passed");
process.exit(failed ? 1 : 0);
