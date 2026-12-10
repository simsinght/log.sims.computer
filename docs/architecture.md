# Architecture

## What this is

A diary app over the data in **your own atproto PDS**: it writes your watch history there as interoperable records, reads it back to show your diary, and garnishes it with metadata fetched from TMDB. **The PDS is the source of truth**: if tvlog vanished tomorrow, your history is intact there and readable by any app that speaks the lexicons. The server does keep data of its own, all of it derived or operational: a disposable SQLite index of signed-in accounts' records (the [appview](#appview); private notes included, rebuilt from the PDS if deleted), friends' notes metadata (never their text), durable sign-ins (OAuth sessions and signing key), and caches (TMDB responses, optimized images, metrics). Where it lives: [deploy](./deploy.md).

```mermaid
flowchart LR
  YOU([You]) --> APP["tvlog<br/>tvlog.sims.computer · tv.stim.at · tvlog.stim.at"]
  APP -->|"writes + reads your records:<br/>what · when · tags · notes"| PDS[("Your PDS<br/>source of truth")]
  APP <-->|"fast reads; fed by backfill,<br/>Jetstream and own writes"| IDX[("Appview index<br/>SQLite, disposable")]
  APP -->|"titles · posters · genres"| TMDB[("TMDB")]
```

## How it's shaped

