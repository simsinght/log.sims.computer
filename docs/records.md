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
- `mediaType` is an open set (`knownValues` `movie`, `tv`). Readers skip a watch or shared-watchlist record whose `mediaType` they don't know rather than guess.
- `watchedAt` is optional: a watch record without it means **watched, date unknown** ("I saw that years ago"). It is written without the field (never `null` or `""`); readers read it as `""`. Such a watch counts fully as watched (shelf, ticks, progress, next episode, completion), is placed on no timeline (History's last group, "Date unknown"; no date range, pace or badge; never "recent"), and counts as **earlier than any dated watch** of the same thing, so a dated watch of it is the rewatch and its "first watched" date is blank. The app's log sheet offers it as a third "When" option; the edit sheet can set or clear it. A Trakt play with no usable date imports this way (see `traktWatchedAt` in `src/lib/import/parse.ts`).
- `note` allows up to 3000 graphemes / 30000 bytes in the lexicon; the app's own editors still stop at 300 graphemes, and no reader cuts a longer note.

## Lexicon sources

Vendored copies live in `lexicons/`. `social.popfeed.feed.*` shapes were verified against the Popfeed developer's live repo (2026-07-25) after the vendored snapshot proved stale — notable divergences: no status/startedAt/completedAt fields, TV identified by `tmdbId` (not `tmdbTvSeriesId`), media-specific list types. Popfeed also has `social.popfeed.feed.review` (integer rating 1–10) — not yet adopted; ratings are out of scope for now.

`tv_show_watchlist` is our own coinage, not a value seen in the wild. As of 2026-08-15 the Popfeed developer's repo (did:plc:6hbqm2oftpotwuw7gvvrui3i) exposes a `movie_watchlist` but **no** TV watchlist, and the `listType` field is a free-form string with no enum. Popfeed's watchlist naming is `<creativeWorkType>_watchlist` (the movie `creativeWorkType` is `movie` → `movie_watchlist`), so the TV analogue of `creativeWorkType: tv_show` is `tv_show_watchlist`. Adopt Popfeed's exact value verbatim if one ever appears live.
