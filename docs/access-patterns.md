# Access patterns: who fetches what, and when

> **2026-12-01 — readers moved onto the appview.** When the local index is ready for the signed-in account ([architecture → Readers and readiness](./architecture.md#readers-and-readiness)), every page below that reads the account's records answers from it with **zero PDS list/scan requests, cold or warm** ([measured below](#measured-appview-readers-2026-12-01)). The costs in the per-surface table are what the **fallback** path still pays: appview disabled (no `TVLOG_DATA_DIR`, e.g. previews), an account's first seconds before its backfill completes, an index marked stale, spaces-routed accounts, and the shared (space) watchlist.

Audited 2026-08-15 against the UX v2 stack (`settings-import` @ dc49dac). This doc answers: per surface, what hits the user's PDS, what hits TMDB, and what is cached where.

## The two ground truths

**PDS reads are barely cached in the app.** Every write, and almost every server render, re-lists records from the PDS over XRPC. The PDS-derived caches are: `listUriCache` in `src/lib/atproto/records.ts` (list-*container* URIs only); the Notes watch index (`src/lib/watchIndex.ts`, below); and the **listItem cache** (`src/lib/atproto/listItemCache.ts`): the last listItem scan per account, kept **60 s**, slimmed to the watchlist + currently-watching lists (plus Watched Shows items reduced to their identifiers, for the home's Discover row), read **only** by `listWatchlist` (public) and `listCurrentlyWatching` — i.e. the home, the `/profile` Watchlist row and `/watchlist`. Writes and show state (`findWorkItem`) never read it, so it can't cause a duplicate item. Every app listItem write (log, catch-up, watchlist add/remove, import) drops it, with a generation counter so a scan in flight across a write doesn't refill it with pre-write data. Staleness: a change made by another client (popfeed.social) shows up within 60 s. There is no cheaper way to find the watchlist: list membership is a `listType` field on each listItem and `listRecords` can't filter, so the scan is the only query.

**atproto has no query language.** `com.atproto.repo.listRecords` supports rkey-ordered pagination and nothing else — no filters, no server-side ranking. Every "shows in the currently-watching list", every "sort by watchedAt" is a full-collection pull followed by app-memory filter/sort. The cost of every such question scales linearly with library size, and none of it can be pushed to the PDS.

At the reference account's scale (5,541 watch records, ~650 listItems, ~76 currently watching), the listItem collection costs **7 sequential pages** (100/page, each awaiting the previous) each time any surface needs list state.

## TMDB caches

> **2026-12-01 — persisted.** Behind the in-memory maps there is now a disk tier (`tmdb-cache.sqlite` under `TVLOG_DATA_DIR`) with per-shape TTLs, stale-while-revalidate and stale-on-error ([architecture → TMDB cache](./architecture.md#tmdb-cache)). The "cold" TMDB counts below now apply only to a response the disk tier has never seen (or older than its fresh + grace window); after a restart or deploy they are ~0 ([measured below](#measured-tmdb-cache-across-restarts-2026-12-01)).

All in `src/lib/tmdb.ts`: module-level `Map`s (title, work detail, show detail, season episodes, episode ids, episode detail + credits, show cast, person + credits, per-credit episodes, movie + credits), all routed through one helper (`cached()`). Set `TMDB_LOG_REQUESTS=1` to log every outbound TMDB API call (path only) when measuring. Without the disk tier they behave as they always did: single-process, **no TTL, no size bound, never invalidated**, lost on every restart. With it, a hot entry expires with its response's fresh window (12 h show/season, 24 h episode, 3 days credits/movie/person) and is refreshed in the background. `search()` is the exception: **not cached at all** — each debounced search keystroke is a live TMDB call.

## Per-surface costs

| Surface | PDS reads / request | TMDB (cold → warm) | Notes |
|---|---|---|---|
| Landing (logged out) | 0 | 0 | cookie read only |
| Home (signed in) | **2 + 0–7** (two diary pages + the 7-page listItem scan when the listItem cache is cold) | ≤16 show + their seasons → **0** | scans are the latency floor; the home is the Discover row over the watching grid. Discover is TMDB `/trending/tv/week`: one list for every viewer, cached 6 h fresh + 18 h stale-while-revalidate (last copy on failure), fetched `shared` so it never touches a guest's lookup allowance, started at the top of the render and waited on for at most 1.5 s (then the row is left out and the fetch fills the cache). It is filtered per viewer by what the watching read already loaded (`knownTmdbIds`), so it adds **0 PDS reads** and at most **1 TMDB** call per 6 h per process. Only in-progress shows with a dated watch in the last 180 days are candidates, ranked by that watch: next episodes for the 10 most recent, up to 16 if caught-up ones leave fewer than 8 cards (`src/lib/watchingRank.ts`). So the TMDB cost no longer grows with the currently-watching list (a Trakt import can put hundreds of abandoned shows there). On the index path the ranking is one query over the last 180 days of watches; the PDS path reads the newest 200 diary records by rkey and can miss a show whose latest watch was written before them |
| Home: Friends row | 0 (no PDS of the viewer's; see Notes) | ≤10 show + ≤10 season → **0** (fetched `shared`: never a guest's allowance) | One local SQL query over the network log index joined with the viewer's cached follows ([architecture → Network log index](./architecture.md#network-log-index-the-friends-row)); never a per-friend call. Background, not on the render path: the viewer's `getFollows` when the cached list is over 6 h old (≤ 50 pages, one read at a time server-wide), `getProfiles` for row authors without a fresh profile (25 per call), and a one-page `listRecords` catch-up on a followed account's PDS the first time it is followed. Bounded by the same 1.5 s as Discover; a missing still falls back to backdrop/poster |
| Show page | **7** (full listItem scan to resolve ONE show's state) | 2 (+1 for a one-season show) → 0 | show detail + `aggregate_credits` (top 15 cast + top 20 crew kept; creators come from the show detail); a one-season show also fetches that season for its inline episode list. **Filtered to a person** (`?with=<personId>`, from a person page's Shows row): **+1 per credit that person has on the show** (`/credit/<id>`, usually 1; Sara Boustany on PEN15 has 2) **+1 for the person** when their `combined_credits` isn't cached already (in production it is, from the person page they came from), → 0 warm. The credit response carries each episode's name, air date, still and runtime, so no season calls; no extra PDS reads (the same listItem scan and diary index as above) |
| Season page | **7** (same scan) | 1–2 → 0 | show detail + the season (shared cache with the home's next-episode walk) |
| Episode page | **7** (same scan) | 1–3 → 0 | show detail + season (existence, prev/next) + the episode with `credits` (guest stars, cast and crew all from that one response); from a home card only the episode call is cold |
| Person page (`/person/<id>`) | 0 | 1 → 0 | `/person/<id>?append_to_response=combined_credits` — photo, bio and both rows (Shows, Movies) from that one response (up to ~200 KB for a prolific actor); kept in memory trimmed to the two rows, ≤30 cards each. No account reads at all |
| Movie page (`/movie/<id>`) | 0 | 1 → 0 | `/movie/<id>?append_to_response=credits` (top 20 cast + top 20 crew kept). Read-only — no account reads or writes. A separate cache from `getWorkDetail`, which drops the overview, runtime and cast The movie page also makes one request to letterboxd.com per movie (`/tmdb/<id>/`, redirect not followed, 2.5 s timeout, cached in memory) to learn the film's own URL for its Letterboxd link; it is streamed after the page and never blocks it. |
| Notes (show / season / episode pages) | **0 warm**; a **full diary scan** cold (56 pages on the reference account) | 0 (+1 cached season listing per noted season on the show page) | `src/lib/watchIndex.ts`: per-DID in-memory index of TV episode watches, built once, written through by `POST /api/log` and `PUT /api/log/note`, dropped by catch-up and import, refreshed in the background after 15 min. Streams behind `<Suspense>` so a cold build never delays the page |
| Search | 0 | 1 per debounced query, **uncached** | repeated/backspaced queries re-hit TMDB |
| Watchlist page | **0–7** (full scan, filtered; 0 when the listItem cache is warm) | 0 | display fields denormalized on records; the space-routed shared watchlist is not cached |
| User page (`/profile`) | **1 + 0–8** (one-page watch read for Recently watched; the listItem scan for the Watchlist row only when the 60 s listItem cache below is cold) | ≤12 show detail (one per distinct show among the ≤12 seasons kept; season posters come from the show detail, so no season calls) → **0** | account header renders from the session cookie; each row streams behind its own `<Suspense>`; Recently watched is one card per (show, season), grouped in memory from that one page; both rows stop at 12 cards, each heading has "See all" (`/history`, `/watchlist`). Recently watched has the same 100-highest-rkey window as `/api/diary` (below). Measured below |
| History (`/history` + `GET /api/history?cursor=`) | **1 per page** (50 records from the cursor; never the whole diary) | ≤ distinct shows + seasons on that page (≤16 in flight) → **0** | first page server-rendered behind `<Suspense>`, "Load more" fetches the next. Pages are in rkey (creation) order, re-sorted by `watchedAt` within the page and across everything loaded on the client, so a backdated/imported watch on a later page slots in above rows already shown. Through `resolveRouting` → fails closed for a spaces account. The **Shows** view is its own route, `GET /api/history/shows?cursor=` (fetched by the browser only when that view is chosen, so the Episodes page never waits on it): every show in the watch index (below), newest watch first, 30 per page, with lifetime counts/pace computed in memory (`src/lib/showStats.ts`) — **0 PDS warm**, the one full diary scan that builds the index cold (shared with Notes); **≤30 cached show details per page** (aired counts from `last_episode_to_air`) **plus one cached season listing per watched season of the page's shows** (runtimes and air dates, for the binge levels and "as it aired"; ≤6 in flight, disk-cached, a failed listing just means "unknown"). The **Seasons** view, `GET /api/history/seasons?cursor=`, works the same way with one row per (show, season), 30 per page: **0 PDS warm**, ≤30 season listings + one cached show detail per distinct show on the page. Cold TMDB cost for a page of N rows: Shows ≈ N + (watched seasons of those shows), Seasons ≈ N + (distinct shows); 0 once cached |
| History search and filters (`?q=&tag=&binge=` on `/history`, `/api/history*`; `GET /api/history/tags`) | **0** with the index ready (the account's TV watches from `watches`, kept in memory until its next write); PDS fallback: the in-memory watch index (the one full diary scan, shared with Shows/Notes) | a search or binge filter needs **one show detail per watched show + one season listing per watched season** (episode titles; runtimes for the binge levels), fetched `shared` (never a guest's allowance), ≤8 in flight across the process → **0** once cached; tags alone: **0** | Matched over the whole history, not the loaded page (`src/lib/historySearch.ts`); binge levels computed on demand (~7 ms warm for 5,000 logs) and cached per account until a write. Test account cold: 599 TMDB requests, ~14 s for the first binge filter; warm, the filter work is ≤15 ms of a ~0.3 s request |
| Favorites (show / season / episode pages, `/profile` row) | **0** on the index path; **1** (`listRecords` of `at.stim.tv.favorite`, one page for anyone with ≤100 favorites) on the PDS path, read beside the listItem lookup | 0 | the `/profile` row needs no TMDB: title and poster are on the records |
| Favorite toggle (`PUT` / `DELETE /api/favorite`) | **1 write** (putRecord / deleteRecord at the subject's key), no reads | 0–1 (`PUT` only: the show detail for title/poster, almost always cached by the page) | idempotent; no search |
| Lists (`/profile` row, `/lists`, `/lists/<rkey>`) | **0** on the index path; on the PDS path a `listRecords` walk of the list collection (1 page) **plus the full listItem scan** (7 pages on the reference account), filtered to non-shelf items | 0 | names, counts and posters are on the records (posterUrl is a TMDB URL, no blob) |
| Add-to-list sheet (show page) | **0** on open with the index ready (else the same walk as Lists); nothing on the show page itself, the sheet reads `GET /api/lists?tmdbId=` when it opens | 0 | |
| List writes (`/api/lists*`) | create/rename: 1 list read (1 page) + 1 getRecord; add: 1 getRecord + the list's items from the index (else the listItem scan); remove: 1 getRecord per item located; delete: the listItem scan (the authority, so no item is left behind) | add: 1 show detail (usually cached) | 1 write per create/rename/add; 1 per item + 1 for a delete |
| Settings | 0 | 0 | renders from session cookie by design |
| Log a watch | **~7–8 + 2–3 writes** | 1–2 → 0 | full listItem scan on every episode logged |
| Watchlist add/remove | **7 + 1–2 writes** | 0–1 | full scan per toggle |
| Import (read side) | 3 full scans — the watch scan is **56 pages** | prefetch at concurrency 4 | importer's own `listAllRecords` caps at 500 pages |

Writes also cost against the account's PDS write budget (Bluesky: 5,000 points an hour, 35,000 a day; create 3, update 2, delete 1): a log is 5–6 points (+2 with a private note), a catch-up of N episodes 3N + 2, an import 3 per play + 2–3 per show. Bulk jobs keep 1,000 of the hour and 3,000 of the day for interactive use ([architecture → PDS rate limits](./architecture.md#pds-rate-limits)).

## Measured: `/profile` and `/history` (2026-11-30)

Test account (app-password, public repo; 8 listItem pages ≈ 700–800 items, 2 on the watchlist), local production build, counted with a temporary outbound-`fetch` logger. "Row" times are the server-side data time of each Suspense row.

| | Recently watched | Watchlist row |
|---|---|---|
| **Before**, cold process | 1 watch page; 17 TMDB (20 cards); 212 ms | 8 listItem pages; 0 TMDB; 623 ms |
| **Before**, warm | 1 watch page; 0 TMDB; ~50 ms | 8 listItem pages (no cache); ~550 ms |
| **After**, cold | 1 watch page; 9 TMDB (12 cards); 250 ms | 8 listItem pages; ~740 ms |
| **After**, warm (≤60 s since home/profile/watchlist) | 1 watch page; 0 TMDB; ~50 ms | **0 pages; ~1 ms** |

Home → `/profile` → "See all" → `/watchlist` used to scan the listItem collection three times (24 pages); now once. `/history`: 1 watch page per page (first page ~750 ms page load cold, "Load more" ~450–550 ms), TMDB only for that page's shows/seasons. Shows view (2026-12-01, dev server, test account: ~5,000 episode watches, 156 shows): cold index ~4.8 s for the first page (index build + 30 show details; a pulsing list, then a dim "Counting every episode you've watched…" after 3 s), warm ~170–370 ms, "Load more" ~0.7 s with uncached show details; 6 pages to the end. At the reference account's scale (~650 listItems, ~5,500 watch records) the same code reads 1 watch page for Recently watched (diary size doesn't matter), 7 listItem pages cold / 0 warm for the Watchlist row, and 1 watch page per `/history` page (110 pages to reach the very end, one tap each).

**Recently watched → seasons (2026-12-01).** Same test account, dev server, counted with an outbound-`fetch` logger plus `TMDB_LOG_REQUESTS=1`, one `/profile` load cold then one warm. Before (12 episode cards spanning 4 shows / 5 seasons): cold 1 watch page + 8 listItem pages, **9 TMDB** (4 show + 5 season); warm 1 watch page, 0 TMDB. After (12 season cards spanning 8 shows, so the row now reaches further back): cold 1 watch page + 8 listItem pages, **8 TMDB** (show detail only); warm 1 watch page, 0 TMDB. The bound drops from ≤24 TMDB calls (12 show + 12 season) to ≤12, and a show detail fetched here is the one the show and season pages read.

Every request also pays the session restore before any of this: on the app-password test account that was **3 `refreshSession` calls per page load** (~120–300 ms each) — worth a look separately.

## Measured: appview readers (2026-12-01)

Test account (public repo; 5,656 watch records = 58 `listRecords` pages, 652 listItems = 8 pages), local production build, a **fresh server process per page**, one phone-emulated load cold and one warm reload. Outbound requests counted with a preloaded `fetch` logger. Every load also pays 1 session request (app-password sign-in), the same on both paths, not shown. TMDB counts were identical on both paths (they're the same code) and are not repeated.

| Page | Before: appview off — PDS `listRecords` pages, cold → warm | After: index ready — cold → warm |
|---|---|---|
| Home (`/`) | 9 (8 listItem + 1 diary) → 1 | **0 → 0** |
| `/profile` (both rows) | 9 (8 listItem + 1 diary) → 1 | **0 → 0** |
| `/watchlist` | 8 → 0 (60 s listItem cache) | **0 → 0** |
| `/history` Episodes, per page | 1 → 1 | **0 → 0** |
| `/history` Shows (`/api/history/shows`) | **58** (watch-index build), 4.4 s → 0, 0.2 s | **0, 0.8 s → 0, 0.35 s** |
| Show page `/show/1396` | **66** (8 listItem + 58 diary for Notes) → 8 | **0 → 0** |
| Season page | 66 → 8 | **0 → 0** |
| Episode page | 66 → 8 | **0 → 0** |
| Catch-up dry run (a write route's lookup) | 8 → 8 | **1 `getRecord` → 1** |
| Log a watch / watchlist add / remove (lookup before the write) | 8 listItem pages (+1–2 list pages once per process) | **1 `getRecord`** when the index has the work's item; when it has none (first log of a show) the full 8-page scan still runs, so a miss can never create a duplicate item; + the writes |

Index-side query cost (`EXPLAIN QUERY PLAN` on the same data; each uses an index on the account's range, never a table scan): a history page ~0.1 ms, the 100-record ranking window ~0.1 ms (the home now uses a 180-day per-show last-watch query instead, a range scan of `watches_by_time`; not re-measured), one show's watches ~0.15 ms, one show's listItems ~0.03 ms, the currently-watching list ~0.7 ms (JSON parse of 83 records), Recently watched ~0.3 ms, a Shows page ~2 ms + ~1 ms for its first watches (the one query that reads every TV watch of the account — ~5,100 index entries — because "every show by last watch" has no narrower index).

A/B (`GET /api/appview/status?ab=1`, test account, both paths computed in one request): history 5,656 watches in identical true order (and 6 of the 58 rkey-order PDS pages held rows that belong above earlier pages — the old reorder caveat); Shows 156 shows identical in order, last watch and stats; Recently watched identical to the whole diary in true order; show state and per-show diary watches identical for all 651 works; Watching items/ranking window/finished grid and the watchlist identical; write lookups (list containers, watchlist removal) identical. No mismatches.

## Measured: TMDB cache across restarts (2026-12-01)

Test account, local production build (`next start`) with `TMDB_LOG_REQUESTS=1` and a scratch `TVLOG_DATA_DIR`, one phone-emulated pass over home, a show (`/show/1396`), a season, an episode, a person (`/person/17419`), a movie (`/movie/603`), `/profile`, `/history` (Episodes) and `/api/history/shows` (Shows). Counts are outbound TMDB API requests for the whole pass.

| Pass | TMDB requests | Disk tier after |
|---|---|---|
| Cold (empty cache file, new process) | **70** (home 46, show/season/episode/person/movie 1 each, profile 0, history 5, Shows 14) | 70 rows, 483 KB |
| Same process again | 0 (all memory hits) | — |
| **After a server restart** | **0** (70 disk hits, then memory) | unchanged |
| TMDB down, every row aged 10 days (past fresh + grace), API pointed at a refused port | 25 attempts (24 concurrent from the home before the first failure opened the circuit, 1 on the show page), then none; **every page rendered** from stale copies (112 served) | unchanged |
| Same, API pointed at a host that accepts and never answers | 25 attempts, each cut at the 4 s fallback timeout; every page rendered; an uncached show (`/show/1399`) 404s after the 10 s timeout, as it would have (later) before | unchanged |
| Docker image, fresh volume: cold, then `docker restart`, same pass | 70 → **0**; all 184 `/_next/image` responses after the restart were `X-Nextjs-Cache: HIT` (178 files under `/data/image-cache`, 3.9 MB) | 70 rows |

Before this change every restart or deploy paid the cold column again, and a TMDB request that hung had no timeout.

## The latent bug worth knowing about

The app-path `listAllRecords` (`src/lib/atproto/records.ts`) caps at **20 pages = 2,000 records**; the importer's copy caps at 500. At ~10× current library size (~6,500 listItems), the app path **silently truncates**: watchlist, currently-watching, and show-state lookups start returning wrong answers with no error, while the importer keeps working. Any fix for the scan cost below also retires this.

## Where this goes next

*Mostly superseded by the appview readers above; kept for the fallback path.* In order of leverage:

1. **Per-DID in-memory listItem cache with write-through invalidation.** *Partly done:* the read-only list surfaces (home, `/profile` Watchlist row, `/watchlist`) share a 60 s, invalidate-on-write cache (above). Show/season/episode pages, every log and every watchlist toggle still pay the full scan (`findWorkItem`); extending the cache to show state, and patching it on write instead of dropping it, is the remaining step.
2. **A `watchedAt`-indexed diary read.** The home no longer reads the diary (that double `listWatches` is gone), and `/history` pages through the whole diary without reading it all — but in rkey order, so `/api/diary` and the user page's Recently watched row still carry the real limitation: it only ever sees the 100 highest-rkey watch records, then sorts within that window — recent watches whose rkey falls outside it are silently absent.
3. ~~**Bound + TTL the TMDB caches**~~ (done for the disk tier: bounded and TTL'd; the in-memory maps now expire entries with it but still have no size bound). **Cache `search()`** — still the only fully-uncached TMDB path.

The end state was always the appview (`docs/architecture.md`: Jetstream → SQLite) — that is what turns these questions into indexed local queries and is the right move once a second instance or a larger library outgrows in-process caching. Items 1–2 are the cheap interim that keeps the no-database property.
