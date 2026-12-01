# Architecture

## What this is

A thin wrapper around the data in **your own atproto PDS**: it writes your watch history there as interoperable records, reads it back to show your diary, and garnishes it with metadata fetched from TMDB. The app holds no data of its own — if it vanished tomorrow, your history is intact in your PDS and readable by any app that speaks the lexicons.

```mermaid
flowchart LR
  YOU([You]) --> APP["log.sims.computer<br/>the app"]
  APP -->|"writes + reads your watch records:<br/>what · when · tags · notes<br/>(shapes: see Record model)"| PDS[("Your PDS")]
  APP -->|"fetches display metadata:<br/>titles · posters · genres"| TMDB[("TMDB")]
  PDS -.->|"records hold TMDB ids only —<br/>no calls ever happen here"| TMDB
```

## How it's shaped

One Next.js app acting as UI + backend-for-frontend: the browser only ever talks to the app's own origin, and the app talks to the world. Pages still read the diary straight back out of the PDS; a local index (the [appview](#appview), below) now fills alongside in shadow mode, for later slices to read from. A CLI importer writes history in bulk through the same record library.

```mermaid
flowchart TB
  subgraph browser [Browser]
    UI["Diary (/) · Search (/search) · Login (/login)"]
  end

  subgraph app ["Next.js app — log.sims.computer"]
    direction LR
    subgraph api ["API routes (BFF — everything same-origin)"]
      AUTH["/api/auth/*<br/>OAuth + app-password sessions"]
      LOGAPI["/api/log · /api/diary"]
      TPROXY["/api/tmdb/*<br/>search + title proxy<br/>(key stays server-side)"]
      NIMG["/_next/image<br/>poster proxy"]
    end
    subgraph libs [Server libs]
      SESS["iron-session<br/>sealed httpOnly cookie"]
      RECLIB["records lib<br/>(lexicon shapes, upserts)"]
      TMDBLIB["TMDB client + cache"]
    end
  end

  IMP["scripts/import-trakt.ts<br/>(CLI, Trakt export zip)"]

  subgraph atnet [atproto network]
    IDR["handle → DID → PDS<br/>(plc.directory)"]
    PDS[("User's PDS<br/>(source of truth)")]
  end

  subgraph meta [metadata]
    TMDB[("TMDB API")]
  end

  UI -->|"fetch (same-origin only)"| api
  AUTH --> SESS
  AUTH --> IDR
  AUTH -->|"OAuth (DPoP) or<br/>com.atproto.server.createSession"| PDS
  LOGAPI --> RECLIB
  RECLIB -->|"putRecord / listRecords"| PDS
  TPROXY --> TMDBLIB
  TMDBLIB -->|"titles · posters · genres"| TMDB
  NIMG --> TMDB
  IMP -->|"app password,<br/>applyWrites batches"| PDS
  IMP --> TMDB
```

Invariants worth knowing without reading code:

- **Same-origin rule**: no browser request ever leaves the app's origin — TMDB data comes through the proxy routes, posters through `/_next/image`. Keeps the TMDB key server-side and the whole app observable to Aviator verify's collector (which drops cross-origin traffic).
- **Two auth paths**: OAuth (confidential client, DPoP) for humans; app-password sessions for the importer and automation. `/api/auth/test-login` is env-gated — active only where `ATP_TEST_*` secrets exist (preview), absent in production.
- **Sign-in state**: the iron-session cookie (400 days) names the DID; the tokens behind it live server-side — OAuth sessions and the client signing key, plus the latest rotated app-password tokens — in JSON files under `TVLOG_DATA_DIR` (`src/lib/durableStore.ts`), so a restart doesn't sign anyone out. Unset (dev), they are in memory. The device remembers accounts in `localStorage` (`tvlog.rememberedAccounts`) for one-tap "Continue as" on `/login`.
- **Client reuse**: `experimental.staleTimes` (`next.config.ts`) keeps each visited page's RSC payload in the browser for 5 minutes, so going back to a page, or tapping into one again, within that window paints it instantly with no server render. The price is that every client mutation must call `router.refresh()` on success, which drops that cache: the log sheet's callers (Watching card, episode row, episode page — catch-up included), note save/delete, watchlist add/remove (show page and `/watchlist` grid), spaces changes in Settings, and the end of an import. Sign-in and sign-out are full page loads, which start with an empty cache. A new write path that skips `router.refresh()` shows stale pages for up to 5 minutes. The service worker still caches no pages.
- **Single-process assumptions**: OAuth login state (one round trip) and the TMDB cache are in-memory. Fine for one instance; these can move to the appview's store. The appview itself is single-process too: one SQLite connection and one Jetstream socket per process.

## Deeper dives

