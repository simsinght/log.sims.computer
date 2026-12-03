# Badges: what counts as "binged"

The /history Shows view marks a show with a badge when it was binged: amber
"binged", red "binged", or the word on a small fire. This page is for anyone
who looks at a badge (or a missing one) and disagrees. The code is
`src/lib/showStats.ts`; `scripts/show-stats-check.mjs` pins every rule below
with cases.

## The rules, as implemented

**What counts.** Only each episode's *first* watch; rewatches never count.
Regular seasons only (season 1 and up); specials count only for a show where
nothing but specials was watched. A watch with no usable time counts toward
"8 of 10 episodes" but never toward timing.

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

| level | look | rule |
|---|---|---|
| 0 | none | rate <= `BINGE_L1_PER_DAY` (1) |
| 1 | amber "binged" | rate > 1 |
| 2 | red "binged" | rate >= `BINGE_L2_PER_DAY` (3) |
| 3 | fire | rate >= `BINGE_L3_PER_DAY` (4), or >= `BINGE_L3_HOURS_PER_DAY` (3) hours a day |

With the short-episode weight, a sitcom season needs more than 2 a day for
level 1, 6 for level 2, 8 for level 3 (or 3 hours a day).

**A show's level.** The highest level L such that the qualifying seasons at
level L or above hold at least `BINGE_SHARE` (0.5) of all qualifying seasons'
episodes; otherwise none. Exactly half is enough.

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
the episodes of the seasons that could be judged. Next to a plain "binged" it
shows too; next to the fire it is left off.

## Why it works this way

- **Levels settle an argument.** A friend's position: bingeing is watching a
  bunch at once, and 8 one-hour episodes in 2 days clearly is one. The
  owner's: people have jobs, so averaging more than one episode a day should
  earn a badge. Both are kept: the lenient bar earns the plain badge, the
  friend's kind of binge earns the fire.
- **Short episodes weigh less.** One 22-minute episode a day is not bingeing,
  so two short episodes count as one. The hours-per-day route to the top level
  is there so long episodes count for more than sitcom ones.
- **Per season, gaps ignored.** A show watched one season a year as it aired,
  each season in a weekend, was binged every time; the year between seasons
  says nothing about how it was watched.
- **Share of episodes, not one pooled rate.** Pooling let one slow season
  erase several binged ones (four seasons binged to catch up, then a fifth
  watched weekly as it aired, used to get nothing). Taking the level at least
  half the judged episodes were watched at fixes that, and one binged season
  doesn't brand a mostly-weekly show either.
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
- **Amber:** 10 one-hour episodes over 5 days (2 a day).
- **Red:** 10 forty-five-minute episodes over 3 days (3.3 a day, 2.5 hours a
  day).
- **Fire:** 8 one-hour episodes over 2 days (4 a day, 4 hours a day).
- **Sitcom:** 10 twenty-two-minute episodes over 2 days is 5 a day, weighted
  to 2.5: amber, not red.
- **Mixed show:** four 10-episode seasons, each in 3 days (red), then a fifth
  over 70 days (none): 40 of 50 episodes are red, so the show is red.

## Ideas for later

- A binge count on the profile page (the owner's idea, 3 Dec 2026; not
  scheduled).
- An in-app explanation reachable from the badge.
- Viewer-adjustable thresholds are deliberately not planned.
