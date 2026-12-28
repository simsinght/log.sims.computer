# Appview: the local index

The appview is a SQLite copy of the records of every account that has signed in here, so pages can answer with local queries instead of paging through a PDS. The PDS stays the source of truth: the index is fed by a backfill, by Jetstream and by tvlog's own writes, and it can be deleted and rebuilt at any time. Pages read it only when it is ready for the account, and otherwise fall back to reading the PDS.

Contents: [what is indexed and how](#what-is-indexed) · [readers and readiness](#readers-and-readiness) · [schema and migrations](#schema-and-migrations) · [failures](#if-the-index-fails-mid-flight).

## What is indexed


A local, queryable copy of the records of **accounts that have signed in to tvlog**: one SQLite file next to the session files. The PDS stays the source of truth; the index is rebuilt from it at any time. Pages read from it through one seam (`src/lib/appview/readers.ts`) whenever it is [ready](#readers-and-readiness) for the signed-in account, and fall back to their original PDS reads otherwise.

```mermaid
flowchart LR
  PDS[("User's PDS<br/>(truth)")] -->|"backfill / reconcile<br/>listRecords"| DB[("appview.sqlite")]
  JS["Jetstream<br/>(public firehose)"] -->|"live commits"| DB
  APP["tvlog writes"] -->|"write-through"| DB
  DB -->|"readers.ts<br/>(when ready)"| PAGES["pages"]
  PDS -.->|"fallback: the original scans"| PAGES
```

**What is indexed.** `at.stim.tv.log` (the diary), `at.stim.tv.listItem` and `at.stim.tv.list` (the shelves and custom lists; Popfeed's collections until schema v7), the user's *own* `at.stim.tv.watchlistItem` entries in their shared-watchlist space, the three favorites collections `at.stim.tv.favorite` / `.favoriteSeason` / `.favoriteEpisode` (public repo, for every account; see [Favorites](./shelves-and-lists.md#favorites)), and `at.stim.tv.follow` (public repo; see [Profiles and follows](./activity.md#profiles-and-follows)). Every record is kept raw (`records`: did, collection, rkey, cid, source `repo|space`, JSON) and derived into indexed tables: `watches` (+ `watch_tags`) by watched time, show, and show+season+episode; `list_items` (+ `list_item_episodes`) by list type and show; `lists`. `accounts` holds handle, PDS, routing (public repo or space) and backfill/reconcile state. All SQL lives in `src/lib/appview/store.ts` (the connection and the `user_version` migration ladder) and the per-area modules it composes (`accountsStore.ts`, `recordsStore.ts`, `watchesStore.ts`, `listsStore.ts`, `favoritesStore.ts`, `privateNotesStore.ts`, `friendNotesStore.ts`, `followsStore.ts`, `suggestionsStore.ts`, `networkStore.ts`, `membersStore.ts`, `socialStore.ts`, `repliesStore.ts`; typed functions, no ORM), so a later move to Postgres stays inside `src/lib/appview`; record → row rules are pure functions in `derive.ts`.

**Data flow.**

1. **Backfill** (`backfill.ts`) — the first time `resolveRouting` runs for a signed-in account (i.e. its first page after sign-in), the whole account is read, collection by collection, from where its routing says: diary from the public repo or the diary space, lists always from the public repo, shared-watchlist entries from that space. Sequential pages of 100 into a staging table (one transaction per page), then swapped in in one transaction — records gone from the PDS disappear here too. Public-repo reads are unauthenticated (anyone can `listRecords`); space reads use the user's agent. Test account: 68 pages, 6,313 records, ~4.5 s, ~17 MB file.
2. **Live ingest** (`jetstream.ts`) — one Jetstream v2 socket per process (`wss://jetstream.us-{east,west}.bsky.network/xrpc/network.bsky.jetstream.subscribeEvents`), filtered to the indexed public collections and the indexed DIDs, started from `src/instrumentation.ts`. The cursor (unix µs of the last applied event) is persisted; a reconnect resumes 5 s before it — by time, because `seq` differs per host — so restarts and host failover lose nothing (delivery is at-least-once; applying is idempotent on did+collection+rkey with a cid compare). A new account means a reconnect with the new filter (v2 has no in-band filter update). A cursor older than ~20 h (Jetstream's replay window is bounded) or none: reconnect live and re-read every public-routed account instead. Reconnects back off 1 s → 5 min, alternating hosts; a handshake that hangs is dropped after 15 s; 30 min of silence forces a reconnect (cheap with a cursor) so a half-open socket can't stall ingest. The request carries only the DID/collection filter and the cursor.
3. **Write-through** — every successful create/put/delete/applyWrites in `src/lib/atproto/write.ts` is reported to the appview (`writeObserver.ts`) and applied at once; Jetstream delivers the same commit later and it is a no-op.
4. **Reconcile** — public-routed accounts are re-read daily (a 30-min timer checks), and on sign-in if the last read is over 6 h old; a Jetstream `#sync` event or an applyWrites without per-record results re-reads that account.
5. **List copy** — once per account, in the background (`migrateLists`): the account's Popfeed TV shelves and tvlog-made custom lists are copied to `at.stim.tv.list` / `.listItem` ([lexicons §11](./lexicons.md#11-own-lists-december-2026)), recorded in `account_migrations`, then the account is re-read. Only for a token that may write the new collections; `TVLOG_LIST_COPY=off` holds it. (The 2026-12-01 lexicon-rename migration that used to sit here was retired.)

**Spaces accounts.** A diary space is not on any firehose, so for these accounts the index is refreshed by an authenticated re-read whenever the user is active (`resolveRouting`) and the last one is over 15 min old — the same cadence as the in-memory watch index. Between visits nothing refreshes it, and another member's shared-watchlist entries are not indexed (cross-member reads need the credential dance; a later slice).

**Privacy and trust.** The file holds record contents, including private diary notes from spaces — treat it like the session files: `0600` (its WAL/SHM too) inside the `0700` `TVLOG_DATA_DIR`, never logged (logs carry error names/codes and counts, never record bodies). No tokens or session material are stored. Anything an account ever published to its public repo was public on the firehose the moment it was written; moving the diary into a space later doesn't retract that from anyone who indexed it (this index included, until its next backfill of that account replaces the diary from the space). `/api/healthz` exposes only non-sensitive state (`appview: { enabled, driver, schemaVersion, accounts, jetstream: { state, connected, cursorAgeSeconds, lastMessageAgeSeconds, openForSeconds } }`: `cursorAgeSeconds` is the time since the last event from a tracked account in a tracked collection, and grows while those accounts are quiet; `lastMessageAgeSeconds` is the time since the last event this process handled, null if none since start; `openForSeconds` is how long the current socket has been open, null when it isn't — so a quiet period can be told from a stall; counts and durations only). `GET /api/appview/status` (signed in, caller only) shows the caller's backfill state, counts per collection, and agreement — counts plus a hash of sorted rkeys — with the in-memory watch index when warm, and with `?live=1` a fresh read-only PDS scan; `POST` re-runs the caller's backfill. `POST` and `?live=1` share a per-account limit of 3 a minute (429 "Slow down a little" with `Retry-After`, like the members search); other GETs are not limited. Nothing in the app calls the route.

**Failure behaviour.** Everything is fail-soft and fire-and-forget: no `TVLOG_DATA_DIR` (dev, previews) or `TVLOG_APPVIEW=off` → disabled, app unchanged; a file that won't open or migrate → disabled for that process, logged; a lock or bad record → that operation is skipped and logged, the next reconcile repairs it (writes give up after 250 ms rather than block the event loop); stream down → backoff and resume from the cursor. None of it can fail a page or a write.

**Driver.** Node's built-in `node:sqlite` (`DatabaseSync`), loaded via `process.getBuiltinModule` so the bundler never sees it. Unflagged since Node 22.13; the image is `node:22-slim` (22.23 when checked) and `engines` requires ≥ 22.20 (22.19 and older bind numbered parameters like `?1` wrongly: "column index out of range"). Chosen over `better-sqlite3` because nothing native has to compile in the image or be traced into Next's standalone output, and the importer CLI can load the store under plain Node. Costs: Node prints one `ExperimentalWarning` at start, and the API is synchronous (fine for one process and short statements).

## Readers and readiness

```mermaid
flowchart LR
  PAGE["page / route"] --> R["readers.ts"]
  R -->|"indexReadiness(did) ready"| DB[("appview.sqlite")]
  R -->|"not ready"| OLD["original PDS functions<br/>(unchanged)"]
```

Every reader takes the signed-in caller's agent — its DID is the only key any query uses — and the request's routing. Where the PDS path ran a transform over `listRecords` values, the index path runs **the same function** over the stored raw records (`toWatchRecord`, `toCurrentlyWatching`, `toWatchlistShows`, `pickShowItem`/`toShowListItem`, `toEpisodeWatch`, `newestWatches`, `showStats`), so both paths return the same objects. `GET /api/appview/status?ab=1` recomputes every reader both ways for the caller and compares them (ids and hashes only; `&detail=1` lists the first differing keys).

**Readiness** (`indexReadiness` in `service.ts`, the one definition; list readers additionally need the account's own lists in the index, `readyListStore`): the appview is enabled, the account is registered, a full backfill has completed at least once (a later re-read swaps in atomically, so the index stays readable while one runs), nothing has marked it **stale** since — a Jetstream `#sync`, an applyWrites without per-record results, a failed write-through or live apply, a stream gap, a routing change; a mark is cleared only by a re-read that *started after* it — the index was built for the request's routing, and the Jetstream socket is open or has been down for under 5 minutes. **Spaces-routed accounts are not served from the index** (the path can't be tested here): their readers keep the PDS path. Serving them would need a recency rule too (last authenticated re-read under 15 min); the earlier hard-coded-off switch for it was removed. Re-reads run in the server's root async context (captured in `instrumentation.ts`), never inside the request that triggered them — inside a page render, Next's fetch de-duplication would replay that render's earlier `listRecords` responses to the re-read.

**Read-your-writes.** `write.ts` reports each successful PDS write to the appview synchronously, after the PDS answers and before the write function returns, so the route's response (and the `router.refresh()` after it) always sees the write in the index. If applying it fails, the account is marked stale and pages read the PDS until a re-read repairs it. A batch write without per-record results does the same. Writes by other clients arrive over Jetstream, typically within seconds.

| Reader | Index answer | PDS fallback | Notes |
|---|---|---|---|
| `/history` Episodes (`historyPage`) | keyset pages on `(watched_ms, rkey)`, 50 per page, cursor `ix:…` | `getHistoryPage` (rkey-order pages) | **True watched order**: "Load more" only appends; the old "rows can reorder after Load more when watches were backdated/imported" caveat is gone on this path. The cursor pins the path for the whole walk (a PDS-started walk stays on the PDS). |
| `/history` Shows (`historyShowsPage`) | one grouped keyset query + per-episode first watches for the page's shows | in-memory watch index | Same order definition and cursor format; no cold "counting…" wait. |
| `/history` Seasons (`historySeasonsPage`) | one keyset query grouped by (show, season) + per-episode first watches for the page's shows | in-memory watch index, grouped the same way | Order: newest watch, ties by show id then season; cursor `<lastMs\|->_<tmdbId>_<season>`. |
| Profile Recently watched (`recentSeasons`) | newest episode watches over the **whole** diary, read lazily until 12 seasons | newest-100-records window | Deliberate change: no longer limited to that window. |
| Show/season/episode state (`showListItem`) | the show's stored listItems → `pickShowItem` | `getShowListItem` (one `getRecord` at the show's key; before the account's copy, the Popfeed records through the copy plan) | List readers use `readyListStore`: the index must also hold the account's own lists. |
| Notes, first-watched dates (`showDiaryWatches`) | the show's stored diary records → `toEpisodeWatch` | in-memory watch index | |
| Home Watching (`watching`) | stored currently-watching items + each TV show's newest dated watch in the last 180 days (`lastDatedTvWatchesSince`, whole history) | `getWatching` (2 diary pages by rkey) | Only shows watched lately get a card (a dated watch in the last 180 days), at most 8; next episodes for at most 16 (`src/lib/watchingRank.ts`). Order (`nextUpCandidates`, `arrangeNextUp`, `placeUpcoming`): first the 3 most recently watched in-progress shows with an aired episode to watch (the first slots are for shows being watched; when the shows watched in the last 180 days are caught up, the next most recently watched started shows fill them, however long ago, from the floor's pool, before any add); then the watchlist shows the user bumped ("Bump next", the shelf item's `nextUpBumpedAt`, [lexicons §22](./lexicons.md#22-bump-next-december-2026)), most recently bumped first, with no 180-day, 30-day or count rule (`bumpedShows`; the index's and the scan's watchlist adds keep a bumped show whatever its `addedAt`); then up to 4 cards of shows put on the watchlist in the last 30 days (by the listItem's `addedAt`, set when the show goes on the watchlist and kept when a log rewrites the item), newest add first, at their next unwatched aired episode (S1E1 when never watched), a show logged since it was added counting as watched instead; then the other shows logged within 180 days, most recent first. **Upcoming cards**: a watchlist add or a bumped show with nothing aired to watch gets an upcoming card (the next listed episode, else the show detail's next scheduled one; from the reads the walk already made, no extra TMDB call): "Upcoming · Jan 24" where the episode title goes, no log button, it opens the season; it is never above 3rd place (watchable cards move up past it; with too few of them it sits as high as it must). A caught-up show being watched still gets no card until its next episode airs. **Removed shows**: a show the user took out of Next up (its shelf item's `nextUpHiddenAt`, [lexicons §21](./lexicons.md#21-removing-a-show-from-next-up-december-2026)) is left out of all of this, the floor's pool and the watchlist adds included (`shownInNextUp`). **Floor**: when those give fewer than 4 cards, it is topped up to 4 (never past the cap, the groups above unmoved) with shows started but not finished (a watched episode and a next aired unwatched one), however long ago, most recently watched first, skipping those already considered (`pickNextUpCards`, `floorPool`); their last watches come from the same index query over the whole history, run only then (PDS: the diary pages already read), and they are looked up one missing card at a time within the same 16-lookup ceiling (cache-first TMDB). A show appears once; once a watchlist show is logged it orders by its log. The adds come from the same watchlist rows (index) or the same listItem scan (PDS): no extra read. The PDS path can miss a show whose latest watch was written before the newest 200 records, so the A/B grid may differ there.  Both paths also return `watchlistTmdbIds` and `bumpedTmdbIds` (from the same rows) for Discover's season card, and `knownTmdbIds` for the Discover row: index `knownTvIds` (every logged or listed TV show); PDS every shelf in the same listItem scan plus those diary pages. |
| `/watchlist`, profile row (`watchlist`) | stored `tv_show_watchlist` items | `listWatchlist` | A **shared (space) watchlist always reads the PDS**: other members' entries aren't indexed. |
| Write lookups (`findWorkItem`, `ensureList`) | not used | one `getRecord` at the show's key (`<tmdbId>`); `ensureList` is just the shelf's fixed URI | Deterministic keys made the index lookup unnecessary: a write never scans and can't create a second shelf item. |

The Shows and Seasons views' pace and badges ("binged" levels, "as it aired") are computed by `showStats` (`src/lib/showStats.ts`); the rules and the reasoning behind them are in [badges.md](badges.md).

**Search and filters on `/history`** (`?q=&tag=&binge=` in the URL, `src/lib/historyFilter.ts`; matching in `src/lib/historySearch.ts`). The controls (`src/components/HistoryControls.tsx`): on phones a bottom bar (glass search field + round funnel Filters button; FloatingNav shows no Home there (page kind `history` keeps only its padding marker; the header wordmark goes home); lifted over the keyboard from `visualViewport`), at desktop widths a row under the title; both open the filter sheet (binge: Any = no filter, the stages, an info disclosure whose numbers come from `showStats`' `BINGE_LEVEL_MIN` and `BINGE_STANDARD_EPISODE_MINUTES`; tags: All + the account's tags). Every view takes them: `historyPage` / `historyShowsPage` / `historySeasonsPage` get the parsed filter, and with one set they match over **all** of the account's TV episode watches (`historyFilterWatches`: index `store.episodeWatchFacts`, ~5 ms for 5,000 rows, kept in memory until the account's next write; PDS fallback the in-memory watch index), never just the loaded page. Text: every word in the show title, the episode title (TMDB season listings), the note (the private note when the session can read one, else the public one) or a tag, case- and accent-blind. Tags: any of the chosen ones (`GET /api/history/tags`: the whole history's tags, most used first). Binge: the season's level (Episodes, Seasons) or the show's (Shows), by the same `enrichShowGroups` / `enrichSeasonGroups` → `showStats` the rows' badges come from. A Shows/Seasons row is in when any of its logs passes and keeps its whole stats; Episodes walk the matches in watched order with a `<ms>:<rkey>` cursor; Shows/Seasons reuse the watch-index pagers (`getHistoryShowsPage`, `getHistorySeasonsPage`) over the matching shows'/seasons' watches, so order and cursors are the unfiltered ones. **No stored binge index**: computing every show's and season's level for a 5,000-log account is ~7 ms with TMDB answered from memory (`scripts/history-filters-check.ts` measures it), so it is computed on demand and cached per account, keyed by the store's in-memory change generation (`store.changeGeneration`, bumped by every record write) and dropped after 10 minutes or when a TMDB lookup failed. The cost that matters is TMDB when cold: one show detail per show and one season listing per watched season (the test account: 156 + 443 = 599 requests, ~14 s once; then disk-cached for weeks) — the same requests paging through the whole Shows view makes. These whole-history lookups, and the Shows/Seasons pages' season listings, are fetched `shared` (`src/lib/historyLookups.ts`): they never spend or are refused by a guest's TMDB allowance, and at most 8 run at once across the process (queued, same cache entries and TTLs). They are only ever for shows and seasons the account has logged.

`src/lib/watchIndex.ts` and `src/lib/atproto/listItemCache.ts` remain as the fallback path; with the index ready they are never built or scanned.

## If the index fails mid-flight

Readiness covers the index being absent, incomplete or stale. Separately, every reader wraps its index answer (`indexOrPds` in `src/lib/appview/readers.ts`, and the write lookups in `records.ts`): a query that throws — file locked past the busy timeout, I/O error, corruption — is logged by error code only, answered from the PDS path instead, and trips a 60-second cooldown (`noteIndexReadFailure`) during which all readers use the PDS. The store is in-process SQLite, so there is no network call that can hang; the worst case is a 250 ms busy timeout before the fallback.

## Next slices

(a) Serve spaces accounts (enable and test the recency rule) and index other members' shared-watchlist entries. (b) Retire `watchIndex.ts` and `listItemCache.ts` once the index path has run in production for a while. (c) Social notes for followed accounts (the [network log index](./activity.md#network-log-index-the-activity-row) holds no note text on purpose; notes would need their own, opt-in design). (d) `/api/diary` still reads one `listRecords` page.

## Schema and migrations

All SQL is in `src/lib/appview/store.ts` and the per-area store modules it composes. The schema version is SQLite's `PRAGMA user_version`, and `MIGRATIONS` is a ladder of steps: opening the store (on the first use, which `src/instrumentation.ts` makes happen at startup) runs every missing step, one `BEGIN IMMEDIATE` transaction each, and refuses a file from a newer build. The current version is **19**.

| Version | What it added or changed |
| --- | --- |
| v1 | `accounts`, `records`, `watches`, `watch_tags`, `list_items`, `list_item_episodes`, `lists`, `backfill_stage`, `ingest_state` |
| v2 | `account_migrations` (one-time per-account moves, also used for Discover's dismissals) |
| v3 | `watches.watched_precision` |
| v4 | `private_notes`, `private_note_sync` (owner-only) |
| v5 | `network_logs`, `network_accounts`, `follow_lists`, `follows`, `network_profiles` (the Activity row) |
| v6 | `favorites`, `accounts.favorites_indexed_at` |
| v7 | lists move to `at.stim.tv.list` / `.listItem`: Popfeed and pre-rename rows dropped, accounts re-read |
| v8 | `tv_follows`, `accounts.follows_indexed_at`, `follows.via` |
| v9 | `friend_notes`, `friend_spaces` (metadata only) |
| v10 | the members directory columns on `network_profiles`, `network_accounts.logs_seen`, `accounts.settings_indexed_at` |
| v11 | `bsky_follows`, `suggest_prefs`, `suggest_dismissed`, `network_logs.note`; stored Bluesky follow lists deleted |
| v12 | `network_logs.rewatch`, `network_events` |
| v13 | `favorites` rebuilt with `kind` and `position`; `list_items.position` |
| v14 | `note_likes`, `notifications`, `notifications_seen` |
| v15 | `note_replies` |
| v16 | indexes only (`watches_notes_by_show`, `watches_notes_by_episode`, `network_logs_by_show`) |
| v17 | `show_meta`, `show_genres`, `genre_names` (History's genre filter) |
| v18 | `ratings`, `accounts.ratings_indexed_at` |
| v19 | `ratings` rebuilt so `rating` can be null |

```mermaid
erDiagram
  accounts ||--o{ records : "raw JSON"
  records ||--o| watches : "derived (at.stim.tv.log)"
  watches ||--o{ watch_tags : has
  records ||--o| list_items : "derived (listItem)"
  list_items ||--o{ list_item_episodes : has
  records ||--o| lists : "derived (list)"
```

The diagram shows the core: every record kept raw, and the diary and list tables derived from it. `favorites`, `tv_follows`, `ratings` and `private_notes` are keyed by the account's DID in the same way.

Adding a migration: append a step to `MIGRATIONS` (never edit an old one), keep it one transaction, and if it changes what rows mean, make accounts re-read (v6 and v8 clear `last_reconcile_at`). A deleted `appview.sqlite` is simply rebuilt by backfills on each account's next visit.