- [Lexicons — what we speak, and to whom](./lexicons.md)
- [Record model & Popfeed interop](./records.md)
- [Appview — the local index (shadow mode)](#appview), below
- Deploy topology (nimbus, Cloudflare) — *not built yet; same*

## Appview

A local, queryable copy of the records of **accounts that have signed in to tvlog**: one SQLite file next to the session files. The PDS stays the source of truth; the index is rebuilt from it at any time. **Shadow mode:** it fills and stays current, but no page reads it yet.

```mermaid
flowchart LR
  PDS[("User's PDS<br/>(truth)")] -->|"backfill / reconcile<br/>listRecords"| DB[("appview.sqlite")]
  JS["Jetstream<br/>(public firehose)"] -->|"live commits"| DB
  APP["tvlog writes"] -->|"write-through"| DB
  DB -.->|"next slice"| PAGES["pages"]
```

**What is indexed.** `computer.sims.log.watch` (the diary), `social.popfeed.feed.listItem` and `social.popfeed.feed.list` (Popfeed lists, watchlist, currently watching), and the user's *own* `computer.sims.log.watchlistItem` entries in their shared-watchlist space. Every record is kept raw (`records`: did, collection, rkey, cid, source `repo|space`, JSON) and derived into indexed tables: `watches` (+ `watch_tags`) by watched time, show, and show+season+episode; `list_items` (+ `list_item_episodes`) by list type and show; `lists`. `accounts` holds handle, PDS, routing (public repo or space) and backfill/reconcile state. All SQL lives in `src/lib/appview/store.ts` (typed functions, no ORM, `user_version` migration ladder), so a later move to Postgres is one file; record → row rules are pure functions in `derive.ts`.

**Data flow.**

1. **Backfill** (`backfill.ts`) — the first time `resolveRouting` runs for a signed-in account (i.e. its first page after sign-in), the whole account is read, collection by collection, from where its routing says: diary from the public repo or the diary space, lists always from the public repo, shared-watchlist entries from that space. Sequential pages of 100 into a staging table (one transaction per page), then swapped in in one transaction — records gone from the PDS disappear here too. Public-repo reads are unauthenticated (anyone can `listRecords`); space reads use the user's agent. Test account: 68 pages, 6,313 records, ~4.5 s, ~17 MB file.
2. **Live ingest** (`jetstream.ts`) — one Jetstream v2 socket per process (`wss://jetstream.us-{east,west}.bsky.network/xrpc/network.bsky.jetstream.subscribeEvents`), filtered to the indexed public collections and the indexed DIDs, started from `src/instrumentation.ts`. The cursor (unix µs of the last applied event) is persisted; a reconnect resumes 5 s before it — by time, because `seq` differs per host — so restarts and host failover lose nothing (delivery is at-least-once; applying is idempotent on did+collection+rkey with a cid compare). A new account means a reconnect with the new filter (v2 has no in-band filter update). A cursor older than ~20 h (Jetstream's replay window is bounded) or none: reconnect live and re-read every public-routed account instead. Reconnects back off 1 s → 5 min, alternating hosts; a handshake that hangs is dropped after 15 s; 30 min of silence forces a reconnect (cheap with a cursor) so a half-open socket can't stall ingest. The request carries only the DID/collection filter and the cursor.
3. **Write-through** — every successful create/put/delete/applyWrites in `src/lib/atproto/write.ts` is reported to the appview (`writeObserver.ts`) and applied at once; Jetstream delivers the same commit later and it is a no-op.
4. **Reconcile** — public-routed accounts are re-read daily (a 30-min timer checks), and on sign-in if the last read is over 6 h old; a Jetstream `#sync` event or an applyWrites without per-record results re-reads that account.

**Spaces accounts.** A diary space is not on any firehose, so for these accounts the index is refreshed by an authenticated re-read whenever the user is active (`resolveRouting`) and the last one is over 15 min old — the same cadence as the in-memory watch index. Between visits nothing refreshes it, and another member's shared-watchlist entries are not indexed (cross-member reads need the credential dance; a later slice).

**Privacy and trust.** The file holds record contents, including private diary notes from spaces — treat it like the session files: `0600` (its WAL/SHM too) inside the `0700` `TVLOG_DATA_DIR`, never logged (logs carry error names/codes and counts, never record bodies). No tokens or session material are stored. Anything an account ever published to its public repo was public on the firehose the moment it was written; moving the diary into a space later doesn't retract that from anyone who indexed it (this index included, until its next backfill of that account replaces the diary from the space). `/api/healthz` exposes only non-sensitive state (`appview: { enabled, driver, schemaVersion, accounts, jetstream: { state, connected, cursorAgeSeconds } }`; cursor age grows while the followed accounts are quiet). `GET /api/appview/status` (signed in, caller only) shows the caller's backfill state, counts per collection, and agreement — counts plus a hash of sorted rkeys — with the in-memory watch index when warm, and with `?live=1` a fresh read-only PDS scan; `POST` re-runs the caller's backfill.

**Failure behaviour.** Everything is fail-soft and fire-and-forget: no `TVLOG_DATA_DIR` (dev, previews) or `TVLOG_APPVIEW=off` → disabled, app unchanged; a file that won't open or migrate → disabled for that process, logged; a lock or bad record → that operation is skipped and logged, the next reconcile repairs it (writes give up after 250 ms rather than block the event loop); stream down → backoff and resume from the cursor. None of it can fail a page or a write.

**Driver.** Node's built-in `node:sqlite` (`DatabaseSync`), loaded via `process.getBuiltinModule` so the bundler never sees it. Unflagged since Node 22.13; the image is `node:22-slim` (22.23 when checked) and `engines` requires ≥ 22.19. Chosen over `better-sqlite3` because nothing native has to compile in the image or be traced into Next's standalone output, and the importer CLI can load the store under plain Node. Costs: Node prints one `ExperimentalWarning` at start, and the API is synchronous (fine for one process and short statements).

**Next slices.** (a) Move readers onto the index — `/history` in true watched order (keyset pages on `watched_ms`) and its Shows stats, the `/profile` rows, show/season/episode watched state and notes, the home — removing the `listRecords` scans in [access-patterns](./access-patterns.md), each reader falling back to today's PDS read while the account's backfill isn't complete. (b) Retire `src/lib/watchIndex.ts` and `src/lib/atproto/listItemCache.ts`. (c) Index followed accounts, for social notes.
