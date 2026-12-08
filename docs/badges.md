# Badges: what counts as "binged"

The /history Shows view marks a show with a badge when it was binged: the
word "binged" drawn as one fire growing through three stages: smoldering
(the word smoking), kindling flames, then the full fire. This page is for anyone
who looks at a badge (or a missing one) and disagrees. The code is
`src/lib/showStats.ts`; `scripts/show-stats-check.mjs` pins every rule below
with cases.

## The rules, as implemented

**What counts.** Only each episode's *first* watch; rewatches never count.
Regular seasons only (season 1 and up); specials count only for a show where
nothing but specials was watched. A watch with no usable time (a log marked
"Date unknown", which has no `watchedAt`) counts toward "8 of 10 episodes"
and completion but never toward timing, and it is that episode's first watch
(earlier than any dated one), so a later dated watch of it is a rewatch. A
show or season watched only undated has no date range, pace or badge.
A first watch known only to the month or year (`watchedAtPrecision`
`"month"` / `"year"`) is treated the same way for timing: it counts, but its
stored instant (the 1st of the month, Jan 1) is a placeholder, so it never
feeds a span, pace, binge level or "as it aired", and a season whose first
watches are all coarse gets no pace line or badge. It does bound the date
range, shown at its precision ("2019 –", "Mar 2021"). A day-precision first
watch (stored as that day's local midnight) times at day resolution like any
dated one.

**Bulk marks are left out.** A season is dropped from pace and binge (not from
the count) when it looks bulk-marked, i.e. imported or "mark season watched":
- first watches sharing one clock minute add up to more than one day's
  viewing: count x runtime > `BULK_MAX_HOURS` (6 h), or, with no runtime
  known, `BULK_FALLBACK_EPISODES` (8) or more in that minute; or
- the season's span is shorter than (n - 1) episodes back to back at
  `RUNTIME_SHARE` (0.75) of their runtime, or `FALLBACK_MINUTES` (10) each
  when the runtime is unknown.

**"in N days".** Per season, the time from its first to its last first-watch;
the show's figure is the sum over seasons (rounded, at least "a day"). Gaps
between seasons never count.

**A season's rate.** A season qualifies with at least `BINGE_MIN_EPISODES`
(4) timed, plausible first watches. Its rate is episodes per day of its span;
a span under a day counts as one day. When the season's runtime is known and
under `SHORT_EPISODE_MINUTES` (30), each episode counts as
`SHORT_EPISODE_WEIGHT` (0.5) toward the rate. Hours per day is its episodes'
runtime over the same days (only when the runtime is known).

**A season's level.**

| level | stage (`bingeStage`) | look | rule |
|---|---|---|---|
| 0 | none | none | rate <= `BINGE_L1_PER_DAY` (1) |
| 1 | smoldering | the word glowing warm, one thin curl of smoke rising off it, now and then a spark | rate > 1 |
| 2 | kindling | a lopsided little fire under the word, low on the left and building to tall tongues on the right, a curl of smoke off the tallest | rate >= `BINGE_L2_PER_DAY` (3) |
| 3 | fire | the word on a fire | rate >= `BINGE_L3_PER_DAY` (4), or >= `BINGE_L3_HOURS_PER_DAY` (3) hours a day |

With the short-episode weight, a sitcom season needs more than 2 a day for
level 1, 6 for level 2, 8 for level 3 (or 3 hours a day). The stages are only
pictures of the levels: they add no thresholds. The smoke rises, sways and
dissolves, the kindling flickers; under `prefers-reduced-motion` they hold
still, the smoke as a faint curl, and the sparks stay hidden. The fire itself is static, as it always
was.

/history's filter sheet explains the levels behind the (i) beside "Binge":
one line per stage, written from the `BINGE_L*` constants (HistoryControls'
`STAGE_RULES`), so they follow any change here. They leave out the
short-episode weight and the 4-episode season minimum, to stay three lines.

**A show's level.** The same table, applied once to the qualifying seasons
pooled: their episodes over their spans summed (each season's own span, a
span under a day counting as one day; the time between seasons never
counts). The short-episode weight applies when the pooled episodes' average
runtime is known and under 30 minutes; hours per day only when every pooled
season's runtime is known. The Seasons view shows each season's own level
from the same rules, so a show's badge and its seasons' badges can differ.

**"as it aired".** A separate, cool-blue badge (`AS_AIRED_LABEL`, wording
provisional) for watching along with the release rather than bingeing. A
season qualifies when its episodes' TMDB air dates span at least
`AS_AIRED_MIN_RELEASE_DAYS` (21) days (an all-at-once drop never does), at
least `AS_AIRED_MIN_EPISODES` (4) watched episodes have both an air date and a
timed first watch, and at least `AS_AIRED_IN_WINDOW_SHARE` (0.75) of those were
first watched within `AS_AIRED_WINDOW_DAYS` (7) days after their air date (or
up to `AS_AIRED_EARLY_DAYS`, 1, before it, for time zones; air dates are
calendar days compared in UTC). A bulk-marked season never qualifies. The
show gets it when qualifying seasons hold at least `AS_AIRED_SHARE` (0.5) of
the episodes of the seasons that could be judged. Next to the smoldering or kindling stage it
shows too; next to the fire it is left off.

## Why it works this way

- **Levels settle an argument.** A friend's position: bingeing is watching a
  bunch at once, and 8 one-hour episodes in 2 days clearly is one. The
  owner's: people have jobs, so averaging more than one episode a day should
  earn a badge. Both are kept: the lenient bar earns the smoldering smoke, the
  friend's kind of binge earns the fire.
- **Short episodes weigh less.** One 22-minute episode a day is not bingeing,
  so two short episodes count as one. The hours-per-day route to the top level
  is there so long episodes count for more than sitcom ones.
- **Per season, gaps ignored.** A show watched one season a year as it aired,
  each season in a weekend, was binged every time; the year between seasons
  says nothing about how it was watched.
- **One pooled rate for the show, per-season badges beside it.** For a
  while the show took the level at least half its episodes were watched at
  (by season). That left a show with one quick season and one slower one
  unbadged when, taken whole, it was plainly watched quickly (Adults: 17
  short episodes in about a week). The owner wants the show badge to answer
  "how fast did I get through this show", so it pools. The honest cost:
  pooling lets one fast season carry a slow one, and lets one slow season
  drag several binged ones down (four seasons binged to catch up, then a
  fifth watched weekly as it aired, gets nothing). The Seasons view is where
  the per-season truth shows: each season there gets its own badge from the
  same rules.
- **"As it aired" is its own thing.** Watching weekly as episodes come out
  isn't bingeing and isn't slow either; it gets its own badge instead of
  counting against a binge.
- **Logging habits.** Logging a night's episodes together, in the same minute,
  is normal use, so a same-minute cluster only counts as a bulk mark when it
  couldn't be one day's viewing. Imports and "mark season watched" are left
  out rather than guessed at.

**Known soft spots.**
- A span under a day counts as one day, so four episodes in one evening reach
  the top level.
- The time a watch was *logged* stands in for when it was watched.
- Runtimes come from TMDB and can be missing; without one, the short-episode
  weight and the hours rule don't apply and the bulk-mark guard is cruder.

## Worked examples (round numbers)

- **None:** 10 episodes over 20 days (0.5 a day).
- **Smoldering:** 10 one-hour episodes over 5 days (2 a day).
- **Kindling:** 10 forty-five-minute episodes over 3 days (3.3 a day, 2.5 hours a
  day).
- **Fire:** 8 one-hour episodes over 2 days (4 a day, 4 hours a day).
- **Sitcom:** 10 twenty-two-minute episodes over 2 days is 5 a day, weighted
  to 2.5: smoldering, not kindling.
- **Two short seasons (Adults):** 22-minute episodes, season 1 nine over
  about 5 days, season 2 eight over about 2 days. Pooled: 17 over 7 days is
  2.4 a day, weighted to 1.2: smoldering. In the Seasons view season 1 alone is
  0.9 a day weighted (no badge) and season 2 is 1.9 (smoldering).
- **Fast carries slow:** season 1 ten episodes in a day, season 2 ten over 9
  days: 20 over 10 days is 2 a day, smoldering, though season 2 on its own is
  barely over the line.
- **Slow drags fast:** four 10-episode seasons, each in 3 days (kindling on their
  own), then a fifth over 70 days: 50 over 82 days is 0.6 a day, no show
  badge. The Seasons view still shows the four kindling seasons.

## Ideas for later

- A binge count on the profile page (the owner's idea, 3 Dec 2026; not
  scheduled).
- An in-app explanation reachable from the badge.
- Viewer-adjustable thresholds are deliberately not planned.
