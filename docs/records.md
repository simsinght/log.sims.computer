# Records: the data model

Everything a user logs in tvlog is an atproto record in their own account, in the `at.stim.tv.*` namespace. Records name TV by TMDB id and carry a few display fields; titles and art are looked up at read time. Most records live in the public repo; notes and Friends or Private lists live in the user's spaces (atproto's permissioned data). This page is the model and its rules; the schema files and their history are in [lexicons.md](./lexicons.md).

```mermaid
erDiagram
  LIST ||--o{ LIST_ITEM : "listUri"
  LIST_ITEM ||--o{ LOG : "subject (optional strongRef, may be stale)"
  LOG ||--o| NOTE : "same record key (Friends or Private note)"
  LOG ||--o{ LIKE : "subject strongRef"
  LOG ||--o{ REPLY : "subject strongRef"
  LIST {
    string listType "shelf type or default"
    string name
  }
  LIST_ITEM {
    string rkey "tmdbId, or listRkey-tmdbId"
    string tmdbId
    array watchedEpisodes "shelf items only"
    string nextUpHiddenAt "optional"
    string nextUpBumpedAt "optional"
  }
  LOG {
    string rkey "TID"
    string tmdbId
    int season
    int episode
    datetime watchedAt "optional: absent = date unknown"
    string note "public notes only"
  }
  NOTE {
    string rkey "the log's key"
    string text
  }
  REPLY {
    string rkey "TID"
    string text
  }
```

Favorites, ratings and follows aren't in the picture because they don't point at other records: they name a show, season or person directly (TMDB id or DID), and their record key is derived from that subject. The settings record (`self`) says where the diary and notes live. All of them are in the table below. The shared-watchlist record `at.stim.tv.watchlistItem` lives only in a shared watchlist space and is left out of the picture.

| Collection | One per | Record key | Where |
| --- | --- | --- | --- |
| `at.stim.tv.log` | play (a rewatch is another log) | TID | public repo, or the diary space for a whole-diary-in-a-space account |
| `at.stim.tv.listItem` | show on a shelf, or show on a custom list | `<tmdbId>` (shelf), `<listRkey>-<tmdbId>` (custom) | public repo; a custom list's items in its list's home |
| `at.stim.tv.list` | shelf, or custom list | the shelf's `listType`, or a TID | public repo; a custom list in the public repo, friends space or diary space |
| `at.stim.tv.note` | Friends or Private note | the log's key | friends space or diary space only |
| `at.stim.tv.favorite`, `.favoriteSeason`, `.favoriteEpisode` | favorite show, season, episode | `1396`, `1396-s2`, `1396-s1e4` | public repo |
| `at.stim.tv.rating` | rated show or season | `1396`, `1396-s2` | public repo |
| `at.stim.tv.follow` | followed account | their DID, `%` written as `~` | public repo |
| `at.stim.tv.like` | liked note | 26-character hash of the log's at-uri | public repo, or the liker's friends space for a friends-only note |
| `at.stim.tv.reply` | reply | TID | public repo, or the replier's friends space for a friends-only note |
| `at.stim.tv.settings` | account | `self` | public repo |
| `at.stim.tv.watchlistItem` | show on a shared watchlist | `tmdb-<id>` | shared watchlist space only |