One Next.js app acting as UI + backend-for-frontend: the browser only ever talks to the app's own origin, and the app talks to the world. Pages read the account's records from a local index (the [appview](#appview), below) when it is ready for that account, and straight from the PDS otherwise; writes always go to the PDS. A CLI importer writes history in bulk through the same record library.

```mermaid
flowchart TB
  subgraph browser [Browser / PWA]
    UI["Home · Show / season / episode · History · Lists · Watchlist<br/>Profile · Search · Settings · Login"]
  end

  subgraph app ["Next.js app — tvlog.sims.computer · tv.stim.at · tvlog.stim.at"]
    direction LR
    subgraph api ["API routes (BFF — everything same-origin)"]
      AUTH["/api/auth/*<br/>OAuth + app-password sessions"]
      LOGAPI["/api/log · /api/history · /api/lists<br/>/api/watchlist · /api/favorite · /api/follow …"]
      TPROXY["/api/tmdb/*<br/>search + title proxy<br/>(key stays server-side)"]
      NIMG["/_next/image<br/>poster proxy"]
    end
    subgraph libs [Server libs]
      SESS["iron-session<br/>sealed httpOnly cookie"]
      RECLIB["records lib<br/>(lexicon shapes, upserts)"]
      TMDBLIB["TMDB client + cache"]
      APPV["appview<br/>(SQLite index + readers)"]
    end
  end

  JET["Jetstream<br/>(live commits)"]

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
  LOGAPI -->|"reads when ready"| APPV
  RECLIB -->|"putRecord / listRecords"| PDS
  RECLIB -->|"write-through"| APPV
  APPV -->|"backfill"| PDS
  JET --> APPV
  TPROXY --> TMDBLIB
  TMDBLIB -->|"titles · posters · genres"| TMDB
  NIMG --> TMDB
  IMP -->|"app password,<br/>applyWrites batches"| PDS
  IMP --> TMDB
```

Invariants worth knowing without reading code:

- **Same-origin rule**: no browser request ever leaves the app's origin — TMDB data comes through the proxy routes, posters through `/_next/image`. Keeps the TMDB key server-side and the whole app observable to Aviator verify's collector (which drops cross-origin traffic).
- **Two auth paths**: OAuth (confidential client, DPoP) for humans; app-password sessions for the importer and automation. `/api/auth/test-login` and `/api/debug/**` are gated (`src/lib/debugRoutes.ts`): on under `next dev`; in a production build only with `TVLOG_DEBUG_ROUTES=on`, which `.aviator/scripts/preview-setup.sh` sets; otherwise 404. test-login also needs the `ATP_TEST_*` secrets (preview only).
- **Narrow OAuth scopes** (`src/lib/atproto/scopes.ts`): neither OAuth client asks for `transition:generic`, so the consent screen lists only tvlog's data, never the user's Bluesky profile, posts, follows or preferences. Both ask only for `repo:` on the six public-repo collections the app writes, all its own (`at.stim.tv.log`, `.settings`, `.favorite`, `.list`, `.listItem`, `.follow`); the spaces client adds `include:at.stim.tv.permissions`. With `TVLOG_OAUTH_INCLUDE=on` the six collapse into one `include:at.stim.tv.authApp` (falling back to the explicit scopes on `invalid_scope`). A session granted an older scope that can't write the lists is asked to sign in again (`ReauthPrompt`, [lexicons §11](./lexicons.md#11-own-lists-december-2026)); one that can't write follows is asked only when it taps Follow ([lexicons §12](./lexicons.md#12-follows-december-2026)).
- **Sign-in state**: the iron-session cookie (400 days) names the DID; the tokens behind it live server-side — OAuth sessions and the client signing key, plus the latest rotated app-password tokens — in JSON files under `TVLOG_DATA_DIR` (`src/lib/durableStore.ts`), so a restart doesn't sign anyone out. Unset (dev), they are in memory. The device remembers accounts in `localStorage` (`tvlog.rememberedAccounts`) for one-tap "Continue as" on `/login`.
- **Several hosts, one app**: the instance answers on every origin in `TVLOG_HOSTS` (tvlog.sims.computer, tv.stim.at, tvlog.stim.at), each a separate OAuth client and a separate cookie jar; anything built from a host comes from that allowlist, never from a raw `Host` header. See [Hosts](#hosts).
- **Client reuse**: `experimental.staleTimes` (`next.config.ts`) keeps each visited page's RSC payload in the browser for 5 minutes, so going back to a page, or tapping into one again, within that window paints it instantly with no server render. The price is that every client mutation must call `router.refresh()` on success, which drops that cache: the log sheet's callers (Watching card, episode row, episode page — catch-up included), note save/delete, watchlist add/remove (show page and `/watchlist` grid), list changes (the add-to-list sheet when it closes after a change, and every edit on `/lists` and a list page), spaces changes in Settings, and the end of an import. Sign-in and sign-out are full page loads, which start with an empty cache. A new write path that skips `router.refresh()` shows stale pages for up to 5 minutes. The service worker also keeps saved copies of visited pages, but serves them only when the server can't be reached — see [Offline](#offline).
- **Back to /history**: the router cache keeps a page's server payload, not client state, so `/history` would come back as one page of Episodes (Seasons/Shows refetched behind a skeleton, scroll at the top; after any `router.refresh()`, `history/loading.tsx` too). `src/lib/historySnapshot.ts` keeps one in-memory snapshot of it (view, search/filters, every loaded row, scroll; one account, 10 minutes, 500 rows a view) and restores it when a back/forward traversal lands on the same URL — in the loading fallback and the Episodes Suspense fallback as well, so nothing on screen changes when the payload arrives — then re-reads page 1 of the view on screen and swaps in fresh rows (keeping the top row in place) only if something changed. A link or nav tap to `/history` is a fresh visit and loads fresh.
- **Single-process assumptions**: OAuth login state (one round trip) is in memory, and the TMDB cache's hot tier is per process (its disk tier is one SQLite file under `TVLOG_DATA_DIR`). Fine for one instance. The appview itself is single-process too: one SQLite connection and one Jetstream socket per process.
- **Stranger-chosen hosts go through the SSRF guard** (`src/lib/net/safeFetch.ts`): the server sits on a home network, and a DID document, PDS URL or authorization server is chosen by whoever signs in or is looked up. The OAuth client, every `AtpAgent`, identity resolution (did:web documents; the PDS URL a document names is vetted) and every direct read of someone's PDS use it: https on the default port, public addresses only (the connection goes to a vetted address), no redirects, timeouts and a size cap. Fixed hosts (TMDB, `plc.directory`, `bsky.social`, `public.api.bsky.app`, the relay) use plain `fetch` with a timeout.
- **Fails closed without a session secret**: a production server without a 32+ char `SESSION_SECRET` refuses to start (`src/lib/sessionOptions.ts`, `src/instrumentation.ts`).

## Deeper dives

- [Lexicons — what we speak, and to whom](./lexicons.md)
- [Record model](./records.md) (and the move off Popfeed's records: [lexicons §11](./lexicons.md#11-own-lists-december-2026))
- [Appview — the local index](#appview), below
- [Trakt import: TV only](#trakt-import-tv-only), below
- [Custom lists](#custom-lists), below
- [TMDB cache](#tmdb-cache), below
- [Profiles and follows — other people's pages, following on tvlog, Find friends](#profiles-and-follows), below
- [Friends and guests — who gets what (the owner-tier friend list; not the tvlog graph)](#friends-and-guests), below
- [Resource metrics — where the server's time and memory go](#resource-metrics), below
- [Hosts — one instance on several domains](#hosts), below
- [Offline — saved pages in the service worker](#offline), below
- [Deploy — the container on nimbus, behind Cloudflare](./deploy.md)
- [Configuration — every environment variable](./config.md)

## Hosts

One process answers on several public origins, listed in `TVLOG_HOSTS` (comma-separated origins or bare hostnames, primary first; unset it falls back to `BASE_URL`, so a single-host deploy is unchanged). `src/config/hosts.ts` parses the list and resolves a request's origin: `X-Forwarded-Host`, then `Host`, each matched (lower-cased, trailing dot and default port dropped) against the list; anything else — an unknown, spoofed or IP host — is answered as the primary. A header value is never echoed into a URL: it only selects a configured origin. `requestOrigin()` (`src/lib/requestOrigin.ts`) is the request-scoped helper for route handlers and server components; the middleware calls `originForHeaders` directly.

```mermaid
flowchart LR
  REQ["request on host X"] --> RES["resolve X against TVLOG_HOSTS<br/>(unknown → primary)"]
  RES --> CL["OAuth client (X, tag)"]
  CL --> ST["state: nonce → (X, tag)"]
  ST --> CB["callback: code exchanged<br/>by (X, tag)"]
  CB --> SS["session record per DID,<br/>stamped (X, tag)"]
  SS --> RE["restore / refresh on any host<br/>uses the stamped client"]
```

**OAuth: one client per (origin, tag).** A web client's `client_id` is its metadata URL and its redirect URI must be on that origin, so each host publishes its own `/api/auth/client-metadata.json` and `/api/auth/spaces-client-metadata.json` (`client_id`, `client_uri`, `redirect_uris`, `jwks_uri` on that host; scopes identical; one shared signing key, so the jwks are the same everywhere). `getOAuthClient(tag, origin)` keeps one `NodeOAuthClient` per pair; all of them share one state map and one session map (`oauth-store.ts`), and the SDK's refresh lock is process-wide and keyed by DID.

- **Sign-in** on host X authorizes with X's client (`authorizeWithFallback(tag, input, X)`); the upgrade to the spaces client does the same.
- **State**: each client's wrapped state store records `nonce → { origin, tag }`; the callback resolves it single-use (`resolveCallbackClient`). An unknown nonce falls back to the callback's own host and the default client; a bare-tag entry (older format) is the primary host.
- **Sessions**: there is still ONE stored OAuth session per DID (the newest grant wins). Each client's session-store wrapper stamps the record with `tvlogClient: { origin, tag }` on every write (sign-in and refresh); the SDK ignores the extra field. `getAuthedAgent` and sign-out restore with the stamped client (`getSessionOAuthClient`), whatever host the request came in on and whatever tag the cookie remembers: a cookie on host A whose account's newest grant was made through host B (or B's spaces client) keeps working, because refresh happens server-side with the client the tokens were issued to. A record without a stamp (everything from before multi-host) is the primary host with the cookie's `oauthClient` tag — exactly the client that restored it before, so nobody is signed out by the change.
- **Consent per host**: the authorization server sees three apps, so a user approves tvlog once per domain they sign in on.
- **Removing a host** from `TVLOG_HOSTS` stops serving its metadata; sessions stamped with it still restore with its client, but their next refresh fails once the authorization server can no longer fetch that metadata, and those users sign in again.

**Everything else per host.** Cookies are host-only (no `Domain`), so a sign-in on one domain doesn't carry to another. Redirects from the auth routes and the middleware's sign-in redirect use the request's configured origin. The manifest's `id`, `start_url` and `scope` are relative, so each domain installs as its own PWA; the service worker is scoped to its own origin. `/install` names the host being viewed. The share button uses `window.location.origin`. **Records never vary by host**: nothing writes an origin into a record or lexicon. `/api/healthz` reports `hosts` (how many are configured). Checks: `node scripts/hosts-check.ts`.

**Link previews.** The root layout's `generateMetadata` sets `metadataBase` to the request's configured origin, so the Open Graph / Twitter tags (`og:url`, `og:image`, `twitter:image`) are absolute URLs on the host that was asked (the primary for an unknown one). The card is one static, generic image, `public/og/tvlog-card.png` (1200x630, `summary_large_image`), served without a session (`/og/` is on the gate's public list). Every other page inherits the same card; the app's pages are signed-in only, so a crawler asking for `/show/…` gets the middleware's 307 to `/login`, which carries the same tags. The tagline and description live in `src/lib/siteCopy.ts` (landing page, manifest, metadata).

**Icons and the card: regenerating.** The source art is `assets/icon/tvlog-icon.svg`. `node scripts/build-icons.mjs` (sharp, already installed) rebuilds every raster: `src/app/apple-icon.png`, `src/app/favicon.ico`, `public/icons/icon-{32,192,512}.png`, `public/icons/icon-maskable-512.png` and `public/og/tvlog-card.png`. The favicon `src/app/icon.svg` and `components/TvlogMark.tsx` are hand-kept cuts of the same drawing. The card's text is pre-outlined to paths in `assets/og/text-paths.json`, so the render needs no fonts and is the same on any machine; to change the wordmark or tagline, re-outline first with `scripts/outline-og-text.py` (needs `pip install fonttools` and macOS's Arial; usage in the file), update `TAGLINE` in `siteCopy.ts` to match, then rebuild. Bluesky and other sites cache cards, so a changed image may take a while to show on links already shared.

## Offline

When the server can't be reached (NAS down, no signal), the installed app still opens and shows recently visited pages, read-only, marked as a saved copy. All of it lives in `public/sw.js` (production builds only).

```mermaid
flowchart LR
  PAGE["page / client nav"] --> SW["service worker"]
  SW -->|"network first"| SRV["tvlog server"]
  SW -.->|"only if unreachable"| SAVED[("saved copies<br/>(per account)")]
  SRV -->|"200 + x-tvlog-acct"| SAVED
```

**Rules.**

| Request | Strategy | Saved when |
| --- | --- | --- |
| Page navigation (HTML) | network first; saved copy on network error, gateway status (502/504/52x/530 — Cloudflare while the NAS is down) or, when a saved copy exists, after 4 s; otherwise `/offline.html` (which lists saved pages) | 200 `text/html`, not redirected, carries `x-tvlog-acct`, not `/login` |
| RSC payload (`RSC: 1`, client navigation / `router.refresh()`) | network first, no timeout unless the server failed in the last 30 s (then 2.5 s); saved payload on failure; none saved → network error, which makes Next do a full document load that the row above answers | 200 `text/x-component` with `x-tvlog-acct`; keyed by the full URL (`_rsc` is Next's hash of the router-state headers, so a URL match is an exact match); one cache per build |
| Prefetch (`Next-Router-Prefetch`) | not touched | never |
| `/_next/static/**` | cache first (content-hashed) | 200; tagged with the build that last used it; current + previous build kept |
| `/_next/image` | cache first, background refresh after 7 days (URLs are content-addressed) | 200 `image/*`, max 300 (oldest evicted) |
| icons, manifest, `/offline.html` | network first, saved copy offline | 200 |
| `/api/*` GET, `/sw.js`, range requests, cross-origin | not touched | never |
| `/api/*` non-GET (writes) | network; device offline or server unreachable → `503 {"error":"You're offline — not saved"}` plus a toast. Never aborted once sent (it may have been saved) | never |

Saved pages: max 150 URLs and 30 days, payloads max 300 per build; pruned after saves and on worker activation.

**Whose data.** The middleware stamps every signed-in response (gated paths, and `/` when signed in) with `x-tvlog-acct` — the first 16 hex of SHA-256 of the DID (`src/lib/offlineHeaders.ts`) — and `x-tvlog-build`. Only stamped responses are saved, into `tvlog-u-<acct>-pages|-img|-rsc-<build>` caches. The root layout also posts the key to the worker on every load (null when signed out). Any change of account — including to none — deletes every `tvlog-u-*` cache; so does `POST /api/auth/logout` passing through the worker. With no known account nothing is served from saved pages. The worker never reads cookies. Build assets (`tvlog-static`) contain no user data and survive sign-out.

**Builds.** `next.config.ts` fixes one build id per `next build` (`generateBuildId`, inlined as `TVLOG_BUILD_ID`). The first response from a new build drops payload caches of other builds, static assets and saved pages of builds older than the previous one. A replayed payload from another build would also be caught by Next itself (it compares the payload's build id and falls back to a full load). The worker keeps the existing `skipWaiting` + `clients.claim` takeover and never reloads pages. `/sw.js` is served `Cache-Control: no-cache, no-store, must-revalidate` so neither the HTTP cache nor Cloudflare can pin an old worker.

**What the user sees.** Online: nothing different — the network answer always wins when it arrives (a document that takes over 4 s while a saved copy exists is the one exception: the saved copy shows, the late answer refreshes it and the page refreshes itself). Saved copy: a slim pill top-right, "Offline · saved copy from 2:14 PM" (`src/components/OfflineIndicator.tsx`; documents mark themselves via a `Server-Timing: tvlog-saved` entry, payloads via a worker message). While shown, the page probes `/api/auth/session` every 15 s (and on `online` / becoming visible) and calls `router.refresh()` once it answers; the fresh payload clears the pill. Never-visited page: `/offline.html` with links to up to 30 saved pages.

**iOS.** Installed web apps keep their own storage (not Safari's 7-day no-use rule) with the browser's quota, but WebKit can still evict under storage pressure, so a saved copy is best-effort. A standalone cold start goes through the worker, so the start URL `/` is served from the saved home when the server is down. Navigation preload is deliberately not used (it would add a second request path for OAuth navigations); range requests are passed through untouched.

## Appview

A local, queryable copy of the records of **accounts that have signed in to tvlog**: one SQLite file next to the session files. The PDS stays the source of truth; the index is rebuilt from it at any time. Pages read from it through one seam (`src/lib/appview/readers.ts`) whenever it is [ready](#readers-and-readiness) for the signed-in account, and fall back to their original PDS reads otherwise.

```mermaid
flowchart LR
  PDS[("User's PDS<br/>(truth)")] -->|"backfill / reconcile<br/>listRecords"| DB[("appview.sqlite")]
  JS["Jetstream<br/>(public firehose)"] -->|"live commits"| DB
  APP["tvlog writes"] -->|"write-through"| DB
  DB -->|"readers.ts<br/>(when ready)"| PAGES["pages"]
  PDS -.->|"fallback: the original scans"| PAGES
```

**What is indexed.** `at.stim.tv.log` (the diary), `at.stim.tv.listItem` and `at.stim.tv.list` (the shelves and custom lists; Popfeed's collections until schema v7), the user's *own* `at.stim.tv.watchlistItem` entries in their shared-watchlist space, `at.stim.tv.favorite` (public repo, for every account; see [Favorites](#favorites)), and `at.stim.tv.follow` (public repo; see [Profiles and follows](#profiles-and-follows)). Every record is kept raw (`records`: did, collection, rkey, cid, source `repo|space`, JSON) and derived into indexed tables: `watches` (+ `watch_tags`) by watched time, show, and show+season+episode; `list_items` (+ `list_item_episodes`) by list type and show; `lists`. `accounts` holds handle, PDS, routing (public repo or space) and backfill/reconcile state. All SQL lives in `src/lib/appview/store.ts` (typed functions, no ORM, `user_version` migration ladder), so a later move to Postgres is one file; record → row rules are pure functions in `derive.ts`.

**Data flow.**

1. **Backfill** (`backfill.ts`) — the first time `resolveRouting` runs for a signed-in account (i.e. its first page after sign-in), the whole account is read, collection by collection, from where its routing says: diary from the public repo or the diary space, lists always from the public repo, shared-watchlist entries from that space. Sequential pages of 100 into a staging table (one transaction per page), then swapped in in one transaction — records gone from the PDS disappear here too. Public-repo reads are unauthenticated (anyone can `listRecords`); space reads use the user's agent. Test account: 68 pages, 6,313 records, ~4.5 s, ~17 MB file.
2. **Live ingest** (`jetstream.ts`) — one Jetstream v2 socket per process (`wss://jetstream.us-{east,west}.bsky.network/xrpc/network.bsky.jetstream.subscribeEvents`), filtered to the indexed public collections and the indexed DIDs, started from `src/instrumentation.ts`. The cursor (unix µs of the last applied event) is persisted; a reconnect resumes 5 s before it — by time, because `seq` differs per host — so restarts and host failover lose nothing (delivery is at-least-once; applying is idempotent on did+collection+rkey with a cid compare). A new account means a reconnect with the new filter (v2 has no in-band filter update). A cursor older than ~20 h (Jetstream's replay window is bounded) or none: reconnect live and re-read every public-routed account instead. Reconnects back off 1 s → 5 min, alternating hosts; a handshake that hangs is dropped after 15 s; 30 min of silence forces a reconnect (cheap with a cursor) so a half-open socket can't stall ingest. The request carries only the DID/collection filter and the cursor.
3. **Write-through** — every successful create/put/delete/applyWrites in `src/lib/atproto/write.ts` is reported to the appview (`writeObserver.ts`) and applied at once; Jetstream delivers the same commit later and it is a no-op.
4. **Reconcile** — public-routed accounts are re-read daily (a 30-min timer checks), and on sign-in if the last read is over 6 h old; a Jetstream `#sync` event or an applyWrites without per-record results re-reads that account.
5. **List copy** — once per account, in the background (`migrateLists`): the account's Popfeed TV shelves and tvlog-made custom lists are copied to `at.stim.tv.list` / `.listItem` ([lexicons §11](./lexicons.md#11-own-lists-december-2026)), recorded in `account_migrations`, then the account is re-read. Only for a token that may write the new collections; `TVLOG_LIST_COPY=off` holds it. (The 2026-12-01 lexicon-rename migration that used to sit here was retired.)

**Spaces accounts.** A diary space is not on any firehose, so for these accounts the index is refreshed by an authenticated re-read whenever the user is active (`resolveRouting`) and the last one is over 15 min old — the same cadence as the in-memory watch index. Between visits nothing refreshes it, and another member's shared-watchlist entries are not indexed (cross-member reads need the credential dance; a later slice).

**Privacy and trust.** The file holds record contents, including private diary notes from spaces — treat it like the session files: `0600` (its WAL/SHM too) inside the `0700` `TVLOG_DATA_DIR`, never logged (logs carry error names/codes and counts, never record bodies). No tokens or session material are stored. Anything an account ever published to its public repo was public on the firehose the moment it was written; moving the diary into a space later doesn't retract that from anyone who indexed it (this index included, until its next backfill of that account replaces the diary from the space). `/api/healthz` exposes only non-sensitive state (`appview: { enabled, driver, schemaVersion, accounts, jetstream: { state, connected, cursorAgeSeconds, lastMessageAgeSeconds, openForSeconds } }`: `cursorAgeSeconds` is the time since the last event from a tracked account in a tracked collection, and grows while those accounts are quiet; `lastMessageAgeSeconds` is the time since the last event this process handled, null if none since start; `openForSeconds` is how long the current socket has been open, null when it isn't — so a quiet period can be told from a stall; counts and durations only). `GET /api/appview/status` (signed in, caller only) shows the caller's backfill state, counts per collection, and agreement — counts plus a hash of sorted rkeys — with the in-memory watch index when warm, and with `?live=1` a fresh read-only PDS scan; `POST` re-runs the caller's backfill.

**Failure behaviour.** Everything is fail-soft and fire-and-forget: no `TVLOG_DATA_DIR` (dev, previews) or `TVLOG_APPVIEW=off` → disabled, app unchanged; a file that won't open or migrate → disabled for that process, logged; a lock or bad record → that operation is skipped and logged, the next reconcile repairs it (writes give up after 250 ms rather than block the event loop); stream down → backoff and resume from the cursor. None of it can fail a page or a write.

**Driver.** Node's built-in `node:sqlite` (`DatabaseSync`), loaded via `process.getBuiltinModule` so the bundler never sees it. Unflagged since Node 22.13; the image is `node:22-slim` (22.23 when checked) and `engines` requires ≥ 22.20 (22.19 and older bind numbered parameters like `?1` wrongly: "column index out of range"). Chosen over `better-sqlite3` because nothing native has to compile in the image or be traced into Next's standalone output, and the importer CLI can load the store under plain Node. Costs: Node prints one `ExperimentalWarning` at start, and the API is synchronous (fine for one process and short statements).

### Readers and readiness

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
| Home Watching (`watching`) | stored currently-watching items + each TV show's newest dated watch in the last 180 days (`lastDatedTvWatchesSince`, whole history) | `getWatching` (2 diary pages by rkey) | Only shows watched lately get a card, most recent first, at most 8; next episodes for at most 16 (`src/lib/watchingRank.ts`). The PDS path can miss a show whose latest watch was written before the newest 200 records, so the A/B grid may differ there.  Both paths also return `knownTmdbIds` for the Discover row: index `knownTvIds` (every logged or listed TV show); PDS every shelf in the same listItem scan plus those diary pages. |
| `/watchlist`, profile row (`watchlist`) | stored `tv_show_watchlist` items | `listWatchlist` | A **shared (space) watchlist always reads the PDS**: other members' entries aren't indexed. |
| Write lookups (`findWorkItem`, `ensureList`) | not used | one `getRecord` at the show's key (`<tmdbId>`); `ensureList` is just the shelf's fixed URI | Deterministic keys made the index lookup unnecessary: a write never scans and can't create a second shelf item. |

The Shows and Seasons views' pace and badges ("binged" levels, "as it aired") are computed by `showStats` (`src/lib/showStats.ts`); the rules and the reasoning behind them are in [badges.md](badges.md).

**Search and filters on `/history`** (`?q=&tag=&binge=` in the URL, `src/lib/historyFilter.ts`; matching in `src/lib/historySearch.ts`). The controls (`src/components/HistoryControls.tsx`): on phones a bottom bar (glass search field + round funnel Filters button; FloatingNav shows no Home there (page kind `history` keeps only its padding marker; the header wordmark goes home); lifted over the keyboard from `visualViewport`), at desktop widths a row under the title; both open the filter sheet (binge: Any = no filter, the stages, an info disclosure whose numbers come from `showStats`' `BINGE_LEVEL_MIN` and `BINGE_STANDARD_EPISODE_MINUTES`; tags: All + the account's tags). Every view takes them: `historyPage` / `historyShowsPage` / `historySeasonsPage` get the parsed filter, and with one set they match over **all** of the account's TV episode watches (`historyFilterWatches`: index `store.episodeWatchFacts`, ~5 ms for 5,000 rows, kept in memory until the account's next write; PDS fallback the in-memory watch index), never just the loaded page. Text: every word in the show title, the episode title (TMDB season listings), the note (the private note when the session can read one, else the public one) or a tag, case- and accent-blind. Tags: any of the chosen ones (`GET /api/history/tags`: the whole history's tags, most used first). Binge: the season's level (Episodes, Seasons) or the show's (Shows), by the same `enrichShowGroups` / `enrichSeasonGroups` → `showStats` the rows' badges come from. A Shows/Seasons row is in when any of its logs passes and keeps its whole stats; Episodes walk the matches in watched order with a `<ms>:<rkey>` cursor; Shows/Seasons reuse the watch-index pagers (`getHistoryShowsPage`, `getHistorySeasonsPage`) over the matching shows'/seasons' watches, so order and cursors are the unfiltered ones. **No stored binge index**: computing every show's and season's level for a 5,000-log account is ~7 ms with TMDB answered from memory (`scripts/history-filters-check.ts` measures it), so it is computed on demand and cached per account, keyed by the store's in-memory change generation (`store.changeGeneration`, bumped by every record write) and dropped after 10 minutes or when a TMDB lookup failed. The cost that matters is TMDB when cold: one show detail per show and one season listing per watched season (the test account: 156 + 443 = 599 requests, ~14 s once; then disk-cached for weeks) — the same requests paging through the whole Shows view makes. These whole-history lookups, and the Shows/Seasons pages' season listings, are fetched `shared` (`src/lib/historyLookups.ts`): they never spend or are refused by a guest's TMDB allowance, and at most 8 run at once across the process (queued, same cache entries and TTLs). They are only ever for shows and seasons the account has logged.

`src/lib/watchIndex.ts` and `src/lib/atproto/listItemCache.ts` remain as the fallback path; with the index ready they are never built or scanned.

**Next slices.** (a) Serve spaces accounts (enable and test the recency rule) and index other members' shared-watchlist entries. (b) Retire `watchIndex.ts` and `listItemCache.ts` once the index path has run in production for a while. (c) Social notes for followed accounts (the [network log index](#network-log-index-the-activity-row) holds no note text on purpose; notes would need their own, opt-in design). (d) `/api/diary` and `/api/tags` still read one `listRecords` page.

### Private notes

A public-repo account can keep its note text in its diary space (`at.stim.tv.note`, rkey = the log's; see [Lexicons §8](./lexicons.md#8-private-notes-and-the-settings-record-december-2026)). Pieces: `diaryMode.ts` (the account's public `at.stim.tv.settings/self`, cached 5 min, never downgraded by a failed read), `routing.notes` (`inline` / `private` / `unavailable`), `privateNotes.ts` (write ordering: space first, never the public record), `privateNotesSettings.ts` + `/api/settings/notes` + `/api/auth/upgrade` (Settings' Notes row; the re-authorization through the spaces client), `spaces-support.ts` (the unauthenticated "does this PDS have spaces" check: `getSpace?space=x` answers 400 "Invalid space-ref" on a spaces server).

**Per note.** The Settings choice is the default; each note can be moved. `routing.notes.choice` (`canChooseNoteVisibility`) is true when this session can write the space right now: the account's mode was read, `method` is OAuth, the token came from the spaces client (`oauthClient: "spaces"`, which only Settings' Private, or a sign-in while notes were private, hands out) and the authenticated probe said capable and authorized. `GET /api/log/note` answers `{ choice, default }` (choice is always false for a whole diary in a space), and only then do the log sheet, edit sheet and inline note editor show the two-word Public / Private selector, preselected to the note's own home or the default; no editor starts an OAuth upgrade. Writes take an optional `noteVisibility` (`POST /api/log`, `PUT /api/log/note`, `PUT /api/log/watch` with `note`); absent keeps the old behaviour. Moving to private writes the space note first and only then drops the public `note` (a failed space write leaves the log untouched; a failed public write deletes the new space note again); moving to public deletes the space note first, then writes the text into the log, and puts the space note back if that fails. Private never falls back to public: a private choice this session can't write is refused (409). An empty note clears both homes.

**In the index.** Private notes are stored apart from `watches.note`: table `private_notes` (+ `private_note_sync`), schema v4, read only by `src/lib/privateNotesIndex.ts` for the signed-in owner's own pages (`withPrivateNotes` in `readers.ts`, used by `showDiaryWatches` — Notes sections, episode note, the log sheet's edit list — and `/api/diary`). No backfill, derive or reader that could answer for another viewer touches them. They get there by a full `listRecords` of the space the first time a page needs them (awaited), again in the background when the copy is over 15 minutes old, and write-through from the app's own note writes; the space isn't on the firehose, so another client's note edits show after the next re-read. Without the appview (no `TVLOG_DATA_DIR`) the same copy lives in process memory. Only a session whose token reaches the space gets the overlay; without one (a default-client token, an app password) the notes are simply absent, never an error page. Checks: `node scripts/private-notes-check.ts` (mode matrix, write ordering and failures with a fake PDS, overlay, the table, the capability classifier, lexicons and scope).

**If the index fails mid-flight.** Readiness covers the index being absent, incomplete or stale. Separately, every reader wraps its index answer (`indexOrPds` in `src/lib/appview/readers.ts`, and the write lookups in `records.ts`): a query that throws — file locked past the busy timeout, I/O error, corruption — is logged by error code only, answered from the PDS path instead, and trips a 60-second cooldown (`noteIndexReadFailure`) during which all readers use the PDS. The store is in-process SQLite, so there is no network call that can hang; the worst case is a 250 ms busy timeout before the fallback.

### Friends-only notes

A note can also be kept for the author's tvlog friends (mutual follows): an `at.stim.tv.note` in the author's `at.stim.tv.friends` space, rkey = the log's ([Lexicons §13](./lexicons.md#13-friends-only-notes-december-2026)). Code: `src/lib/friendsNotes/` (`core.ts` decisions, `access.ts` "can this sign-in", `server.ts` wiring), the third home in `privateNotes.ts` (`editLog`, `newNoteSpace`, `routing.notes.friends`), and `FriendNotes` in `components/ShowNotes.tsx`.

```mermaid
flowchart LR
  A["Author's tvlog"] -->|"note (space first)"| FS["Author's friends space<br/>(their PDS, members = mutuals)"]
  IDX["tvlog index<br/>friend_notes: metadata only"] -->|"whose notes, which episode"| R["Viewer's show page"]
  R -->|"viewer's own credential"| FS
```

- **Writing.** Public / Friends / Private on each note (log sheet, inline editors; Friends offered to every OAuth session, Private as before), and Settings' default. A friends note is written to the friends space **before** anything public, under the log's rkey; moving between homes writes the target first, then deletes the other copy (undoing the target if that fails), then rewrites the public log; going public deletes space copies first. A choice the session can't write is refused, never sent to another home. The space is created on the first friends note (or Settings' Friends).
- **Who can read: the member list.** Desired members = the author's current tvlog mutuals (`tv_follows`, both sides indexed). `reconcileFriends` diffs that against `listMembers` and applies `removeMembers` then `putMembers` (≤ 100 DIDs a call, removals first, within 1000 points per author per hour of the PDS's 5000/hour space-write budget, 1 point per DID). It runs (a) when the space is created, (b) ~2 s after a follow or unfollow involving the author is seen (write-through from `/api/follow`, or the Jetstream socket for any indexed account), (c) at most every 15 minutes on the author's notes requests (`GET /api/log/note`, note writes, show pages). Outside a request it uses the **author's** stored sign-in (OAuth session store, else app-password tokens); when that can't be used the author is marked pending and retried on their next visit. Counts only in logs and metrics.
- **Reading friends' notes.** Show, season and episode pages render `FriendNotes` in its own `<Suspense fallback={null}>`. It asks the index for the newest metadata rows on that show/season/episode whose author is a **current mutual** of the viewer (the mutual check is in the SQL, and again per row after fetching), takes at most 10, and fetches text for at most 5 uncached authors per render (4 in flight server-wide; a guest spends one remote-read allowance per author). The fetch uses the **viewer's** session: `getDelegationToken` on the viewer's PDS, `authorizeSpaceSync` on the author's, then a signed `listRecords` of the author's friends space (`SpaceCredentialManager` with a `safeFetch` transport: the author's PDS comes from their DID document). Text is held in process memory per (viewer, author) for at most 9 minutes and never earlier than the credential stops; nothing is written to SQLite, logs or metrics. The whole read has a 1.5 s budget, then the page renders without (the fetch finishes in the background and fills the cache for the next visit). A viewer whose sign-in can't read friends spaces sees none, and once per device a quiet "Sign in again" line where friends left notes; tvlog never reads with the author's session on the viewer's behalf.
- **Unfollow.** Hides the author's notes from the next render on (index check), whatever is cached; the member list follows within seconds (b), and a credential already issued lives out its ≤ 10 minutes at the PDS (not used by tvlog after the index check fails).
- **The owner's own friends notes** come from their own space (self-read), held in memory ≤ 10 minutes, and show in their Notes with a dim "Friends" label.
- **Index.** `friend_notes` (did, rkey, tmdb_id, season, episode, updated_ms) and `friend_spaces` (created, member count, last sync, pending since, last re-list), schema v9. Filled by write-through from the app's own friends-note writes and a full re-list with the author's session during each reconcile. No text column (asserted by `scripts/friends-notes-check.ts`).
- **Failure modes** all end as "no friends' notes shown": no store, no grant, a PDS down or refusing, not (yet) a member, over budget, over time.
- **Follow-up (not built):** private notes' text is still kept in SQLite (`private_notes`, the owner's own copy). Friends notes deliberately don't copy that; the direction for private notes is the same as here: text in memory for minutes, metadata only on disk.

### Favorites

A heart on the show page (beside the watchlist control), the season page (under its title block) and the episode page (left of Share, beside the Log pill) toggles an `at.stim.tv.favorite` record ([Lexicons §9](./lexicons.md#9-favorites-december-2026)). The episode rows of a season show a small filled heart for a favorited episode; there is no toggle on every row (too noisy) and none in the log sheet (it is for logging). Both profiles (`/profile` and `/profile/<handle>`) show **Favorites directly under Recently watched** (`FavoritesSection` in `ProfileRows.tsx`, one component for both): the same 96px poster cards as Recently watched, newest favorite first, each with its title and, for a season or episode, a short caption (`S2` / `Specials` / `S2E5`), linking to the show, season or episode page; past 12, a "See all" opens a grid (`/profile/favorites`, `/profile/<handle>/favorites`). With none, nothing is drawn. Order on both: header → Recently watched → Favorites → Lists → the rest (Watchlist, on your own).

- **Writes**: `PUT /api/favorite` `{ tmdbId, season?, episode? }` and `DELETE /api/favorite?tmdbId=&season=&episode=`, signed in only (middleware 401 + `getAuthedAgent`). Validation in `src/lib/favorites.ts` (`parseSubject`): an episode needs a season, `mediaType` other than `tv` is refused. `src/lib/atproto/favorites.ts` writes through `write.ts` (`putRecord` / `deleteRecord`, public repo, write budget, metrics, appview write-through). The button is optimistic and rolls back with the app's toast on failure.
- **Reads**: `favorites()` in `appview/readers.ts`. Index: table `favorites` (schema v6), when the account is ready *and* a backfill that read the collection has completed for it (`accounts.favorites_indexed_at`; v6 clears `last_reconcile_at` so every account re-reads soon). PDS: one `listRecords` walk of the collection (≤10 pages). Spaces accounts read the PDS path (as all their readers do), which is cheap here. `getShowWatchState` reads it beside the listItem for the show/season/episode pages; a failure costs only the hearts.
- **Ingest**: backfill reads the collection from the public repo for both routings; Jetstream wants it (`PUBLIC_COLLECTIONS`) for tracked accounts; not part of the Friends network index.
- **Metrics**: `rows.favorites` (a count). Checks: `node scripts/favorites-check.ts`.

### Network log index (the Activity row)

Overview: the home has one social row under Discover, "Activity", from tvlog's own graph: small round "just joined" tiles first, then what the people you follow are watching.

```mermaid
flowchart LR
  TVF[("tv_follows<br/>at.stim.tv.follow")] --> SQ["round tiles: just joined / follows you<br/>(Bluesky only if you said yes)"]
  BS[("your Bluesky follows<br/>only if you said yes")] -.-> SQ
  TVF --> CARDS["cards: activity of<br/>whom you follow on tvlog"]
  NL[("network_logs<br/>public logs, 30 days")] --> CARDS
  SQ --> ROW["Activity row"]
  CARDS --> ROW
```

**Activity** (under Discover, above Next up; `src/components/FriendsRow.tsx`) shows, after any suggestion tiles (below), up to 10 recent episode logs by accounts the viewer **follows on tvlog** (`at.stim.tv.follow`, [Profiles and follows](#profiles-and-follows)), nothing else. It is not called "Friends": on tvlog that word means *mutual* follows (friends-only notes and lists, the FRIENDS chip), and this row is one-way. Bluesky follows never put anyone in it. It is decided in one place, `src/lib/friends/core.ts`: `syncTvlogFollows` mirrors the index's `tv_follows` for the viewer into the `follows` table (on every home render when the viewer's records changed, and at once after `/api/follow`); every row query just asks "is there a `follows` row". The heading is always "Activity" (it holds new people and the activity of people you follow); no row at all when there is neither activity nor a live tile. A tvlog-followed account is always **tracked**: it gets a `network_accounts` row and its catch-up even if relay discovery hasn't seen it. Each name links to that person's profile (`/profile/<handle>`). Being followed is visible to the person followed: "Follows you" in Find friends and people lists, and "Followers N" on every profile ([Profiles and follows](#profiles-and-follows)). An account's public `at.stim.tv.log` records are already public on the firehose; a diary kept in a space publishes nothing and never appears.

**`/activity`** (the row's "See all", shown when the row has activity; `src/components/ActivityFeed.tsx`): a feed of its own, not the row's cards stacked. Grouped by day ("Today", "Yesterday", then "Mon, Dec 7"; the viewer's timezone, drawn after mount) and, within a day, by person: the person leads (small avatar + name, to their profile), then one row per item in the History rows' shape: the still, the show, and "S1E4 · Episode title" (opens the episode) or, for a run, "S1 · 3 eps" (opens the season); today's rows say how long ago ("2h") on the right. Same items as the row (`activityPage` → `activityFor` → `GET /api/activity?cursor=`), all of them, newest first, 30 a page with "Load more". Bounded by what the index keeps, **the last 30 days and ≤ 30 logs per account** (≤ 4,800 logs read per page request), so the list ends with "That's the last 30 days."; retention is not extended for it. Every page collapses the whole window and then slices it (cursor = the previous page's last item), so a run is never split or repeated across pages. Names from cached profiles (missing ones waited for briefly, else the indexed handle); show names, episode titles and art from the TMDB cache, `shared`, bounded like the row; no per-person network call. Items render through a kind switch (only logs today) so other events can join later. The home's circles are not on it. Empty: "Nothing from people you follow in the last 30 days." + Find friends. Follow-up: keep the loaded pages and scroll position on back navigation (History's snapshot hook is History-specific today).

**Suggested people** (the row's first tiles; `suggestionsWithin`): up to 5 people on tvlog the viewer doesn't follow on tvlog, from two sources: people who **follow them on tvlog** (no Bluesky involved, always on), and, **only if the viewer said yes**, their **Bluesky follows who are on tvlog** (signed in here, or seen with tvlog records: the members-directory rule); newest-joined first. Each is an **announcement, not a call to action**: a small round avatar (68px, centred in the cards' image band; the tile 88px wide), the name, and a quiet line: **"Follows you"** (a tvlog follower), **"Just joined"** (joined within 14 days), else **"On tvlog"**. "Joined" (`store.joinedAt`) is the earliest the index knows of the account on tvlog: when it first signed in here (`accounts.added_at`) or was first seen with tvlog records (`network_accounts.first_seen_at`, `logs_seen`). The whole tile is one link to their profile, where the Follow control is, and a small **x** on the circle's top-right edge ("Hide <name>", a 32px target) hides it without opening; **never their activity** (that shows once you follow them). A tile is **one-shot**: opened or hidden, it is gone for good (`POST /api/suggestions/dismiss`, keepalive), and it expires **7 days** after it first rendered for that viewer (`suggest_dismissed`: viewer, person, first shown, pressed; ≤ 2,000 per viewer). A new person joining later gets a tile of their own. After that the person is only in Find friends, which lists everyone with Follow buttons.

**Bluesky is opt-in and one-way.** tvlog reads a viewer's Bluesky follow list only after they asked: on the home, an account that hasn't answered sees once, where the rows sit, **"See who you know on tvlog?"** / "Checks your public Bluesky follows. Nothing is followed for you." with **Check** / **Not now**; Find friends has the same as a button ("Find people I follow on Bluesky"). Check = `PUT /api/suggestions/bluesky` (`suggest_prefs.bluesky = 'on'`), one read right away (waited ≤ 4 s); Not now = `DELETE` (`'off'`, never asked again on the home; Find friends keeps the button). While on, the list is re-read with the cadence below only when the viewer loads the home or Find friends (no timers). **"Stop suggesting from Bluesky"** (Find friends) sets `'off'` and deletes the stored list at once (`bsky_follows`, `follow_lists`); a read in flight when they stop writes nothing. Nothing is ever followed automatically; "Follow all" in Find friends writes one tvlog follow per person, on a tap. The answer lives in the appview only (not in the public settings record).

**What is stored about Bluesky follows**: for a viewer with suggestions on, their follows' DIDs (`bsky_follows`, ≤ 5,000) and when they were read (`follow_lists`); nothing for anyone else. Dropped after 30 days without a visit (the yes stays; read again on the next visit), deleted on Stop. Nothing about them enters the network log index: a suggested person's logs are not stored. **Schema v11** (the deploy of this change): every stored Bluesky follow list was deleted (`follows` kept only tvlog follows, `follow_lists` emptied, network rows only those lists kept dropped), so the row was tvlog follows only from the first render after the deploy and every account, the owner included, is asked once. This is **not** the owner-tier list ([Friends and guests](#friends-and-guests): `friends-cache.json`, the owner's Bluesky follows, deciding who gets the unthrottled app), which v11 doesn't touch.

**Tracked accounts** (`store.ts` `TRACKED`; only their logs are stored): accounts some viewer here follows on tvlog (`follows`). Suggestions add nothing.

**Follows on the network feed.** Socket #2 also takes `at.stim.tv.follow` (any account, no DID filter), so follower counts include people who never signed in here: a follow by an account the index doesn't hold is stored in `tv_follows` only when the follower or the subject is a tvlog member, at most 1,000 per follower (`store.networkFollowApply`); validated like any follow (DIDs, the key IS the subject, self-follows dropped); a delete removes the edge; an indexed account's follows come from its own index, not from here. **What can be missing**: follows written by a never-seen account *before* this feed ran (no backfill of strangers' follows), and any follow or unfollow made while the socket was down past Jetstream's ~20 h replay window. When such an account signs in, its backfill replaces its rows.

```mermaid
flowchart LR
  JS2["Jetstream socket #2<br/>at.stim.tv.log + .follow,<br/>no DID filter"] -->|"logs: tracked accounts only"| NL[("network_logs<br/>30 days · ≤30/account")]
  JS2 -->|"follows touching a member"| TV
  PDS2[("a tracked account's PDS")] -->|"catch-up: 1 page of 20"| NL
  BSKY[("public.api.bsky.app")] -->|"getFollows (opted-in viewer only)<br/>getProfiles (row authors)"| FC[("bsky_follows · network_profiles")]
  NL --> Q["local queries<br/>per home render"]
  FC --> Q
  TV[("tv_follows → follows")] --> Q
  Q --> ROW["Activity row"]
```

**The feed.** A second Jetstream socket (`src/lib/friends/server.ts`, same client as the first, `dids: null`) subscribes to `collections=at.stim.tv.log&kinds=commit` with no DID filter: every create/update/delete of the collection on the network. Commits only, because `collections` constrains commit events and `#sync` would be every account on the network. The list collections stay on the DID-filtered socket; the tracked-account machinery (readiness, stale marks, gap repair, backfill) is untouched. Own cursor (`ingest_state` `network.cursor_us`, written at most every 5 s; a restart replays the difference), own backoff/idle reconnect (the same rules), own gap policy: a cursor older than the ~20 h replay window, or none, starts from now and re-queues the catch-up of every followed account. Measured 2026-12-07: the collection's whole network is 2 accounts (relay), and one Trakt-import day was ~5,400 commits (~4 MB) on this socket — all of them imports, so none stored.

**What is stored** (schema v5, `store.ts`): `network_logs` (did, rkey, tmdb_id, season, episode, watched_ms, watched_precision, created_ms, indexed_at; no note, no tags, no raw JSON) — and only rows the row can show: TV episodes, not an import or backfill (watched more than 7 days before `createdAt`, or month/year precision), `createdAt` within **30 days** (a future `createdAt` is clamped to when it was seen); and only for tracked accounts (above). **Retention**: at most the newest **30 rows per account** (trimmed on insert past 50, exactly by the hourly prune), nothing older than 30 days, and an account no longer tracked loses its rows. Validation (`src/lib/friends/feed.ts` `deriveNetworkLog`) treats every field as hostile: DIDs, rkeys, ids, numbers and ISO dates checked and length-capped; anything else is dropped. `network_accounts` records that an account has the collection (and its catch-up state), nothing more, for accounts nobody follows.

**Catch-up.** When an account becomes tracked and was never read (seen live, or found by discovery): ONE `listRecords` page of its newest 20 records from its PDS, keeping those inside the window; rows the page should have returned but didn't are deleted. One at a time, 2 s apart, from a queue in the store (failed: retried after 30 min, 5 times). The PDS comes from the DID document (did:plc: only the fixed `plc.directory` host; did:web: that host's `/.well-known/did.json`), so it is stranger-supplied. Every such fetch (the did:web document and the PDS; plc.directory too) goes through `src/lib/net/safeFetch.ts`: https on the default port only, no credentials, IP literals or local names (`.local`, `.home.arpa`, `.ts.net`, …); the name is resolved **once** and every returned address must be public — loopback, RFC 1918, CGNAT `100.64/10` (the tailnet), link-local, unique-local, multicast, `0/8`, documentation ranges and their v4-mapped / NAT64 / 6to4 forms are refused — then the connection goes to that exact address with the original name for SNI, certificate check and `Host`, so no second resolution (DNS rebinding) can happen; redirects are not followed, 8 s timeout, 1 MB body cap. **Discovery**: `com.atproto.sync.listReposByCollection` on `bsky.network` (works; `TVLOG_RELAY_URL` overrides) at most daily, only to learn which accounts exist; followed ones are queued.

**Bluesky follows and profiles.** An opted-in viewer's Bluesky follows come from the public `app.bsky.graph.getFollows` (their DID is the only thing sent), up to 50 pages = 5,000, stored as DIDs (`bsky_follows`, `follow_lists`), read when they say yes and then when they load the home or Find friends and the list is over 6 h old (a failure keeps the old list; retried after 15 min), one read at a time across the server; dropped after 30 days without a visit. `refreshFollows` / `followsState` fetch nothing for a viewer who hasn't said yes (`"off"`). The home never waits for it. Profiles (`network_profiles`: handle, display name, a `cdn.bsky.app` avatar, plus the tvlog name since v10) are fetched with `app.bsky.actor.getProfiles`, 25 per request, one request at a time, for people about to appear in a row **and, since the members directory ([Search scopes](#search-scopes)), for every known tvlog account**, kept 24 h (served stale while refreshing); an item whose author has no profile yet is left out of that render (a first visit waits for it within the same budget) rather than shown nameless.

**The query** (`friendsCandidates`): follows (primary key range on the viewer) → `network_logs (did, created_ms DESC)` per followed account, viewer excluded, newest `createdAt` first, 300 candidates; then `collapseFriendsItems`: a person's consecutive logs of one show (consecutive in *their* timeline) spanning ≤ 1 day are one item ("3 eps", newest episode's still), 10 items at most, so two friends still fill the row and one binge can't. When the candidates stop inside a run (within a day of the oldest item), more are read (×4, up to 4,800) so its episode count is whole. Measured: 5,000 follows × 100k rows 9.7 ms p50; 5,000 follows of which 20 have logs, 0.8 ms. Show names and art come from the TMDB cache, fetched `shared` (show detail + the season for the still; ≤ 10 each, never a guest's allowance), bounded by the same deadline; a still that isn't there in time falls back to the show's backdrop or poster. The row never makes a per-friend network call.

**Idle cost.** No timers: housekeeping (prune, the daily discovery check, catch-up retries, the members directory's refresh) runs at most hourly, piggybacked on stream messages and home renders. At idle the server holds one quiet WebSocket (reconnected after 30 min of silence) and does nothing else. `TVLOG_FRIENDS=off` (or the appview being off) means no socket, no fetches and no row. Health: `/api/healthz` → `friends: { enabled, network: { state, connected, cursorAgeSeconds, lastMessageAgeSeconds, openForSeconds }, knownAccounts, rows, profiles, followLists, catchupsPending, tvlogFollows, bskySuggestOn, dismissedSuggestions }`, counts only. Checks: `node scripts/friends-check.ts`.

## Profiles and follows

Other people's pages, following each other on tvlog ([lexicons §12](./lexicons.md#12-follows-december-2026)), and finding people. Signed-in viewers only (the middleware's gate).

```mermaid
flowchart LR
  P["/profile/&lt;handle&gt;"] -->|"indexed + ready"| DB[("appview.sqlite<br/>watches · lists · favorites · tv_follows")]
  P -->|"otherwise, through safeFetch"| PDS[("their PDS<br/>≤100 logs · 50 lists · 300 items · 100 favorites")]
  P -->|"Follow"| API["/api/follow"] -->|"putRecord at the subject's key"| OWN[("viewer's repo")]
```

**`/profile/<actor>`** (`src/app/profile/[actor]/page.tsx`). The actor is a handle or a DID (`src/lib/social/actor.ts`): the public Bluesky AppView's `getProfile` gives the DID, a verified handle, name and avatar; an account it doesn't know is resolved the atproto way (a handle with `resolveHandle`, a DID through its DID document via safeFetch, whose claimed handle is used only if it resolves back). Cached 10 minutes. A DID or an odd-cased handle redirects to `/profile/<handle>`; your own redirects to `/profile`; nothing resolvable is "Account not found." The header is `ProfileHeader` read-only (Share links to this page; no Settings), then the Follow button, then what the person has made public (`src/lib/social/person.ts`): **Recently watched** (one card per season, ≤12), **Lists** (their custom lists as tiles, not opened: `/lists` is yours) and **Favorites**; with none of the three, "Nothing logged yet." A diary kept in a private space shows no history, and the page says nothing about why. No note text is shown.

- **Where the data comes from.** The index when it holds the account (it has signed in here), its routing is public, it is ready (`indexReadiness`) and its lists and favorites have been read: the same transforms the owner's readers run (`recentSeasonKeysFromIndex`, `customListsFromIndex`, `store.favorites`); private notes live in a table nothing here reads, and a spaces-routed account is never served from the index. Otherwise their PDS (`src/lib/social/remote.ts`): the DID document (only `plc.directory` for did:plc; did:web's host) and every PDS request through `src/lib/net/safeFetch.ts`, exactly as the network index's catch-up (https, default port, one vetted public address pinned, no redirects, 5 s, 1 MB): their `at.stim.tv.settings/self` (a diary in a space, by the record or the host list, reads no logs), ONE page of the newest 100 logs, 50 list records, ≤3 pages of list items, 1 page of favorites. A view is cached per person for a minute (bounded), and a guest pays one profile read for a view that needs the PDS ([Friends and guests](#friends-and-guests)).
- **Follow state.** "Do I follow them" is the index's `tv_follows` when it has read the viewer's follows (`follows_indexed_at`), else the viewer's own PDS (bounded walk, cached a minute, dropped on the viewer's follow writes). "Do they follow me" is the index when it holds them; otherwise **one bounded `listRecords` of their follows** (≤200, through safeFetch, cached a minute), never a `getRecord` at the viewer's key, which would tell their PDS who is looking at their profile. The button reads Follow, Following, or **Friends** when both follow; a quiet "Follows you" beside Follow when only they do.
- **Writes.** `PUT /api/follow { did }` / `DELETE /api/follow?did=` (`src/app/api/follow/route.ts`, `src/lib/atproto/follows.ts`): the write seam (budget, metrics, write-through), the public repo, idempotent by key; following yourself or a non-DID is 400. Without the grant: 403 `{ reauth: true }` without `X-Tvlog-Reauth` (`src/lib/followApi.ts`), and the button offers the sign-in in place ([lexicons §12](./lexicons.md#12-follows-december-2026)). After a write the Activity row's follow set is re-synced at once (`syncFollowsFor`), so a newly followed account is caught up.
- **Index** (schema v8, `store.ts`): `tv_follows (did, rkey, subject, created_ms)`, keyed like the record, indexed by subject, derived by `deriveFollow` (key must be the subject's; self-follows dropped); `accounts.follows_indexed_at` (when a backfill that read the collection completed; v8 clears `last_reconcile_at` so every account re-reads soon); `follows.via` (1 Bluesky, 2 tvlog; every older row is 1). The collection is in `PUBLIC_COLLECTIONS` (the DID-filtered Jetstream socket) and in every account's backfill plan (public repo). Queries: `tvFollowing`, `tvFollowers` (among indexed accounts), `tvFollows`, `tvMutuals`, `tvFollowCounts`. Healthz and metrics carry the row count only (`friends.tvlogFollows`, `rows.follows`).
- **Find friends** (`/settings/friends`, a row in Settings; lists everyone, including people whose home tile was opened or expired): **Follows you** (people who follow you on tvlog that you don't follow back), then **From Bluesky**: before you opt in, only a button "Find people I follow on Bluesky" and "tvlog reads your public Bluesky follows to suggest people who are here. Nothing is followed for you."; once in, your Bluesky follows **who are on tvlog** (`store.blueskyFollowsOnTvlog`: `bsky_follows` joined with `accounts` (signed in here) and `network_accounts` (public tvlog logs seen); no new crawl; a stale list is re-read in the background through the bounded `refreshFollows`, a missing one waited for up to 2.5 s), at most 100, each with avatar, name, handle, "Follows you" and a small Follow button, **Follow all** (2+ not followed; one follow record each, in turn) and **Stop suggesting from Bluesky** ([Network log index](#network-log-index-the-activity-row)); then an **"Open a profile by handle"** field (`HandleTypeahead` in search mode: Bluesky's public typeahead from the browser, no sign-in prewarm) that opens `/profile/<handle>` for any account, on tvlog or not; relabelled from "Search by handle" so it doesn't read like the search's Members scope, which lists members only. Opted in with nobody: "None of the people you follow on Bluesky are on tvlog yet."
- **Counts on every profile**: "Following N · Followers N" right under the @handle (quiet text; each part only when above zero, the line absent when both are zero), on your own profile and anyone's. Yours link to **`/profile/following`** (`#followers`); someone else's to **`/profile/<handle>/following`** (read-only; their Following, from the index or one bounded read of their repo, and their Followers, from the index incl. the network follow feed; each row shows how *you* stand with that person). On someone else's profile, the **Follow chip** sits on Share's line, right of it (`FollowButton`: tiny, uppercase, letter-spaced, outlined): **FOLLOW** (neutral, with a quiet "Follows you" under it when they follow you), **FOLLOWING** (green, `following` = `#4ade80`, 11.3:1 on the background), **FRIENDS** (green: you follow each other, the same word friends-only notes and lists use; titled "You follow each other"). The same chip is the Follow control in Find friends and the list pages. The reauth "Sign in again to follow." line appears under the header. Both list pages have two sections, Following and Followers, titled with the person's name.
- **Names and avatars** in people lists are the Activity row's cached public profiles (`profilesFor`: fetched for exactly these accounts, 25 per request, one request at a time, kept 24 h; a profile of someone in `tv_follows` is kept like one with logs, a member's always). The name is the person's **tvlog display name** ([lexicons §14](./lexicons.md#14-tvlog-display-name-december-2026)), else their Bluesky one, else the handle the index has, else the DID; the same order in profile headers, the Activity row, friends' notes and Members search (`friendName` / `personName`).
- **Privacy.** Outbound: the subject's handle/DID to the public Bluesky AppView (their profile), and their DID + collection to their own PDS. Never the viewer, and never who views whom. Logs carry error names and counts only.
- Checks: `node scripts/follow-check.ts` (key encoding, record validation, the API's subject rule and reauth answer, relations and mutuals, index wiring and queries, the v7 → v8 migration, no foreign collection, safeFetch only); `node scripts/friends-check.ts` (the union and its sync); `node scripts/oauth-scope-check.ts` (the grant, the permission set, who must sign in again to follow).

### Search scopes

The search overlay (`src/components/SearchView.tsx`) searches in one of three scopes (`src/lib/searchScope.ts`), picked from a round glass button (three shortening lines; a dot when not Shows) between the field and Close, which opens a small menu above the bar; picking keeps the field focused and the text and re-runs the query. `?scope=cast|members` rides in the URL beside `?q=` (Shows is never written, so every fresh open is Shows). **Shows**: as before. **Cast & crew**: `GET /api/tmdb/search?type=person` → `searchPeople` (TMDB `/search/person`, uncached like show search, guest allowance as for any lookup; rows derived in `src/lib/personSearch.ts`) → `/person/<id>`. **Members**: tvlog's own users only, searched on the server (below); each row: avatar, name (tvlog name → Bluesky name → handle), `@handle`, and a quiet "Friends" / "Following" / "Follows you" when it applies; it opens `/profile/<handle>`. With nothing typed, the scope lists the viewer's tvlog friends, then people they follow, then followers (members only); with none, the plain empty state. No match: "No members match “q”." and the quiet line offering the other scopes with the same text.

**Who is a member.** An account that signed in here (`accounts`; a private-space diary with no public records still counts), or one seen **with tvlog records**: the network feed, relay discovery (`listReposByCollection`), a catch-up that found records (`network_accounts.logs_seen = 1`). An account only known because someone here follows it on tvlog (it gets a `network_accounts` row to be caught up) is **not** a member until it is seen with records (`logs_seen = 0`; v10 set existing rows that only a tvlog follow explains to 0). The viewer is never listed. Find friends' "Bluesky follows on tvlog" uses the same rule.

**The directory** (schema v10, `network_profiles`, public profile fields only): handle, Bluesky display name, avatar, **tvlog display name** (`tv_display_name`, when it was read: `tv_checked_at`), and lower-cased copies of both names (`name_lc`, `tv_name_lc`; folded in JS with NFKC + `toLowerCase`, so non-ASCII names match case-insensitively). Members keep their row through the prune (only non-members' stale or unreferenced rows go). Kept fresh **without new timers**, by the Friends machinery's hourly housekeeping (`refreshDirectory` in `friends/core.ts`): members whose Bluesky profile is missing or over 24 h old go through the existing `getProfiles` queue (25 a request, one at a time); members whose tvlog name the index doesn't hold have their `at.stim.tv.settings/self` read through safeFetch (`getPublicRecord`), one at a time, 1 s apart, ≤100 a round, re-read after 24 h (a failure is retried after 24 h, the old name kept). The tvlog name of a **signed-in** account comes from the index instead: `at.stim.tv.settings` is now an indexed collection (backfill plan, the DID-filtered Jetstream socket's `PUBLIC_COLLECTIONS`, write-through), derived into its directory row (`deriveSettingsName`; `accounts.settings_indexed_at` says the index is the authority, after which fetched names are ignored), so the owner's own save shows at once. A Members search starts the refresh too (at most every 5 min, `membersDirectoryWithin`) and waits up to 1.2 s only while some member has no profile row at all (a fresh server). Viewing someone's profile through their PDS records their tvlog name from the settings record that path already reads.

**The query** (`store.memberSearch`, one SQL statement): members ⋈ `network_profiles` ⋈ `accounts` (the handle falls back to the one the index has; members with no handle yet can't be listed), matching the folded, LIKE-escaped query (`\`, `%`, `_` literal; `src/lib/members.ts` `parseMemberQuery`) anywhere in the handle, Bluesky name or tvlog name; ranked: people the viewer follows on tvlog or who follow them (`tv_follows`), then prefix matches (of the handle, a name, or a word in a name), then substring matches; then by name; at most 20. It scans the member set (substring search can't use an index): measured 2.1 ms per search over 5,000 members (`scripts/search-scopes-check.ts`). `store.memberSuggestions` answers the empty query from `tv_follows` the same way.

**`GET /api/members/search?q=`** (`src/app/api/members/search/route.ts`): signed in only; `q` absent = suggestions, else 1–64 characters after trimming and a leading `@` (400 otherwise); 60 a minute per session (token bucket, 429 with `Retry-After`); counts-only metrics (`members.searches`, `.suggestions`, `.refused`, `.results`, `.nameReads`, `.nameReadFailures`); the query is never logged. Replaced `POST /api/members/known` (Bluesky's typeahead from the browser, ranked by who was on tvlog), which is gone with its client code: the Members scope no longer calls Bluesky at all.

**Privacy.** The directory holds only public profile fields; nothing new leaves the server beyond what the Activity row already sent — `getProfiles` with DIDs of known tvlog accounts (now all of them, not just row authors) to Bluesky's public AppView, and a member's DID to their own PDS for their settings record (as the profile page's PDS path already did).

## PDS rate limits

Bluesky's PDS limits record writes per account: **5,000 points an hour and 35,000 a day**; a create costs 3, an update 2, a delete 1, and an `applyWrites` batch costs the sum of its writes (batching saves requests, not points) ([Bluesky docs](https://docs.bsky.app/docs/advanced-guides/rate-limits)). Past a limit every write is refused with 429 `RateLimitExceeded` until the window resets. Responses carry `ratelimit-limit` / `-remaining` / `-reset` (epoch seconds) / `-policy` (`5000;w=3600`) for whichever of the route's limits has the fewest points left. Other PDS software may limit differently, or not at all.

What tvlog writes, in points: a log is a diary create plus a shelf update (5; 6 for a show's first log; +2 for a private note); a catch-up of N episodes 3N + 2; a Trakt import 3 per play plus one shelf create (3) or update (2) per show, whatever its number of plays, plus 3 per watchlist item, plus, once per account, the one-time copy of its lists from Popfeed (3 per record copied) instead of creating shelf lists (only lists something actually goes in: a TV-only import never creates the movie lists), plus 3 per custom list it makes and 3 per show it adds to one. So an import is about 4,000 plays an hour at most (1,000 plays: minutes; 5,000: about 3 hours; 20,000: about 30 hours, because the daily limit stops it after 8 hours on the first day). The one-time list copy costs 3 per record copied (the reference account: 200 records, 600 points), written in budget-sized batches like an import.

**The budget** (`src/lib/atproto/writeBudget.ts`). Every record write goes through `src/lib/atproto/write.ts`, which hands its cost and the response headers to the budget, per account, in memory. Bulk jobs (the importer, the migration) ask before each write or batch and never take the account below a **reserve: 1,000 points of the hour (about 200 logs) and 3,000 of the day** (`BULK_HOURLY_RESERVE`, `BULK_DAILY_RESERVE`); they wait for the window's reset instead. Interactive writes are never held back; they spend the reserve. A Bluesky host (`*.host.bsky.network`, `bsky.social`) that sends no limit headers gets a self-imposed bulk pace of 3,500 points an hour and 30,000 a day counted by tvlog; another host without headers runs at the importer's normal pace. Before anything is known about a Bluesky-hosted account (just after a restart), a bulk job's first write is a 30-point probe.

**What the user sees.**

- A refused interactive write (log, edit, delete, note, catch-up, watchlist) answers **429** with "Your account's server is limiting writes right now. Try again in about 12 minutes." (minutes from the reset; "in a little while" when unknown) and a `Retry-After` header; the log sheet, edit sheet, note editor and catch-up toast show it as their usual error. When tvlog already knows the account is refused, a log or catch-up says so before writing anything, so it never fails halfway.
- Every other upstream failure answers **503** with its message. No route answers 502 or 504: Cloudflare replaces those bodies with its own error page (`src/lib/apiErrors.ts`, `upstreamError`).
- Settings, once an upload is planned: the counts ("6,800 plays · 412 shows · 30 watchlist"; "titles" when the server sends no `shows`) and "About 5 hours. Your server limits writes." While waiting: "Paused at 1,240 of 6,800. Resumes in about 40 minutes." (or "Paused for today at …"); the page then polls every 15 seconds instead of every second.
- A private note whose public log is refused is taken back out of the space (an edit's note is put back as it was); if that undo is refused too, the note index is cleared anyway and the undo retried after the reset.

**Restarts.** Imports run in memory and a multi-day one can't survive a restart: resuming would mean storing the user's export, which tvlog keeps in memory only. So only a marker is stored (`import-jobs.json` in the data dir: that an import was running, plays written of total). After a restart Settings says "Stopped at 1,240 of 6,800 when tvlog restarted. Upload the same file again to continue; nothing is duplicated." An open Settings page shows that line as soon as a poll (every 15 s at most while paused, and at once when a phone brings the page back to the foreground) answers `interrupted`; a poll answering `idle` for an import the page was showing (no marker) gives the same line from the last progress it saw, rather than leaving a stale "Paused … Resumes in …". The migration needs no marker: it is idempotent and runs again on the account's next request after the reset it paused for (`S.migrationNotBefore` in `src/lib/appview/service.ts`); it is detached from sign-in and never sleeps, so it can't hold a request. Checks: `node scripts/rate-limit-check.ts` (a fake PDS that enforces the points budget and sends the headers, fake clock).

## Trakt import: TV only

The importer (`src/lib/import/`, shared by Settings > Import from Trakt and the CLI `scripts/import-trakt.ts`) reads a Trakt export and writes, per play, an `at.stim.tv.log` in the diary, per title a shelf `at.stim.tv.listItem` (key `<tmdbId>`), per watchlist entry a watchlist `listItem`, and per custom Trakt list that holds a show a [custom list](#custom-lists) with its shows, creating each list the first time something goes in it. It re-reads the account every run, so re-uploading the same file skips what is already written.

**What it reads from the export.** `watched-history-*.json` (the plays), `lists-watchlist.json` (the watchlist), `lists-lists.json` (each custom list's name, privacy and Trakt id) and `lists-list-<traktId>-<slug>.json` (each custom list's entries). Everything else in the export (ratings, `lists-favorites.json`, collection, comments, notes, hidden, network, user files, `watched-shows`/`watched-movies` aggregates) is not imported; the CLI counts ratings and favorites and cross-checks `watched-shows`. A custom list's entries are mixed: a show goes on the list, a season or an episode goes on as its show (counted), a movie or a person is left out (counted), and a list with no show at all is not made (counted). An existing custom list of the same name (ignoring case) is reused and only its missing shows are added, so a re-upload creates no second list and no second item.

**Preview, then confirm.** `POST /api/import` parses and plans (reads only, nothing written) and parks the plan in the job registry in phase `ready` for 30 minutes, in memory like a queued job. Settings shows the preview before anything is written: the plays and shows, "Lists: 3 lists · 39 shows", and everything that isn't TV ("Not TV, left out: 520 movie plays, 180 watchlist movies, 91 movies on lists. 7 lists have no show and won't be made."), plus lists that were private on Trakt (lists here are public). `POST /api/import/start { scope }` runs it: `"all"`, or `"lists"`, which writes only the custom lists (no plays, shelf items or watchlist; no TMDB lookups for the history's shows) for an account that already imported its history. `DELETE /api/import/start` drops the preview. The CLI has `--lists-only`.

**TV only, always.** tvlog is a TV diary: movies can be browsed (search is TV only, but a person page's Movies row opens the read-only `/movie/<id>` page) and never logged. A Trakt export mixes movies in, and importing them filled an account's public repo with hundreds of records (a "Watched Movies" list and its items, movie logs) that it never shows and the owner didn't want. So `parseExport` drops movie plays and movie watchlist entries before anything looks them up or writes them: no movie log, no movie shelf item, no TMDB lookup, and no "Watched Movies" / "Movie Watchlist" list (lists are created lazily, only for an item that goes in). There is no option to import movies (the old `movies=1` field and CLI `--movies` are gone). The plan says what it left out: the summary (`POST /api/import` and `/api/import/status`) carries `shows` and `moviesSkipped: { plays, titles, watchlist }`, and Settings says "520 movie plays skipped." Dropping movies changes no TV play's idempotency key (keys are per show and episode), and the idempotency read counts TV logs only, so a re-upload after an earlier mixed import skips exactly the TV plays that exist.

**A show on the watchlist stays there.** When the export has plays of a show the account already has on its TV watchlist, the import adds their episodes to that item's `watchedEpisodes` and keeps its list (and `addedAt`); before, it rewrote the item into Currently Watching, and a caught-up show then appeared nowhere. Every other show goes where its episodes say, as before. See [records](./records.md) for how readers treat a watchlisted show with watched episodes, and for the way back (the plus-sign "Watchlist" button moves a Currently Watching show onto the watchlist with its episodes). Checks: `node scripts/import-check.ts`, `node scripts/watchlist-check.ts`.

**TV only everywhere else, too** (`src/lib/mediaType.ts`, the one rule: a diary record is the app's only if its `mediaType` is `"tv"`; a listItem only if its `creativeWorkType` is `"tv_show"`). Nothing writes a movie record: `POST /api/log` answers 400 for any `mediaType` but `"tv"`, catch-up and the watchlist write TV only, and the shelf code knows only the three TV list types. Readers skip movie records an account still holds (from an earlier import, or another client), silently: History (both paths; the index's history pages filter `media_type = 'tv'`, and the PDS path reads on past pages that hold only skipped records), the profile, diary, show stats and notes, the home's ranking, Currently Watching, the watchlist and the show page's listItem pick (a movie item can share a show's TMDB id). Deleting a log (`DELETE /api/log/watch`) refuses a non-TV record with 404. The records themselves are left alone (the appview index still holds them raw). Check: `node scripts/tv-only-check.ts`.

## Custom lists

Named lists of shows besides the three built-in shelves ([lexicons §10](./lexicons.md#10-custom-lists-december-2026) has the record shapes and the shelf/custom rule), each Public, Friends or Private ([below](#who-can-see-a-list)). The model and every pure transform are `src/lib/lists.ts`; the PDS reads and the writes are `src/lib/atproto/lists.ts`; the routes are `/api/lists` (GET the lists, or with `?tmdbId=` each list and whether that show is on it; POST `{ name, tmdbId? }` creates, optionally with the show on it), `/api/lists/<rkey>` (PATCH `{ name }`, DELETE: the items first, then the list) and `/api/lists/<rkey>/items` (POST `{ tmdbId, title }`, idempotent; DELETE `?tmdbId=`).

- **Writes** go through the write seam like every other, so the account's write budget applies (a guest's too) and the appview index is written through at once. They read the PDS for what they check (the list exists and is custom, name clashes, the count), except "is this show already on the list", which uses the index when it is ready (a miss would cost at most a duplicate item, which readers collapse and a remove deletes too).
- **Reads** (`customLists`, `customList`, `listMemberships` in `src/lib/appview/readers.ts`) answer the public home from the index when it is ready for the account (`store.listRecordsRaw` + `store.customListItemRecords`, the non-shelf listItems) and from a `listRecords` walk of both collections otherwise (before the account's copy from Popfeed has run: the copy plan over the Popfeed records), through the same transform. Custom items are rows of `list_items` with `list_type` `''`.
- **UI.** `/profile` has a **Lists** row under Watchlist (each list a small stack of its newest posters with name and count, "See all" to `/lists`). `/lists` shows every list and "New list"; `/lists/<rkey>` shows one list's shows as a poster grid, with rename, remove and delete behind a quiet "Edit". On a show page, a list icon beside the heart opens a bottom sheet of the lists with a tick on each the show is on (a tap toggles it) and "New list". The lists are read when the sheet opens, so the show page pays nothing.
- Check: `node scripts/lists-check.ts` (naming, shapes and keys, the shelf/custom split, the writes, the import's mapping and re-import idempotency, index = PDS); `node scripts/list-copy-check.ts` (the copy rule, idempotent and resumable copy, never a Popfeed write, the fallback, the scope gate); `node scripts/list-visibility-check.ts` (below).

### Who can see a list

Each custom list is Public, Friends or Private, which is **where its records live**: the public repo, the friends space (members = the owner's tvlog mutuals, as for friends-only notes) or the diary space (the owner only). Record rules, moves, permissions and deploy order: [Lexicons §15](./lexicons.md#15-per-list-visibility-december-2026). Code: `src/lib/listHomes.ts` (pure: which home, who sees what, merging homes), `src/lib/atproto/listMove.ts` (the move and the repair, over a small I/O interface), `src/lib/ownLists.ts` (the owner's space homes in memory, and what this sign-in may do), `src/lib/friendsLists.ts` (a mutual reading someone's Friends lists), the writes in `src/lib/atproto/lists.ts`.

```mermaid
flowchart LR
  O["Owner's tvlog"] -->|"writes per list"| H{"home"}
  H --> PUB[("public repo")]
  H --> FS[("friends space<br/>members = mutuals")]
  H --> DS[("diary space<br/>owner only")]
  PUB -->|"backfill, Jetstream, write-through"| IDX[("appview index:<br/>public lists only")]
  FS -->|"viewer's own credential"| V["Mutual's view"]
```

- **Where it is indexed: nowhere on disk.** The appview's list tables (`records`, `lists`, `list_items`) are what other viewers' queries read, so a Friends or Private list must never land there: the write-through ignores list records written to a space (`service.ts` `onWrite`, which also keeps a space delete at a public list's key from removing the public row), the backfill reads lists from the public repo only, and Jetstream only carries public repos. The owner's space lists are read with the owner's own session (self-reads, `listRecords` of both collections in each space) and kept **in process memory only**, per owner and home (`ownLists.ts`): read the first time a page needs them, again in the background after 10 minutes, and written through by the app's own list writes; a home this sign-in can't read is simply absent. A list's name and shows are as private as a note's text; the friends-notes precedent keeps only metadata on disk, and lists need none (an owner has at most 50, so a re-read after a restart is a few pages).
- **Owner's reads.** `/profile`'s Lists row, `/lists`, `/lists/<rkey>`, and the add-to-list sheet read the public home from the index (or the PDS) and both space homes from memory, merged by `resolveHomes`: one list per key; a list a cut-short move left in two homes shows once, in the narrower home, with every show, and is repaired in the background. A Friends or Private list carries a quiet "Friends" / "Private" after its count (as notes do).
- **A mutual's reads.** `/profile/<actor>` adds the author's Friends lists after their public ones, in their own `<Suspense fallback={null}>`: only when the follow index says the viewer and author are mutuals (checked again after the fetch) and the viewer's sign-in can read friends spaces (`friendsRouteFor`). The read is a credentialed `listRecords` of the author's friends space with the **viewer's** credential, through the friends-notes transport (safeFetch, the server-wide fetch gate, the shared credential cache), within the 1.5 s render budget (a slower read renders nothing and fills the cache). The result is held in memory per (viewer, author) for a minute (never past the credential), and a list asked for by key that the copy lacks is read again. Every failure is "no Friends lists shown".
- **Other people's lists open read-only** at `/profile/<actor>/lists/<rkey>` (public ones from the index or their PDS through safeFetch, `person.ts` `personList`; Friends ones as above). Anything else, a Private list included, is the not-found page.
- **Moves** run in the background in this process (one per list; `GET /api/lists/<rkey>/visibility` reports progress, the list page shows "Moving N of M"); the route waits up to 6 s, which covers a few hundred shows on a self-hosted PDS (130 took ~5 s against pds.sims.computer).

## TMDB cache

TMDB responses survive restarts and deploys, so most page loads make no TMDB call and known shows keep rendering while TMDB is slow or down.

```mermaid
flowchart LR
  CALL["getShowDetail, getSeasonEpisodes, …<br/>(src/lib/tmdb.ts)"] --> MEM["hot tier:<br/>per-call Maps"]
  MEM -->|"miss / expired"| DISK[("tmdb-cache.sqlite")]
  DISK -->|"miss / expired"| TMDB[("TMDB API")]
```

**One choke point.** Every cached call goes through `cached()` → `memo` in `src/lib/tmdbCache/cache.ts`: the call's in-memory `Map` (derived objects, synchronous-fast), then the disk tier (raw TMDB JSON, gzipped, keyed by path + sorted query with no credentials — `/tv/1396/season/2`), then one TMDB request shared by concurrent identical callers. Through it: title, work detail, show detail, season episodes, episode detail + credits, episode id, show and season `aggregate_credits`, movie + credits, person + `combined_credits`, `/credit/<id>`, the week's trending TV. **Not** through it: `search()` (uncached, as before) and poster downloads (`fetchPosterJpeg`). All SQL is in `src/lib/tmdbCache/store.ts` (same conventions as the appview store: `node:sqlite`, 0600, WAL, 250 ms busy timeout, `user_version` ladder); the file is separate from `appview.sqlite` because it holds no user data and can be deleted at any time.

**Freshness.** Per request shape; a response is served as-is while fresh, then — within an equal grace window — served at once and refreshed in the background (de-duplicated per key, run in the server's root async context like the appview's re-reads); past that the request waits for TMDB.

| Request | Fresh | Then served while refreshing, up to |
|---|---|---|
| `/tv/<id>` (show detail: seasons, last aired) | 12 h | 24 h |
| `/tv/<id>/season/<n>` | 12 h | 24 h |
| `/tv/<id>/season/<n>/episode/<e>` (± credits) | 24 h | 48 h |
| `/tv/<id>/aggregate_credits`, `/tv/<id>/season/<n>/aggregate_credits`, `/movie/<id>`, `/person/<id>`, `/credit/<id>` | 3 days | 6 days |
| `/trending/tv/week` (the home's Discover row; one list for all viewers, fetched `shared`: never counts against a guest's allowance) | 6 h | 24 h |
| `/search/*` | never stored | — |

Before this, every one of these was kept in memory with no expiry until the process restarted; that is still exactly the behaviour when the disk tier is off. `getEpisodeTmdbId` keeps its own never-expiring map (ids don't change) and reads through the disk tier.

**When TMDB fails.** Requests now time out (10 s; 4 s when a cached copy could stand in). On a timeout, network error, 429 or 5xx, an expired copy up to **30 days** old (TMDB's terms cap caching at 6 months) is served instead and the path shape is logged (`/tv/:id/season/:id`); after a failure a 30 s circuit serves copies without trying TMDB, so an outage costs one timeout, not one per page. A 404 is never papered over, errors are never stored, and with no copy the call fails as before (e.g. an unknown show's page 404s, after the timeout).

**Bounds.** ≤ 20,000 rows and ≤ 50 MB of gzipped bodies; a sweep at server start and every 6 h deletes rows older than 30 days, then least-recently-used rows over either limit. Measured: 70 responses (a full tour of the test account) = 483 KB, ~7 KB each; the largest were a prolific actor's person + credits (62 KB) and a long season (34 KB).

**Failure behaviour.** No `TVLOG_DATA_DIR` (dev, previews) or `TVLOG_TMDB_CACHE=off` → memory only, as before. A file that won't open (corrupted, or from a newer build) is deleted and recreated — it is only a cache; if that fails too, memory only. A read or write error at runtime is logged by error code and treated as a miss. `/api/healthz` → `tmdbCache: { enabled, rows, approxBytes, hits: { memory, disk }, misses, fetches, fetchErrors, staleServed: { revalidating, onError }, backgroundRefreshes, storeErrors, notAdmitted }` (counters since start; no ids; `notAdmitted` counts guest lookups refused by the limit in [Friends and guests](#friends-and-guests)). `TMDB_LOG_REQUESTS=1` still logs actual outbound TMDB requests only; `TMDB_API_BASE_URL` overrides the API origin (e.g. `http://127.0.0.1:9/3` to rehearse an outage). Checks: `node scripts/tmdb-cache-check.ts`.

**Images.** The `/_next/image` optimizer's disk cache lives on the data volume too: in the container `.next/cache/images` is a symlink to `/data/image-cache`, created at start (`infra/Dockerfile`; if `/data` isn't writable it falls back to a directory in the container). Bounded by `images.maximumDiskCacheSize` (512 MB, Next's LRU). A redeploy no longer re-downloads and re-encodes every poster and still.

## Friends and guests

Anyone with an atproto account can sign in. **Friends** get everything; **guests** (everyone else) get the same app with the expensive parts throttled, so a link going around can't swamp the NAS or the shared TMDB key.

```mermaid
flowchart LR
  DID["signed-in DID"] --> T{"tier<br/>(src/lib/tiers)"}
  F[("friends-cache.json<br/>owner's Bluesky follows")] --> T
  O[("friends.json<br/>allow / deny")] --> T
  T -->|friend| FULL["as before"]
  T -->|guest| G["TMDB lookups 30/min · imports queued + slow<br/>· new guests capped at 25"]
```

Not to be confused with the home's Activity row or "Friends" (mutual follows) on tvlog: this **friend tier** is only about load, and is the one place tvlog still uses a Bluesky follow list without asking, the **owner's** (never a viewer's).

**Who is a friend.** The owner (`TVLOG_OWNER_DID`, default `did:plc:gqorgf2irpe5vy6osekgc3be`) always; then `friends.json` (`deny` beats `allow`); then the accounts the owner follows on Bluesky. The follow list is read from the public, unauthenticated `app.bsky.graph.getFollows` (paginated) and cached as DIDs only in `friends-cache.json`; it is refreshed hourly in the background, and early when an account that isn't a friend signs in (at most once per 5 minutes, waiting at most 4 s). It is used for nothing but the tier: never shown, never stored beyond the DIDs. It fails safe: a failed refresh keeps the cached list, a half-read list is discarded, and with no list at all everyone but the owner and `allow` is a guest. The tier is computed from the DID on each check (a Set lookup), never stored in the session, so someone the owner follows gets friend treatment on the next request after the refresh, without signing in again.

**What guests get, and where it is enforced.** All numbers are in `src/lib/tiers/limits.ts`.

| Limit | Default | Where |
|---|---|---|
| New guests | 25 guests that have signed in (`accounts-seen.json`, DIDs + first-seen time; seeded from the appview's accounts on first run); past it a new guest sees "tvlog isn't open to new accounts yet". Friends and returning guests are never refused. The test accounts (`TEST_GUEST_DIDS` in `src/lib/tiers/limits.ts`: simtest and the two probe accounts) are guests in every other way, so guest behaviour can be tested with them, but hold no place and are let in when the places are full. | Early in `/api/auth/login` (when the identifier resolves to a DID, before the consent screen); authoritatively in `/api/auth/callback` (the fresh grant is revoked) and in app-password sign-in |
| TMDB lookups | 30 per minute per guest (token bucket, in memory, refilled on restart). Only requests that would reach TMDB count: cache hits, joining a fetch already in flight and background refreshes are free. The home's Discover list (`getTrendingTv`, one list for every viewer) is fetched with `shared: true` and never asks the bucket. Every surface counts (search, show/season/episode/movie/person pages, and the home/history pages' lookups). A refused lookup serves an old cached copy when there is one; otherwise the API answers 429 "Slow down a little, try again in a minute." and pages show that line instead of a 404. A refusal never opens the TMDB circuit for anyone else. | The TMDB cache's `admit` hook (`src/lib/tmdbCache/cache.ts`) and `search()` in `src/lib/tmdb.ts` |
| Imports | One guest import at a time across the server; the rest wait as "queued" (Settings shows how many are ahead). A guest's import fetches TMDB one at a time with 250 ms pauses, pauses 2 s between diary batches and 100 ms after each show write; uploads over 25 MB are refused. Friends' imports start at once at full pace and never wait behind a guest's. | `src/lib/import/job.ts` + `src/lib/tiers/importQueue.ts` |
| Other people's profiles | 10 per minute per guest (`TVLOG_GUEST_PROFILE_READS_PER_MIN`, token bucket, in memory) for a `/profile/<handle>` view that has to read that person's PDS (an account the index doesn't hold, not cached in the last minute). Index answers and cached views are free. Refused: the page says "Slow down a little, try again in a minute." The TMDB lookups for that person's shows are ordinary lookups, so they spend the guest's own allowance (above), never the `shared` one. | `src/lib/social/person.ts` → `takeGuestProfileRead` (`src/lib/tiers/server.ts`) |
| Logging | No limit. | — |

**Restarts.** Imports, running or queued, are in memory as before (`src/lib/import/job.ts`): a restart drops them and the person re-uploads (a running one leaves a counts-only marker so Settings says where it stopped: [PDS rate limits](#pds-rate-limits)); the importer re-reads the account and skips everything already written, so nothing is duplicated. The queue deliberately keeps the parsed export in memory rather than on disk. The lookup buckets reset on restart; the follow-list cache, `friends.json` and the signed-in set are files and survive.

**Editing `friends.json`.** No UI on purpose. It lives in the data volume next to the other state (`/data/friends.json` inside the container; on the NAS that is the `tvlog-data` volume of the project in `/volume1/docker/tvlog`, or `~/tvlog`). Easiest is to write it through the container, so it is owned by the app's user:

```sh
sudo docker compose exec -T tvlog sh -c 'cat > /data/friends.json' <<'JSON'
{ "allow": ["did:plc:…", "friend.bsky.social"], "deny": ["did:plc:…"] }
JSON
```

Entries are DIDs or handles. Changes are picked up within 15 s, no restart. A handle is resolved to its DID through the same public API (re-resolved hourly); until it resolves, an `allow` handle grants nothing, and a `deny` handle also matches the signed-in handle. DIDs are the safer choice. A file that isn't valid JSON is left alone and the previous overrides stay in force (logged as `friends.json could not be read`); deleting the file drops all overrides. A file the app's user can't read counts as invalid.

**Environment.** Defaults are the production values; nothing needs to be set. A variable only reaches the container if it is in the NAS project's `.env` (the compose `env_file`) or its `environment:` block, both of which the owner controls.

| Variable | Default |
|---|---|
| `TVLOG_OWNER_DID` | `did:plc:gqorgf2irpe5vy6osekgc3be` |
| `TVLOG_GUEST_CEILING` | `25` (0 closes sign-in to everyone but friends) |
| `TVLOG_TEST_GUEST_DIDS` | the three test accounts (comma-separated DIDs; replaces the list) |
| `TVLOG_GUEST_TMDB_PER_MIN` | `30` |
| `TVLOG_GUEST_PROFILE_READS_PER_MIN` | `10` |
| `TVLOG_GUEST_IMPORT_MAX_MB` | `25` |
| `TVLOG_FOLLOWS_REFRESH_MIN` | `60` |
| `TVLOG_FOLLOWS_API` | `https://public.api.bsky.app` (tests/rehearsals only) |
| `TVLOG_FRIENDS` | on; `off` disables the home's Activity row (and its suggestion tiles): the network socket, catch-ups, Bluesky follows/profile reads, the rows and the Bluesky question ([Network log index](#network-log-index-the-activity-row)) |
| `TVLOG_RELAY_URL` | `https://bsky.network` (network index discovery; tests only) |
| `TVLOG_METRICS_TOKEN` | unset: `/api/metrics` is owner-session only. Set (≥ 16 characters) to let an operator read it with `Authorization: Bearer <token>` ([Resource metrics](#resource-metrics)). Never in a committed env file. |

**Privacy.** The only outside calls are the owner's public follow list and the resolution of handles the owner typed into `friends.json`; nothing about tvlog's users is sent anywhere. Logs carry counts and error codes, never a DID or handle. `/api/healthz` → `tiers: { friendsCached, friendList: ok|stale|none, friendListAgeMin, guestsSignedIn, guestCeiling, testGuestsSignedIn, guestImportsRunning, guestImportsQueued }`, counts only (`guestsSignedIn` leaves the test accounts out; `testGuestsSignedIn` counts them). Checks: `node scripts/tiers-check.mjs` (stubbed follow list, fake clock).

## Resource metrics

Where the server's CPU, memory, disk and upstream calls go, for deciding things (widening the Jetstream subscription, guest limits, TMDB and PDS load), not for watching. No UI.

```mermaid
flowchart LR
  HOOKS["counters in the hot paths<br/>(src/lib/metrics/counters.ts)"] --> S["sampler, every 5 min<br/>(src/lib/metrics/sampler.ts)"]
  S --> DB[("metrics.sqlite")]
  DB --> API["GET /api/metrics<br/>owner or bearer token"]
  S --> HZ["/api/healthz resources<br/>(six numbers)"]
```

**What is counted.** Plain in-memory numbers, always on (one property increment per event), named from a fixed list:

| Area | Counters (deltas per sample) | Where the hook is |
|---|---|---|
| Jetstream | messages, bytes, handling ms, applied / duplicate / ignored, unparseable, handler errors, #sync resyncs, connects, reconnects, gap repairs | `appview/jetstream.ts` (socket), `appview/service.ts` (`onEvent`, `repairGap`) |
| Appview store | write transactions, their ms, failed ones; write-throughs; backfills, failures, pages, records, ms; reconcile-started backfills | `appview/store.ts` (`tx`), `appview/service.ts` (`backfill`, `onWrite`) |
| TMDB | upstream calls by kind (show, season, episode, credits, person, movie, search, trending, import, other), failures, upstream ms, guest refusals, poster fetches; cache memory/disk hits, misses, stale served, background refreshes (the cache's own counters, folded in) | `tmdb.ts` (`countedUpstream` around the cache's `fetchRaw` and search, `admitLookup`), `import/tmdb.ts` |
| PDS | reads and writes by host class (`bsky`: `bsky.social`, `*.bsky.network`; `other`), read / write failures, 429s, write points spent (as handed to the write budget), bulk time paused for the budget | `atproto/write.ts` (`countedRead`, `budgeted`), `atproto/writeBudget.ts` (`waitForBulkBudget`) |
| HTTP | requests, 5xx and handling ms per route group: `pages`, `api_log`, `api_import`, `api_auth`, `api_other`, `static` | Node's `http.server.request.start` / `http.server.response.finish` diagnostics channels (`metrics/server.ts`): every response, the middleware's 401s and redirects included, no route wrapped |
| Imports | started, finished, failed, records written | `import/job.ts` |
| Activity row | network socket: messages, bytes, handling ms, applied / ignored / invalid, unparseable, handler errors, connects, reconnects, gaps; catch-ups, failures, records read, ms; discoveries and failures; Bluesky follows fetches (opted-in viewers only) and failures; opt-ins and opt-outs; suggestion queries; profile fetches and failures; queries and their ms | `friends/server.ts` (socket counters), `friends/core.ts` |
| Sampler | samples, its own ms, failures | `metrics/sampler.ts` |

Gauges at each sample: RSS, heap used/total, external (MB); CPU (user + system time over the period, % of one core); event-loop delay p50/p99/max (`monitorEventLoopDelay`, 50 ms resolution, the resolution subtracted); uptime; `appview.sqlite` and its WAL, `tmdb-cache.sqlite`, `metrics.sqlite` (MB); appview row counts (accounts, records, watches, list items, lists, private notes, favorites, follows); accounts (stored sessions, friends cached, guests, test guests, indexed); Jetstream open and DIDs followed; the network index's socket open, known accounts, Bluesky follow lists, viewers with Bluesky suggestions on, profiles and `network_logs` rows; imports running, guest imports running and queued.

PDS calls outside `write.ts` (spaces admin calls in `spaces.ts`, the credential reads in `space-credentials.ts`, identity resolution, OAuth token refreshes) are not counted.

**Stored.** Every 5 minutes one row (`{ ts, periodMs, d: deltas, g: gauges }`, JSON, under 1 KB) in `metrics.sqlite` under `TVLOG_DATA_DIR`. A separate file rather than a table in `appview.sqlite`: it holds no user data, so it can be read or deleted without touching the index; the appview can be off or rebuilt without losing the history that measures it; and a sample write never takes the appview's write lock or grows its WAL. 5-minute rows are kept 30 days; older ones are rolled up into one row per hour (deltas summed, gauges averaged, peaks kept in `gmax`), kept 180 days — under 15 MB in all. The last day is also kept in memory, so the API answers without a data dir (dev) and while a write fails. The sampler never throws into a request, survives a failed write (counted, logged once by error code), runs on an unref'd timer, and costs about 1 ms per sample (`metrics.sampleMs`). `TVLOG_METRICS=off` stops the sampler and HTTP counters; `TVLOG_METRICS_INTERVAL_S` shortens the interval for testing.

**Reading it.** `GET /api/metrics` answers the owner's signed-in session (`TVLOG_OWNER_DID`) or `Authorization: Bearer $TVLOG_METRICS_TOKEN` (compared in constant time; unset or under 16 characters, the token path is off). Everyone else gets a bare 404 — the path is on the middleware's public list only so that a token request without a cookie reaches that check.

| Query | Answer |
|---|---|
| (none), `?hours=24` | `current` (totals since start, deltas since the last sample), `latest` (the last sample), `series` (column arrays aligned with `ts`: cpuPct, rssMb, heapMb, elP99Ms, dbMb, Jetstream messages and handling ms, TMDB misses, PDS writes, page requests) |
| `?res=5m` / `?res=1h` | series resolution (default 5m up to 48 h, hourly beyond; up to 180 days) |
| `?samples=1` | also every full sample of the period (5m, ≤ 48 h) |
| `?summary=1&hours=168` | a digest: averages, peaks, rates and the top consumers of handling time, plus `lines`, e.g. `jetstream: 12 msgs/min, … ; tmdb: 31 upstream calls/h, 94% cache hits; … RSS 310 MB peak; db 18 MB, +0.4 MB/day` |

```sh
curl -s -H "Authorization: Bearer $TVLOG_METRICS_TOKEN" 'https://tvlog.sims.computer/api/metrics?summary=1&hours=24'
```

`/api/healthz` carries only `resources: { rssMb, heapMb, cpuPercent, eventLoopP99Ms, dbMb, jetstreamMsgsPerMin }` (memory read now, the rest from the last sample; null before the first).

**Privacy.** The rule that governs logs and healthz: counts, durations and sizes only — never a DID, handle, title, URL with identifiers, or note text. It holds by construction: counter names come from a fixed list (an unknown name is dropped), callers pass a class (`bsky`/`other`, a route group, a TMDB request kind) and never the value, and every stored value is a number. The sampler also runs each sample through a scan (`findIdentifiers` in `src/lib/metrics/core.ts`) and refuses one that fails. Checks: `node scripts/metrics-check.ts` (counter arithmetic, delta sampling, retention and roll-up, failure isolation, the digest, owner/token/404 access, and a scan of a sample produced by the real PDS, appview and Jetstream code paths fed with DIDs, handles, at:// URIs and note text).
