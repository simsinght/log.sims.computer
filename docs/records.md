# Record model

How watch history is stored in the user's PDS. Since December 2026 every record tvlog writes is its own (`at.stim.tv.*`); the shelves and lists keep Popfeed's field names so a mapping to [Popfeed](https://popfeed.social)'s records is mechanical ([lexicons §11](./lexicons.md#11-own-lists-december-2026)). Until then the shelves were Popfeed's own `social.popfeed.feed.list` / `.listItem` records, left in place as a snapshot.

```mermaid
flowchart TB
  subgraph repo ["Records in the user's PDS repo"]
    LIST["at.stim.tv.list — key = listType<br/>currently_watching_tv_shows · watched_tv_shows<br/>tv_show_watchlist"]
    ITEM["at.stim.tv.listItem — one per show, key &lt;tmdbId&gt;<br/>identifiers (tmdbId/imdbId) · display fields (posterUrl, genres, credits)<br/>watchedEpisodes"]
    WATCH["at.stim.tv.log — one per play (the diary layer)<br/>watchedAt · tags · note · rewatch · season/episode"]
    FAV["at.stim.tv.favorite — key = the subject<br/>show · season · episode"]
    FOLLOW["at.stim.tv.follow — one per followed account<br/>key = their DID"]
    SET["at.stim.tv.settings/self<br/>where diary + notes live · display name"]
  end
  ITEM -->|listUri| LIST
  WATCH -->|"subject (strongRef, optional)<br/>work = tmdbId + mediaType"| ITEM
```

## Rules

- The shelves are list membership on `at.stim.tv.list` / `.listItem` (Popfeed's model and field names); `at.stim.tv.log` adds the per-play diary (tags, notes, dates). Until December 2026 this read "anything Popfeed's lexicon can express lives in Popfeed records"; tvlog now keeps its own records instead ([lexicons §11](./lexicons.md#11-own-lists-december-2026)).
- Watch status is **list membership** — there is no status field on listItems. Shows logged per-episode sit in `currently_watching_tv_shows` until fully watched. tvlog is TV only: it never writes a movie list or item, and skips any it finds (`src/lib/mediaType.ts`); the copy from Popfeed leaves movie shelves and items behind.
- The **watchlist** is just another list: a show you mean to watch is a listItem in `tv_show_watchlist`. Since a show's shelf item has one key (`<tmdbId>`) whichever shelf it is on, logging a watchlisted show's first episode rewrites that same record's `listType`/`listUri` into `currently_watching_tv_shows` — it *moves* out of the watchlist in place (same record, same key) rather than leaving a duplicate.
- A watchlisted show can also hold `watchedEpisodes`: the Trakt import never moves a show off the watchlist (a show you put there for season 2 may have season 1 in the export), it only adds the plays' episodes to that item. Readers treat it as both: it is on the Watchlist page (with "N episodes seen"), the show page shows its ticks, and the home's Watching grid takes it as in progress under the usual recency rule. Logging an episode in the app still moves it to `currently_watching_tv_shows` (you started watching). The plus-sign "Watchlist" button on a show in `currently_watching_tv_shows` moves that same item onto the watchlist with its episodes; removing a watchlisted show that has watched episodes moves it to `currently_watching_tv_shows` instead of deleting it, so no episode is lost.
- Records store ids and the display fields (Popfeed's set), never other resolved metadata; titles are resolved via TMDB at read time.
- One SHELF listItem per show, at the record key `<tmdbId>` (written with `putRecord`; no search); one watch record per play — rewatches are additional watch records, and TV episode plays append to the listItem's `watchedEpisodes`.
- A watch record names its work by `tmdbId` + `mediaType` (+ `season`/`episode` for TV), never by `subject`. The app still writes `subject` (a strongRef to the listItem at log time), but the lexicon makes it optional and readers never need it: the listItem can be re-written, moved between lists or deleted after the fact, so the ref may be stale or missing.
- **Private notes** (accounts that chose them in Settings, PDS with spaces): the note is not in the log but in an `at.stim.tv.note` record in the account's diary space, under the log's own rkey; the log in the public repo has no `note`. Where notes live is recorded in the public `at.stim.tv.settings/self` record. See [Lexicons §8](./lexicons.md#8-private-notes-and-the-settings-record-december-2026).
- `mediaType` is an open set (`knownValues` `movie`, `tv`), and the schema keeps both. The app writes `"tv"` only and reads `"tv"` only: a watch or shared-watchlist record of any other `mediaType` (a movie an earlier import wrote, or a value it doesn't know) is skipped, never shown or counted.
- `watchedAt` is optional: a watch record without it means **watched, date unknown** ("I saw that years ago"). It is written without the field (never `null` or `""`); readers read it as `""`. Such a watch counts fully as watched (shelf, ticks, progress, next episode, completion), is placed on no timeline (History's last group, "Date unknown"; no date range, pace or badge; never "recent"), and counts as **earlier than any dated watch** of the same thing, so a dated watch of it is the rewatch and its "first watched" date is blank. In the app it is the "Unknown" row of the "Earlier" picker's Year wheel (log and edit sheets). A Trakt play with no usable date imports this way (see `traktWatchedAt` in `src/lib/import/parse.ts`).
- `watchedAtPrecision` (optional; `knownValues` `year`, `month`, `day`) says how precisely `watchedAt` is known. Absent: `watchedAt` is exact (or the log is undated, if `watchedAt` is absent too). Present: `watchedAt` is the **start of that period in the logger's local time** (Jan 1 00:00 / the 1st 00:00 / the day's 00:00), written like every other `watchedAt` the app writes, as a UTC ISO instant (`toISOString()`, so `2019-01-01T08:00:00.000Z` for "2019" logged in Pacific time). It is never written without `watchedAt`. Readers (`src/lib/watchDate.ts`) treat an unknown value as exact and a precision on a log without a parseable `watchedAt` as undated. A coarse log sorts by its `watchedAt` like any other, and shows only what is known: "2019", "Mar 2019", or the date without a time (`formatWatchWhen`). History never files it under a heading that claims more: a month-precision log goes under its month (never a day heading), a year-precision one under its year (its own heading after that year's finer ones when the year isn't already a year heading). Month- and year-precision logs time nothing (no pace, binge, "as it aired", "Recently watched" or "3h ago"; see `docs/badges.md`); day-precision ones time at day resolution. The log sheet's "Earlier" picker sets it (Day · Month · Year, starting on Day, with an "Unknown" row after this year on the Year wheel for an undated log); it has no time control, so an Earlier log is never written as exact, and only "Now" writes an exact `watchedAt` with no precision. The edit sheet, whose readout shows the log's time, offers Exact · Day · Month · Year and can change it either way. `PUT /api/log/watch` treats `watchedAt` and its precision as one value: a new `watchedAt` without `watchedAtPrecision` (or with `null`) is exact and removes the field, and `watchedAt: null` removes both. Catch-up from a coarse log copies its `watchedAt` and precision onto every back-filled log. Viewers in a zone other than the logger's may see an adjacent day (or, near a boundary, month/year), since the instant carries no offset; a writer may include its offset in `watchedAt` (the lexicon's `datetime` allows it) if that ever matters.
- `note` allows up to 3000 graphemes / 30000 bytes in the lexicon; the app's own editors still stop at 300 graphemes, and no reader cuts a longer note.

## Lexicon sources

tvlog's own lexicons live in `lexicons/at.stim.tv.*.json` and are published from the `tv.stim.at` authority ([lexicons §4](./lexicons.md#4-how-to-change-a-lexicon)). The vendored copies of Popfeed's `social.popfeed.feed.*` schemas were removed in December 2026: tvlog still reads Popfeed's records for the one-time copy and writes none. Popfeed's shapes were verified against the Popfeed developer's live repo (2026-07-25), and Popfeed's own published schemas (DNS `_lexicon.feed.popfeed.social`) were read on 2026-12-08: they now include `social.popfeed.feed.log` (dated experiences) and `listItem.status`.

`tv_show_watchlist` is our own coinage, not a value seen in the wild (Popfeed has `movie_watchlist`, no TV one); it stays the watchlist shelf's `listType` and record key.

## Favorites

A favorite show, season or episode is an `at.stim.tv.favorite` record in the user's public repo (always, even when the diary lives in a space): `tmdbId` and `createdAt`, plus `season` / `episode` for a season or an episode, and the display copies `title` and `posterUrl`. The record key is the subject: `1396` (show), `1396-s2` (season), `1396-s1e4` (episode), so favoriting is a `putRecord` at that key, checking is a `getRecord` and un-favoriting a `deleteRecord`. No `mediaType`: it is TV by name. A separate record type rather than a field on the log, so someone's favorites can be read without reading their logs. Details: [lexicons §9](./lexicons.md#9-favorites-december-2026).

## Follows

Following someone on tvlog is an `at.stim.tv.follow` record in the follower's public repo: `subject` (their DID) and `createdAt`, at the record key = the subject's DID with `%` written as `~` (reversible: a DID never contains `~`). One record per followed account; following again rewrites the same key, unfollowing deletes it, "do I follow X" is one `getRecord`. "Friends" are two follows, one each way; there is no mutual record. Never `app.bsky.graph.follow`: following a diary isn't following someone's posts. Details: [lexicons §12](./lexicons.md#12-follows-december-2026).

## Likes

Liking someone's note is an `at.stim.tv.like` record: `subject` (a strong ref to the liked note's public `at.stim.tv.log`: a log has at most one note) and `createdAt`, at a record key derived from the subject (base32 of SHA-256 of its at-uri, 26 characters), so liking is a put and unliking a delete. A public note's like is in the liker's public repo; a friends-only note's like is in the liker's own friends space, never public. Details: [lexicons §16](./lexicons.md#16-likes-on-notes-december-2026).

## Display name

`displayName` in the public `at.stim.tv.settings/self` record is the name tvlog shows for the account (≤64 graphemes), in place of the Bluesky display name; absent, the Bluesky name (else the handle) is shown. It is the only person-describing field tvlog writes; avatars stay Bluesky's. See [Lexicons §14](./lexicons.md#14-tvlog-display-name-december-2026).

## Friends-only notes

A note can be kept for the author's tvlog friends: an `at.stim.tv.note` (same shape as a private note) in the author's `at.stim.tv.friends` space (skey `friends`), under the log's own rkey; the public log has no `note`. The space's members are the author's mutual follows (read-only), kept in step by tvlog. `noteVisibility: "friends"` in `at.stim.tv.settings/self` makes it the default for new notes. A note lives in exactly one home (log, diary space, friends space). See [Lexicons §13](./lexicons.md#13-friends-only-notes-december-2026).

## Custom lists

A user's own lists ("Comfort rewatch", an imported Trakt list) are `at.stim.tv.list` records with `listType: "default"`, and one `at.stim.tv.listItem` per show on them at key `<listRkey>-<tmdbId>`, with `listUri` set and **no `listType`**. Each such list lives in one of three homes, the same records under the same keys in each: the public repo (Public), the friends space (Friends: the owner's tvlog mutuals) or the diary space (Private: the owner only); an item's `listUri` is always the list's repo-style URI `at://<did>/at.stim.tv.list/<rkey>`, whichever home it is in. Moving a list between homes copies its records to the new home and then deletes the old ones ([lexicons §15](./lexicons.md#15-per-list-visibility-december-2026)). The shelves are always public. A show on a shelf can also be on any number of custom lists; the shelf code matches only items whose `listType` is a shelf type, so a list item is never moved or rewritten by logging or the watchlist. Details: [lexicons §10](./lexicons.md#10-custom-lists-december-2026).