Every record tvlog writes is its own (`at.stim.tv.*`); it never writes another app's (it reads Popfeed's where they live, [below](#popfeed-read-where-it-lives)). The shelves and lists keep [Popfeed](https://popfeed.social)'s field names, so a mapping between the two is mechanical. Until 8 December 2026 the shelves were Popfeed's own `social.popfeed.feed.list` / `.listItem`; from then until late December tvlog copied an account's Popfeed lists into its own collections once, at sign-in ([lexicons §11](./lexicons.md#11-own-lists-december-2026)). It no longer copies: it reads Popfeed where it lives (below). The records the copy made stay in those accounts; they are the person's data now.

## Popfeed, read where it lives

A signed-in account's Popfeed TV records are read from its own repo and shown with its tvlog records, with no difference in the UI; nothing is copied and no `social.popfeed.*` record is ever written (`src/lib/sources/`).

- **What is read.** Its TV shelves (`social.popfeed.feed.list` / `.listItem`: watchlist, watching, watched, with each show's `watchedEpisodes`), mapped as the old copy mapped them (`planListCopy`; a shelf item with no `listType` of its own takes its list's), and its show and season reviews (`social.popfeed.feed.review`) as ratings. Also, from **every** account on the network and not only signed-in ones: TV reviews and notes with text as notes, and dated TV logs in their author's History ([below](#popfeed-notes-and-history)). Not read: Popfeed's other lists, episode ratings (tvlog has none), likes, anything not TV.
- **Per show, one source decides.** When the account has its own shelf item for a show, that item is the show's state (shelf, ticks, Next up flags) and Popfeed's is not consulted for that show; when it has none, Popfeed's is. *Downside:* once tvlog has its own item for a show (an account the old copy ran for has one for every copied show; anyone has one after acting on the show in tvlog), changes made to that show in Popfeed afterwards don't show in tvlog. The other choice, adding Popfeed's ticks to tvlog's, would make an untick in tvlog of an episode Popfeed also has never stick, and for copied accounts that is every episode. A clean "both" needs a lexicon field (tvlog recording what it removed); not added.
- **Actions on what Popfeed showed stick.** Any tvlog action on a show shown from Popfeed starts from what the page showed and writes tvlog's own item (`findWorkItem` falls back to the Popfeed item), which then decides: logging and catch-up add to Popfeed's ticks; unticking an episode leaves the rest; taking a show off the watchlist writes tvlog's item on Currently Watching with no episodes, which the app already reads as on no shelf (`showStateOf`, what unticking a last episode leaves); Next up's Remove and Bump keep Popfeed's shelf and ticks.
- **Ratings.** A Popfeed show or season rating shows where tvlog has none (a season names its show by `identifiers.tmdbTvSeriesId`, never its own `tmdbId`; a rating of 0 is none; a text flagged `containsSpoilers` is shown like any other; the latest of two reviews of one subject). Saving in tvlog writes tvlog's own rating, which then shows. tvlog can't remove a Popfeed rating, so the sheet has no Clear for one (no label otherwise).
- **Whose.** The signed-in account's own pages only (home, watchlist, show and season pages, rating sheets). Other people's pages show their tvlog records only: a profile shows no shelves anyway, and friends' progress and Activity come from the index, which holds tvlog's own records only.
- **Never in the way of a page.** Pages only ever use the account's stored Popfeed snapshot (`src/lib/sources/read.ts`): its TV shelf shows with their ticks and its show/season ratings, compact JSON in the appview store (`account_migrations`, name `popfeed-source`: per show its id, shelf, title, poster path, dates and watched episodes as ranges; 32 KB for the test account's 158 shows and 5,011 ticks; served from memory, else from the store, so a restart doesn't re-read). A signed-in request whose account has no snapshot, or one older than an hour (a day when it has no Popfeed TV records), starts a refresh outside the request and doesn't wait for it: public `listRecords` of its Popfeed lists, list items and reviews, one refresh per account at a time, at most two at once, failures swallowed and counted. So an account's very first page shows its tvlog records only, and Popfeed's appear from the next page view after the refresh lands (under a second for the test account: 11 `listRecords` pages). Both read paths merge the snapshot: the index path (`src/lib/appview/withSources.ts`, wrapping the store for the account's own list reads) and the PDS path (`readListRecords`). No timers. `/api/metrics` → `sources.popfeedPages`, `sources.popfeedRefreshes`, `sources.popfeedFailures`.
- **Switch.** `TVLOG_POPFEED=off` ignores Popfeed entirely: nothing read, stored snapshots ignored and each dropped on its account's next request; nothing copied either way.

Check: `node scripts/popfeed-read-check.ts`, `node scripts/list-copy-check.ts`.

### Popfeed notes and History

A Popfeed review or note **with text** on a TV show, season or episode is a note in tvlog, and a person's **dated** Popfeed TV episode log is an entry in their History. Both are shown exactly like tvlog's own, under the author's atproto identity (their avatar, name and handle, their profile link), with no Popfeed label; nothing is copied and nothing is written to Popfeed (`src/lib/sources/popfeedNotes.ts` decides, `src/lib/appview/popfeedStore.ts` stores).

- **From whom.** Every account on the network, not only people who signed in here: the network socket (Jetstream, no DID filter) carries `social.popfeed.feed.review`, `.note` and `.log`, and a one-time operator backfill reads what was written before ([operations](./operations.md#popfeed-backfill)). Filtered before anything is stored: TV work types only; reviews and notes need text (a bare rating is not a note; a person's own show and season ratings already show as ratings, above); logs need a real day (`experiencedOn`, not in the future); a record whose show can't be told is dropped. An update that stops passing, and a delete, remove the row at once.
- **The subject.** A `tv_show` names the show by `identifiers.tmdbId`; a `tv_season` or `tv_episode` names it by `identifiers.tmdbTvSeriesId` (its `tmdbId` is that season's or episode's own TMDB id) with `seasonNumber` / `episodeNumber`. The non-schema `"tv"` is the show (or an episode or season when it carries a series id and the numbers); `"episode"` counts only when it names a TV series (the type is shared with podcasts).
- **Where notes show.** Show, season and episode pages' Notes (All: everyone's; Following: people the viewer follows on tvlog; You: the viewer's own), the full notes page, the author's own `/profile/notes` (episode notes, as for tvlog's), each a row like any note, opening `/note/<author DID>/<rkey>`. A show-level note is on the show page; a season-level one on the season page and, labelled "Season N", the show page; an episode note on the episode, its season and its show (tvlog's own aggregation). Not in Activity or "Watched by" (those read tvlog's network index).
- **Dates and order.** A review whose `logUri` names one of its author's indexed logs is dated by that log's day; anything else by its `createdAt` (often years after the watch; Popfeed backdates). Notes merge with tvlog's newest first by that date. The note's page says "Watched <day>" only when the log gave one.
- **Read only.** The note's page has no heart, replies or Edit: tvlog's likes and replies are records whose `subject` is an `at.stim.tv.log`, and pointing them at another lexicon's record would be a lexicon change. Not added.
- **Spoilers.** Nothing is hidden (the owner's call). A review or note flagged `containsSpoilers` shows its text like any note, with the quiet word "Spoilers" in the row's grey meta line and on its page; the flag is stored (`pf_notes.spoiler`).
- **Stars.** Not shown: tvlog's notes carry none. The rating is stored (`pf_notes.rating`) for a later use.
- **History.** A dated episode log joins its author's History (Episodes, Shows, Seasons, search and filters) and their profile's Recently watched, at day precision (`experiencedOn` read as noon UTC, so the day reads the same from UTC-11 to UTC+11), and is left out when tvlog has a log of the same episode within that calendar day in any timezone (noon - 26 h to noon + 24 h). Season- and show-level logs are left out (History's rows are episodes; there is no single row they would be, and fanning them out would invent plays). Day-only entries time at day resolution, as tvlog's own day logs do: several on one day are one sitting, never a binge (`plausibleSpan`). Only the History readers see them: Next up, ticks, show pages and the A/B check keep tvlog's own diary. On the PDS fallback path (index not ready) they are absent. Only accounts indexed here have a History page; other people's Popfeed logs are stored but shown nowhere yet.
- **Moderation.** `TVLOG_HIDDEN_DIDS` (comma-separated DIDs, [config](./config.md)): dropped at ingest, purged from the index when the server starts, filtered again when notes are read. There is no in-app block or mute.
- **Switch.** `TVLOG_POPFEED=off` stops the ingest and hides all of it (notes, note pages, History).

Check: `node scripts/popfeed-notes-check.ts`.

## Rules

- The shelves are list membership on `at.stim.tv.list` / `.listItem` (Popfeed's model and field names); `at.stim.tv.log` adds the per-play diary (tags, notes, dates). Until December 2026 this read "anything Popfeed's lexicon can express lives in Popfeed records"; tvlog now keeps its own records instead ([lexicons §11](./lexicons.md#11-own-lists-december-2026)).
- Watch status is **list membership** — there is no status field on listItems. Shows logged per-episode sit in `currently_watching_tv_shows`; logging the last episode does not move them (the app never writes a whole-show log, so only the Trakt import and other clients put a show on `watched_tv_shows`). The show page's year line shows the green eye (watched) either way once every aired regular episode is logged (`src/lib/fullyWatched.ts`), the same test that turns the Log sheet into a Review sheet with no date rows. tvlog is TV only: it never writes a movie list or item, and skips any it finds (`src/lib/mediaType.ts`); reading Popfeed leaves its movie shelves and items out. One exception when reading: a `currently_watching_tv_shows` item with no `watchedEpisodes` (what is left when the last episode is unwatched or its last log deleted; the item keeps its shelf) reads as no state at all, not Watching (`showStateOf`, `src/lib/atproto/records.ts`).
- The **watchlist** is just another list: a show you mean to watch is a listItem in `tv_show_watchlist`. Since a show's shelf item has one key (`<tmdbId>`) whichever shelf it is on, logging a watchlisted show's first episode rewrites that same record's `listType`/`listUri` into `currently_watching_tv_shows` — it *moves* out of the watchlist in place (same record, same key) rather than leaving a duplicate.
- A watchlisted show can also hold `watchedEpisodes`: the Trakt import never moves a show off the watchlist (a show you put there for season 2 may have season 1 in the export), it only adds the plays' episodes to that item. Readers treat it as both: it is on the Watchlist page (with "N episodes seen"), the show page shows its ticks, and the home's Watching grid takes it as in progress under the usual recency rule. Logging an episode in the app still moves it to `currently_watching_tv_shows` (you started watching). The plus-sign "Watchlist" button on a show in `currently_watching_tv_shows` moves that same item onto the watchlist with its episodes; removing a watchlisted show that has watched episodes moves it to `currently_watching_tv_shows` instead of deleting it, so no episode is lost.
- A shelf item may carry `nextUpHiddenAt`: the user took the show out of the home's Next up. It changes Next up only (never the shelf, the episodes or the diary), and logging an episode of the show drops it ([lexicons §21](./lexicons.md#21-removing-a-show-from-next-up-december-2026)).
- A watchlist shelf item may carry `nextUpBumpedAt`: the user asked for the show first in Next up ("Bump next"). Logging an episode or taking the show off the watchlist drops it ([lexicons §22](./lexicons.md#22-bump-next-december-2026)).
- Records store ids and the display fields (Popfeed's set), never other resolved metadata; titles are resolved via TMDB at read time.
- One SHELF listItem per show, at the record key `<tmdbId>` (written with `putRecord`; no search); one watch record per play — rewatches are additional watch records, and TV episode plays append to the listItem's `watchedEpisodes`.
- A watch record names its work by `tmdbId` + `mediaType` (+ `season`/`episode` for TV), never by `subject`. The app still writes `subject` (a strongRef to the listItem at log time), but the lexicon makes it optional and readers never need it: the listItem can be re-written, moved between lists or deleted after the fact, so the ref may be stale or missing.
- **Private notes** (accounts that chose them in Settings, PDS with spaces): the note is not in the log but in an `at.stim.tv.note` record in the account's diary space, under the log's own rkey; the log in the public repo has no `note`. Where notes live is recorded in the public `at.stim.tv.settings/self` record. See [Lexicons §8](./lexicons.md#8-private-notes-and-the-settings-record-december-2026).
- `mediaType` is an open set (`knownValues` `movie`, `tv`), and the schema keeps both. The app writes `"tv"` only and reads `"tv"` only: a watch or shared-watchlist record of any other `mediaType` (a movie an earlier import wrote, or a value it doesn't know) is skipped, never shown or counted.
- `watchedAt` is optional: a watch record without it means **watched, date unknown** ("I saw that years ago"). It is written without the field (never `null` or `""`); readers read it as `""`. Such a watch counts fully as watched (shelf, ticks, progress, next episode, completion), is placed on no timeline (History's last group, "Date unknown"; no date range, pace or badge; never "recent"), and counts as **earlier than any dated watch** of the same thing, so a dated watch of it is the rewatch and its "first watched" date is blank. In the app it is the "Unknown" row of the date picker's Year wheel (opened from the Date row of the log and edit sheets). A Trakt play with no usable date imports this way (see `traktWatchedAt` in `src/lib/import/parse.ts`).
- `watchedAtPrecision` (optional; `knownValues` `year`, `month`, `day`) says how precisely `watchedAt` is known. Absent: `watchedAt` is exact (or the log is undated, if `watchedAt` is absent too). Present: `watchedAt` is the **start of that period in the logger's local time** (Jan 1 00:00 / the 1st 00:00 / the day's 00:00), written like every other `watchedAt` the app writes, as a UTC ISO instant (`toISOString()`, so `2019-01-01T08:00:00.000Z` for "2019" logged in Pacific time). It is never written without `watchedAt`. Readers (`src/lib/watchDate.ts`) treat an unknown value as exact and a precision on a log without a parseable `watchedAt` as undated. A coarse log sorts by its `watchedAt` like any other, and shows only what is known: "2019", "Mar 2019", or the date without a time (`formatWatchWhen`). History never files it under a heading that claims more: a month-precision log goes under its month (never a day heading), a year-precision one under its year (its own heading after that year's finer ones when the year isn't already a year heading). Month- and year-precision logs time nothing (no pace, binge, "as it aired", "Recently watched" or "3h ago"; see `docs/badges.md`); day-precision ones time at day resolution. The log sheet's Date row spells out what will be written (for a new log, the moment the sheet opened; saving writes the time of the save) and stays an exact "now" until its picker (opened by tapping the row) is used; the picker sets it (Time · Day · Month · Year, starting on Day, with an "Unknown" row after this year on the Year wheel for an undated log), and its "Now" puts the log back to an exact "now". Day writes day precision. Time adds an hour wheel (`src/lib/wheelHour.ts`) and writes an exact `watchedAt` at that local hour with no precision, the same shape as a "Now" log (readers treat it like any exact log; nothing reads "no precision" as "logged live"). The hour wheel wraps across midnight into the next or previous day and never offers an hour after now; Time starts on the current hour (or the last time chosen in the sheet). The edit sheet uses the same picker: an exact log opens on Time with its hour (its minutes kept until the hour wheel moves), a day-precision log on Day, and either can be changed to the other. `PUT /api/log/watch` treats `watchedAt` and its precision as one value: a new `watchedAt` without `watchedAtPrecision` (or with `null`) is exact and removes the field, and `watchedAt: null` removes both. Catch-up from a coarse log copies its `watchedAt` and precision onto every back-filled log. Viewers in a zone other than the logger's may see an adjacent day (or, near a boundary, month/year), since the instant carries no offset; the note page instead reads a month or year without any timezone (`coarsePeriod`: the period's local start is always within UTC−12…UTC+14, so 14 h after it is inside the period in UTC), which equals the local reading in the logger's zone and lets its server render match the client (no "2018" flipping to "2019" for a log from east of UTC); a day can't be read that way (24 h is less than the 26 h the offsets span); a writer may include its offset in `watchedAt` (the lexicon's `datetime` allows it) if that ever matters.
- `note` allows up to 3000 graphemes / 30000 bytes in the lexicon; the app stops at 1000 graphemes (`MAX_NOTE_GRAPHEMES` in `src/lib/watchEdit.ts`, checked by every editor and by POST /api/log, PUT /api/log/watch and PUT /api/log/note; the byte cap is the lexicon's 30000), and no reader cuts a longer note.

## Lexicon sources

tvlog's own lexicons live in `lexicons/at.stim.tv.*.json` and are published from the `tv.stim.at` authority ([lexicons §4](./lexicons.md#4-how-to-change-a-lexicon)). The vendored copies of Popfeed's `social.popfeed.feed.*` schemas were removed in December 2026: tvlog still reads Popfeed's records for the one-time copy and writes none. Popfeed's shapes were verified against the Popfeed developer's live repo (2026-07-25), and Popfeed's own published schemas (DNS `_lexicon.feed.popfeed.social`) were read on 2026-12-08: they now include `social.popfeed.feed.log` (dated experiences) and `listItem.status`.

`tv_show_watchlist` is our own coinage, not a value seen in the wild (Popfeed has `movie_watchlist`, no TV one); it stays the watchlist shelf's `listType` and record key.

## Favorites

A favorite is a record in the user's public repo (always, even when the diary lives in a space), one collection per kind: a show in `at.stim.tv.favorite` (key `1396`), a season in `at.stim.tv.favoriteSeason` (key `1396-s2`), an episode in `at.stim.tv.favoriteEpisode` (key `1396-s1e4`). Each holds `tmdbId` and `createdAt` (plus `season` / `episode`) and the display copies `title` and `posterUrl`. A favorite show may also carry `position`, the user's order (a fractional key; positioned favorites first, then newest first); seasons and episodes have no manual order and are shown grouped by show. Favoriting is a `putRecord` at the key, checking a `getRecord`, un-favoriting a `deleteRecord`. No `mediaType`: it is TV by name. Separate from the log so someone's favorites can be read without their logs, and split by kind so their favorite shows are one small collection. Seasons/episodes written to `at.stim.tv.favorite` before the split are still read and moved once. Details: [lexicons §9](./lexicons.md#9-favorites-december-2026), [§16](./lexicons.md#16-favorites-by-kind-and-user-order-december-2026).

## Follows

Following someone on tvlog is an `at.stim.tv.follow` record in the follower's public repo: `subject` (their DID) and `createdAt`, at the record key = the subject's DID with `%` written as `~` (reversible: a DID never contains `~`). One record per followed account; following again rewrites the same key, unfollowing deletes it, "do I follow X" is one `getRecord`. "Friends" are two follows, one each way; there is no mutual record. Never `app.bsky.graph.follow`: following a diary isn't following someone's posts. Details: [lexicons §12](./lexicons.md#12-follows-december-2026).

## Likes

Liking someone's note is an `at.stim.tv.like` record: `subject` (a strong ref to the liked note's public `at.stim.tv.log`: a log has at most one note) and `createdAt`, at a record key derived from the subject (base32 of SHA-256 of its at-uri, 26 characters), so liking is a put and unliking a delete. A public note's like is in the liker's public repo; a friends-only note's like is in the liker's own friends space, never public. Details: [lexicons §17](./lexicons.md#17-likes-on-notes-december-2026).

## Replies

Replying to a note is an `at.stim.tv.reply` record (TID key): `subject` (a strong ref to the note's public `at.stim.tv.log`, as for a like), `text` (plain text, 1–1000 graphemes) and `createdAt`. Flat: every reply attaches to the note. A public note's reply is in the replier's public repo; a friends-only note's reply is in the replier's own friends space, never public. Deleting the note leaves the repliers' records in place (orphans; tvlog stops showing them). Details: [lexicons §18](./lexicons.md#18-replies-on-notes-december-2026).

## Ratings

A rating is an `at.stim.tv.rating` record in the public repo, one per show or season, at a key derived from the subject (`<tmdbId>`, `<tmdbId>-s<season>`; an episode key is reserved and refused by the routes). It holds `tmdbId` (+ `season`), and at least one of `rating` (1-10, shown as five stars with halves), `finishedAt` (+ `finishedAtPrecision`, the diary's date rules) and `review` (plain text), plus `title`, `createdAt` and `updatedAt`. Rating again overwrites with `putRecord`; a record with nothing left is deleted. The heart is not here: it is the subject's favorite. Details: [lexicons §19](./lexicons.md#19-ratings-of-shows-and-seasons-december-2026).

## Display name

`displayName` in the public `at.stim.tv.settings/self` record is the name tvlog shows for the account (≤64 graphemes), in place of the Bluesky display name; absent, the Bluesky name (else the handle) is shown. It is the only person-describing field tvlog writes; avatars stay Bluesky's. See [Lexicons §14](./lexicons.md#14-tvlog-display-name-december-2026).

## Friends-only notes

A note can be kept for the author's tvlog friends: an `at.stim.tv.note` (same shape as a private note) in the author's `at.stim.tv.friends` space (skey `friends`), under the log's own rkey; the public log has no `note`. The space's members are the author's mutual follows (read-only), kept in step by tvlog. `noteVisibility: "friends"` in `at.stim.tv.settings/self` makes it the default for new notes. A note lives in exactly one home (log, diary space, friends space). See [Lexicons §13](./lexicons.md#13-friends-only-notes-december-2026).

Any note can be given any of the three homes per note (the editors offer Public, Friends and Private alike; a sign-in that can't write a home yet is asked to sign in again, and the write is refused until then, never sent elsewhere). Private needs a diary space with no members but the owner. The owner sees every note, from all three homes, in one list at `/profile/notes` ([architecture](./notes.md#your-notes-profilenotes)); no record changes for that.

## Custom lists

A user's own lists ("Comfort rewatch", an imported Trakt list) are `at.stim.tv.list` records with `listType: "default"`, and one `at.stim.tv.listItem` per show on them at key `<listRkey>-<tmdbId>`, with `listUri` set and **no `listType`**. Each such list lives in one of three homes, the same records under the same keys in each: the public repo (Public), the friends space (Friends: the owner's tvlog mutuals) or the diary space (Private: the owner only); an item's `listUri` is always the list's repo-style URI `at://<did>/at.stim.tv.list/<rkey>`, whichever home it is in. Moving a list between homes copies its records to the new home and then deletes the old ones ([lexicons §15](./lexicons.md#15-per-list-visibility-december-2026)). The shelves are always public. A list item may carry `position`, the owner's order (positioned items first, then newest add first; [lexicons §16](./lexicons.md#16-favorites-by-kind-and-user-order-december-2026)); it travels with the item when the list moves home. A show on a shelf can also be on any number of custom lists; the shelf code matches only items whose `listType` is a shelf type, so a list item is never moved or rewritten by logging or the watchlist. Details: [lexicons §10](./lexicons.md#10-custom-lists-december-2026).
