# Badges: what counts as "binged"

The /history Shows view marks a show with a badge when it was binged: the
word "binged" drawn as one fire growing through four stages: smoldering
(the word smoking), flickering (the fire catching), kindling, then the full
fire. This page is for anyone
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
(4) timed, plausible first watches. Its rate is in **standard episodes a
day**: the minutes those episodes run (the season's runtime per episode, or
`BINGE_STANDARD_EPISODE_MINUTES`, 45, when the runtime is unknown) divided by
45, per day of the season's span; a span under a day counts as one day. So
an hour-long episode counts as 1.33, a 22-minute one as about half, and an
episode of unknown length as exactly one.

**A season's level.** From `BINGE_LEVEL_MIN` (1, 2, 3, 4): level 1 is
strictly more than the first figure, the others from their figure on.

| level | stage (`bingeStage`, the `?binge=` value) | look | standard episodes a day | runtime a day |
|---|---|---|---|---|
| 0 | none | none | <= 1 | up to 45 min |
| 1 | smoldering | the word glowing warm, one thin curl of smoke rising off it, now and then a spark | > 1 | more than 45 min |
| 2 | flickering | the fire catching: a small ember bed under the end of the word, three little tongues growing to the right, the tallest licking up past the "d", the same curl of smoke off it | >= 2 | 1 h 30 |
| 3 | kindling | a lopsided little fire under the word, low on the left and building to tall tongues on the right, a curl of smoke off the tallest | >= 3 | 2 h 15 |
| 4 | fire | the word on a fire | >= 4 | 3 h |

Rough equivalents: hour-long episodes need more than 0.75 a day for level 1
(so one a day earns it), 1.5 for level 2, 2.25 for 3, 3 for 4; a 22-minute
sitcom needs more than about 2 a day, then 4.1, 6.2 and 8.2. The stages are
only pictures of the levels: they add no thresholds. The smoke rises, sways
and dissolves, the two small fires flicker; under `prefers-reduced-motion`
they hold still, the smoke as a faint curl, and the sparks stay hidden. The
fire itself is static, as it always was.

The stage names are tied to their pictures, not to level numbers: when the
fourth level came in, the new picture (flickering) went in between, so the
lopsided small fire kept the name "kindling" and the big fire "fire", and
older `?binge=kindling` / `?binge=fire` links still filter to the drawing
they showed.

/history's filter sheet explains the levels behind the (i) beside "Binge":
one line per stage ("More than 1 episode a day", "2+ episodes a day", "3+",
"4+") and one small line under them, "An episode counts as 45 minutes.", all
written from `BINGE_LEVEL_MIN` and `BINGE_STANDARD_EPISODE_MINUTES`
(HistoryControls' `STAGE_RULES`), so they follow any change here. They leave
out the 4-episode season minimum, to stay short. The sheet's segmented row is
"Any" plus the four stages' artwork, in one row at phone width.

**A show's level.** The same table, applied once to the qualifying seasons
pooled: their standard episodes (each season's own runtime, or 45 minutes
where unknown) over their spans summed (each season's own span, a span under
a day counting as one day; the time between seasons never counts). The
Seasons view shows each season's own level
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
the episodes of the seasons that could be judged. Next to the smoldering,
flickering or kindling stage it shows too; next to the fire it is left off.

## Why it works this way

- **Levels settle an argument.** A friend's position: bingeing is watching a
  bunch at once, and 8 one-hour episodes in 2 days clearly is one. The
  owner's: people have jobs, so averaging more than one episode a day should
  earn a badge. Both are kept: the lenient bar earns the smoldering smoke, the
  friend's kind of binge earns the fire.
- **One unit: the standard episode (chosen by the owner, 8 Dec 2026).** The
  rule before it counted episodes a day (three levels at > 1, 3 and 4 a day),
  with short episodes (under 30 minutes) weighing half, and the top level
  also reachable at 3 hours a day. That mixed episodes and hours with an
  "or", and for hour-long shows it made the middle level unreachable: 3
  hour-long episodes a day is already 3 hours, so they jumped from level 1
  straight to the fire (on the owner's log only 1 of 76 hour-long seasons sat
  in the middle). Counting everything as 45-minute standard episodes gives
  one rate that already weighs long episodes up and short ones down, with no
  special cases, and four evenly spaced levels (1, 2, 3, 4 a day). The new
  middle picture (flickering) was drawn for it. The comparison that settled
  it, on the owner's log: shows 118 / 12 / 6 / 7 / 11 at levels 0-4,
  seasons 333 / 32 / 19 / 14 / 36.
- **One long episode a day earning level 1 is intended.** An hour-long
  episode is 1.33 standard ones, so one a day smolders; a 22-minute one a
  day does not.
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
- Runtimes come from TMDB and can be missing; without one an episode counts
  as exactly one standard episode (45 minutes) and the bulk-mark guard is
  cruder.

## Worked examples (round numbers)

- **None:** 10 hour-long episodes over 20 days (0.7 a day). One 22-minute
  episode a day (0.5).
- **Smoldering:** one hour-long episode a day (1.3 a day).
- **Flickering:** 10 one-hour episodes over 5 days (2.7 a day).
- **Kindling:** 10 forty-five-minute episodes over 3 days (3.3 a day).
- **Fire:** 8 one-hour episodes over 2 days (5.3 a day).
- **Sitcom:** 10 twenty-two-minute episodes over 2 days is 5 a day, 2.4
  standard: flickering.
- **Two short seasons (Adults):** 22-minute episodes, season 1 nine over
  about 5 days, season 2 eight over about 2 days. Pooled: 17 over 7 days is
  2.4 a day, 1.2 standard: smoldering. In the Seasons view season 1 alone is
  0.9 (no badge) and season 2 is 1.9 (smoldering).
- **Fast carries slow:** season 1 ten 45-minute episodes in a day, season 2
  ten over 9 days: 20 over 10 days is 2 a day, flickering, though season 2 on
  its own is barely over the line.
- **Slow drags fast:** four 10-episode seasons of 45 minutes, each in 3 days
  (kindling on their own), then a fifth over 70 days: 50 over 82 days is 0.6
  a day, no show badge. The Seasons view still shows the four kindling
  seasons.

## Ideas for later

- A binge count on the profile page (the owner's idea, 3 Dec 2026; not
  scheduled).
- An in-app explanation reachable from the badge.
- Viewer-adjustable thresholds are deliberately not planned.
