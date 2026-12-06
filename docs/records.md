# Record model

How watch history is stored in the user's PDS. Interoperates with [Popfeed](https://popfeed.social); shapes were confirmed against live Popfeed repos, not just vendored lexicons (see SPEC.md → Lexicons).

```mermaid
flowchart TB
  subgraph repo ["Records in the user's PDS repo"]
    LIST["social.popfeed.feed.list<br/>watched_movies · currently_watching_tv_shows · watched_tv_shows<br/>movie_watchlist · tv_show_watchlist"]
    ITEM["social.popfeed.feed.listItem — one per work<br/>identifiers (tmdbId/imdbId) · display fields (posterUrl, genres, credits)<br/>watchedEpisodes for TV"]
    WATCH["at.stim.tv.log — one per play (the diary layer)<br/>watchedAt · tags · note · rewatch · season/episode"]
  end
  ITEM -->|listUri| LIST
  WATCH -->|"subject (strongRef, optional)<br/>work = tmdbId + mediaType"| ITEM
```

## Rules

- Anything Popfeed's lexicon can express lives in Popfeed records; `at.stim.tv.log` adds only what it can't (per-watch tags and notes).
- Watch status is **list membership** — there is no status field on listItems. Movies land in `watched_movies`; shows logged per-episode sit in `currently_watching_tv_shows` until fully watched.
- The **watchlist** is just another list: a show you mean to watch is a listItem in `tv_show_watchlist` (movies use `movie_watchlist`). Since a listItem is upserted per work on `identifiers.tmdbId` regardless of which list it's in, logging a watchlisted show's first episode rewrites that same record's `listType`/`listUri` into `currently_watching_tv_shows` — it *migrates* out of the watchlist in place rather than leaving a duplicate.
- Records store ids and Popfeed display fields, never other resolved metadata; titles are resolved via TMDB at read time.
- One listItem per work (upserted on `identifiers.tmdbId`); one watch record per play — rewatches are additional watch records, and TV episode plays append to the listItem's `watchedEpisodes`.
- A watch record names its work by `tmdbId` + `mediaType` (+ `season`/`episode` for TV), never by `subject`. The app still writes `subject` (a strongRef to the listItem at log time), but the lexicon makes it optional and readers never need it: the listItem can be re-written, moved between lists or deleted after the fact, so the ref may be stale or missing.
- **Private notes** (accounts that chose them in Settings, PDS with spaces): the note is not in the log but in an `at.stim.tv.note` record in the account's diary space, under the log's own rkey; the log in the public repo has no `note`. Where notes live is recorded in the public `at.stim.tv.settings/self` record. See [Lexicons §8](./lexicons.md#8-private-notes-and-the-settings-record-december-2026).
- `mediaType` is an open set (`knownValues` `movie`, `tv`). Readers skip a watch or shared-watchlist record whose `mediaType` they don't know rather than guess.
- `watchedAt` is optional: a watch record without it means **watched, date unknown** ("I saw that years ago"). It is written without the field (never `null` or `""`); readers read it as `""`. Such a watch counts fully as watched (shelf, ticks, progress, next episode, completion), is placed on no timeline (History's last group, "Date unknown"; no date range, pace or badge; never "recent"), and counts as **earlier than any dated watch** of the same thing, so a dated watch of it is the rewatch and its "first watched" date is blank. In the app it is the "Unknown" row of the "Earlier" picker's Year wheel (log and edit sheets). A Trakt play with no usable date imports this way (see `traktWatchedAt` in `src/lib/import/parse.ts`).
- `watchedAtPrecision` (optional; `knownValues` `year`, `month`, `day`) says how precisely `watchedAt` is known. Absent: `watchedAt` is exact (or the log is undated, if `watchedAt` is absent too). Present: `watchedAt` is the **start of that period in the logger's local time** (Jan 1 00:00 / the 1st 00:00 / the day's 00:00), written like every other `watchedAt` the app writes, as a UTC ISO instant (`toISOString()`, so `2019-01-01T08:00:00.000Z` for "2019" logged in Pacific time). It is never written without `watchedAt`. Readers (`src/lib/watchDate.ts`) treat an unknown value as exact and a precision on a log without a parseable `watchedAt` as undated. A coarse log sorts by its `watchedAt` like any other, and shows only what is known: "2019", "Mar 2019", or the date without a time (`formatWatchWhen`). History never files it under a heading that claims more: a month-precision log goes under its month (never a day heading), a year-precision one under its year (its own heading after that year's finer ones when the year isn't already a year heading). Month- and year-precision logs time nothing (no pace, binge, "as it aired", "Recently watched" or "3h ago"; see `docs/badges.md`); day-precision ones time at day resolution. The log sheet's "Earlier" picker sets it (Exact · Day · Month · Year, with an "Unknown" row after this year on the Year wheel for an undated log); the edit sheet can change it either way. `PUT /api/log/watch` treats `watchedAt` and its precision as one value: a new `watchedAt` without `watchedAtPrecision` (or with `null`) is exact and removes the field, and `watchedAt: null` removes both. Catch-up from a coarse log copies its `watchedAt` and precision onto every back-filled log. Viewers in a zone other than the logger's may see an adjacent day (or, near a boundary, month/year), since the instant carries no offset; a writer may include its offset in `watchedAt` (the lexicon's `datetime` allows it) if that ever matters.
- `note` allows up to 3000 graphemes / 30000 bytes in the lexicon; the app's own editors still stop at 300 graphemes, and no reader cuts a longer note.

## Lexicon sources

Vendored copies live in `lexicons/`. `social.popfeed.feed.*` shapes were verified against the Popfeed developer's live repo (2026-07-25) after the vendored snapshot proved stale — notable divergences: no status/startedAt/completedAt fields, TV identified by `tmdbId` (not `tmdbTvSeriesId`), media-specific list types. Popfeed also has `social.popfeed.feed.review` (integer rating 1–10) — not yet adopted; ratings are out of scope for now.

`tv_show_watchlist` is our own coinage, not a value seen in the wild. As of 2026-08-15 the Popfeed developer's repo (did:plc:6hbqm2oftpotwuw7gvvrui3i) exposes a `movie_watchlist` but **no** TV watchlist, and the `listType` field is a free-form string with no enum. Popfeed's watchlist naming is `<creativeWorkType>_watchlist` (the movie `creativeWorkType` is `movie` → `movie_watchlist`), so the TV analogue of `creativeWorkType: tv_show` is `tv_show_watchlist`. Adopt Popfeed's exact value verbatim if one ever appears live.
