# Operations

How the production instance runs, what it reports about itself, and how it stays inside its upstreams' limits. The instance is one Docker container behind a reverse proxy and a caching CDN (the public instance uses Cloudflare), with a data volume for sign-ins, the index and caches. Every environment variable is in [config.md](./config.md); running your own instance is [self-hosting.md](./self-hosting.md).

```mermaid
flowchart LR
  CF["CDN<br/>(proxied DNS, TLS)"] --> RP["reverse proxy"]
  RP --> C["tvlog container<br/>:3000, user node"]
  C --> V[("tvlog-data volume<br/>/data")]
```

## The container

- **Image**: `infra/Dockerfile`, three `node:22-slim` stages (deps, build, runner). Next's standalone output, `unzip` installed for the import, runs as the non-root `node` user (uid 1000) on port 3000. Build with `--build-arg GIT_SHA=$(git rev-parse --short HEAD)` (for an amd64 host from an arm64 machine: `docker buildx build --platform linux/amd64 …`); `/api/healthz` reports it as `build.commit`, else "unknown".
- **Runtime**: `infra/compose.yaml`: `env_file: .env` (mode 600) next to it, `TVLOG_DATA_DIR=/data` on the named volume `tvlog-data`, port 3000, `restart: unless-stopped` (which also starts it on boot). The `.env` holds `TVLOG_HOSTS`, `BASE_URL`, `SESSION_SECRET`, `TMDB_API_KEY` and optionally `TVLOG_METRICS_TOKEN`. Host-specific build and delivery scripts are kept out of the repository.
- **Hosts**: `TVLOG_HOSTS` lists every public origin, **primary first**. Stored sign-ins from before multi-host belong to the primary and an unknown host is answered as it, so the primary must stay first. Unset, it falls back to `BASE_URL` (one host). See [auth: hosts](./auth.md#hosts).
- **Session secret**: without a 32+ character `SESSION_SECRET` a production server refuses to start (`src/lib/sessionOptions.ts`, checked in `src/instrumentation.ts`): the log says `[startup] FATAL: SESSION_SECRET …`, the container exits, and `restart: unless-stopped` shows it restarting. Only `next dev` and the offline checks fall back to a dev constant (it is in the public source). The image build doesn't need it.
- **The data volume** holds credentials (OAuth sessions and DPoP keys, the client signing key, app-password tokens), the appview index (signed-in users' records, private notes included; disposable), running imports, and disposable caches. The file list is in [self-hosting: the data directory](./self-hosting.md#the-data-directory). Keep it private. The image creates `/data` owned by `node`, mode 0700, and Docker seeds a new named volume with that ownership; a bind mount must be created and `chown 1000:1000` / `chmod 700` first.
- **Never set `ATP_TEST_*` or `TVLOG_DEBUG_ROUTES` in production.** `/api/auth/test-login`, `/api/debug/**` and Settings' "Load sample export" answer 404 in a production build unless `TVLOG_DEBUG_ROUTES=on` (only the Aviator preview sets it). Password sign-in is off in production too, except for a request that presents `TVLOG_PASSWORD_SIGNIN_KEY` ([auth](./auth.md#who-signs-in-and-how)).
- **One process.** OAuth login state, rate-limit buckets, the write budget and the hot caches are in memory, and the appview has one SQLite connection and one Jetstream socket per process. Run one instance per data directory ([decisions](./decisions.md#one-process)).

## Updating

1. Build and tag the image from the commit (`:latest` plus the short sha).
2. Deliver it to the host (a registry push and `docker compose pull`, or `docker save | gzip`, copy, `docker load`).
3. `docker compose up -d` in the project directory (recreates the container on a new image).

Sign-ins survive restarts and redeploys as long as the volume does (the session cookie lasts 400 days). Without `TVLOG_DATA_DIR` every restart signs everyone out: the OAuth sessions are in memory and the signing key is regenerated. In-flight logins (the OAuth state, a few minutes) are in memory either way. TMDB responses and optimized images are on the volume too, so a new container starts warm. A confirmed import survives a deploy and resumes by itself ([imports](./imports.md#durable-imports)). The appview migrates its schema on start ([appview](./appview.md#schema-and-migrations)).

Some releases need an order (publish lexicons, then deploy, sometimes a flag after). Each lexicon change in [lexicons.md](./lexicons.md) has its own "Deploy order".

## Popfeed backfill

Popfeed TV notes and dated logs ([records](./records.md#popfeed-notes-and-history)) reach the index live over the network socket, which only carries new events. What was written before is read once by an explicit operator action, never on a timer or at boot:

```sh
curl -s -X POST -H "Authorization: Bearer $TVLOG_METRICS_TOKEN" 'https://<your host>/api/admin/popfeed-backfill'   # start or continue
curl -s -H "Authorization: Bearer $TVLOG_METRICS_TOKEN" 'https://<your host>/api/admin/popfeed-backfill'           # progress
curl -s -X DELETE -H "Authorization: Bearer $TVLOG_METRICS_TOKEN" 'https://<your host>/api/admin/popfeed-backfill' # stop (keeps its place)
```

The owner's signed-in session works too; anyone else gets a bare 404. It runs inside the server (its one SQLite connection), in the background: the relay's `listReposByCollection` for `social.popfeed.feed.review`, `.note` and `.log` (3 requests; about 1,200 repos in December 2026), then each repo's public `listRecords` (100 a page), 4 repos at a time with 200 ms between one worker's requests, through the same filter as the socket; each page (at most 100 records) is applied in one transaction and the event loop is handed back between pages and between repos, so pages keep being served while it runs. Its place is kept in the index after every repo (`ingest_state` `popfeed.backfill`), so a restart or deploy mid-way continues from there with the next POST; a finished walk runs again only with `?restart=1` (a re-run also drops rows for records a repo no longer has); `?max=N` stops after N repos. Measured on 2026-12-28 (from a laptop, the same pacing): 1,213 repos, 4,697 requests (3 to the relay, one DID resolution per repo, 3,531 `listRecords` pages), 6 min 24 s; 85,955 records read and 9,458 kept (Popfeed is mostly movies): 2,013 notes with text, 6,194 bare ratings, 1,251 logs (505 episode-level), from 484 people; the index grew by about 7 MB. 50 repos (4%) failed (deleted accounts, unreachable servers) and are counted, not retried until the next run. Logs and the GET carry counts only. With the server stopped, `TVLOG_DATA_DIR=<dir> node scripts/popfeed-backfill.ts [--max N] [--restart] [--profiles]` does the same against the data directory.

## Adding a domain

1. **DNS**: a record for the name, proxied through the CDN.
2. **Proxy and certificate**: a reverse-proxy rule for the name to the container's port 3000, with a certificate for it (or the CDN's edge certificate in front). The proxy must pass the original host (`Host` or `X-Forwarded-Host`); a request whose host isn't listed is answered as the primary, so a misconfigured proxy shows up as sign-in bouncing to the primary host.
3. **Env**: append the origin to `TVLOG_HOSTS` and recreate the container. Check: `curl https://<name>/api/auth/client-metadata.json` shows `client_id` and `redirect_uris` on `<name>`, and `/api/healthz` reports the new `hosts` count.
4. **Each domain is a separate OAuth client**: users approve tvlog once per domain, and a sign-in on one domain doesn't carry to another (cookies are per host). Installed PWAs are per domain too. Data is the same everywhere.
5. **Removing a domain** later signs out, at their next token refresh, the people whose newest sign-in was made through it.

## Health

`GET /api/healthz` (public, no session) answers `ok`, `sessions` (`"durable"` or `"memory"`), `appview`, `tmdbCache`, `tiers`, `resources`, `friends`, `friendsNotes`, `backdropPick` (the backdrop picker: answers saved; since the start measured, failed, late, stale served, skipped, backoff, `jobs` run, `stepMs` (the maths's main-thread time, summed over its steps) and `jobMs` (their wall time); `queue: { running, waiting }`), `hosts` (a count) and `build` (`{ commit, id }`): states, counts and durations only, never a DID, handle or title. It is computed at most once a second (callers within the second get the same body), and one address may ask 60 times at once and 60 a minute after that; past it, 429 with `Retry-After`. The sections are described where their subsystem is: [appview](./appview.md#what-is-indexed), [TMDB](./tmdb.md#tmdb-cache), [tiers](./auth.md#friends-and-guests), [Activity](./activity.md#network-log-index-the-activity-row), [metrics](#resource-metrics) below.

## Gotchas

- Reverse proxies often ship a small request-body limit: if Trakt zip uploads to `/api/import` answer 413, raise the body-size limit on the proxy rule, not in the app. The app itself accepts request bodies up to 100 MB (`next.config.ts`), matching Cloudflare's upload ceiling.
- The import shells out to `unzip -p` at runtime: any new image recipe must keep `unzip` installed.
- `/sw.js` is served `no-cache, no-store`, so no CDN cache can pin an old service worker; don't add a cache rule that overrides it.

## PDS rate limits

Bluesky's PDS limits record writes per account: **5,000 points an hour and 35,000 a day**; a create costs 3, an update 2, a delete 1, and an `applyWrites` batch costs the sum of its writes (batching saves requests, not points) ([Bluesky docs](https://docs.bsky.app/docs/advanced-guides/rate-limits)). Past a limit every write is refused with 429 `RateLimitExceeded` until the window resets. Responses carry `ratelimit-limit` / `-remaining` / `-reset` (epoch seconds) / `-policy` (`5000;w=3600`) for whichever of the route's limits has the fewest points left. Other PDS software may limit differently, or not at all.

What tvlog writes, in points: a log is a diary create plus a shelf update (5; 6 for a show's first log; +2 for a private note); a catch-up of N episodes 3N + 2; a Trakt import 3 per play plus one shelf create (3) or update (2) per show, whatever its number of plays, plus 3 per watchlist item, plus, once per account, the one-time copy of its lists from Popfeed (3 per record copied) instead of creating shelf lists (only lists something actually goes in: a TV-only import never creates the movie lists), plus 3 per custom list it makes and 3 per show it adds to one. So an import is about 4,000 plays an hour at most (1,000 plays: minutes; 5,000: about 3 hours; 20,000: about 30 hours, because the daily limit stops it after 8 hours on the first day). The one-time list copy costs 3 per record copied (the reference account: 200 records, 600 points), written in budget-sized batches like an import.

**The budget** (`src/lib/atproto/writeBudget.ts`). Every record write goes through `src/lib/atproto/write.ts`, which hands its cost and the response headers to the budget, per account, in memory. Bulk jobs (the importer, the migration) ask before each write or batch and never take the account below a **reserve: 1,000 points of the hour (about 200 logs) and 3,000 of the day** (`BULK_HOURLY_RESERVE`, `BULK_DAILY_RESERVE`); they wait for the window's reset instead. Interactive writes are never held back; they spend the reserve. A Bluesky host (`*.host.bsky.network`, `bsky.social`) that sends no limit headers gets a self-imposed bulk pace of 3,500 points an hour and 30,000 a day counted by tvlog; another host without headers runs at the importer's normal pace. Before anything is known about a Bluesky-hosted account (just after a restart), a bulk job's first write is a 30-point probe.

**What the user sees.**

- A refused interactive write (log, edit, delete, note, catch-up, watchlist) answers **429** with "Your account's server is limiting writes right now. Try again in about 12 minutes." (minutes from the reset; "in a little while" when unknown) and a `Retry-After` header; the log sheet, edit sheet, note editor and catch-up toast show it as their usual error. When tvlog already knows the account is refused, a log or catch-up says so before writing anything, so it never fails halfway.
- Every other upstream failure answers **503** with its message. No route answers 502 or 504: Cloudflare replaces those bodies with its own error page (`src/lib/apiErrors.ts`, `upstreamError`).
- Settings, once an upload is planned: the counts ("6,800 plays · 412 shows · 30 watchlist"; "titles" when the server sends no `shows`) and "About 5 hours. Your server limits writes." While waiting: "Paused at 1,240 of 6,800. Resumes in about 40 minutes." (or "Paused for today at …"); the page then polls every 15 seconds instead of every second.
- A private note whose public log is refused is taken back out of the space (an edit's note is put back as it was); if that undo is refused too, the note index is cleared anyway and the undo retried after the reset.

**Restarts.** An import survives a restart or a deploy: see [Durable imports](./imports.md#durable-imports). Imports interrupted by a build from before durable imports left only a marker (`import-jobs.json` in the data dir: plays written of total); Settings then says "Stopped at 1,240 of 6,800 when tvlog restarted. Upload the same file again to continue; nothing is duplicated." A poll answering `idle` for an import the page was showing (no marker, no stored job: a server without the data dir) gives the same line from the last progress it saw. The migration needs no marker: it is idempotent and runs again on the account's next request after the reset it paused for (`S.migrationNotBefore` in `src/lib/appview/service.ts`); it is detached from sign-in and never sleeps, so it can't hold a request. Checks: `node scripts/rate-limit-check.ts` (a fake PDS that enforces the points budget and sends the headers, fake clock).

## Resource metrics

Where the server's CPU, memory, disk and upstream calls go, for deciding things (widening the Jetstream subscription, guest limits, TMDB and PDS load), not for watching. No UI.

```mermaid
flowchart LR
  HOOKS["counters in the hot paths<br/>(src/lib/metrics/counters.ts)"] --> S["sampler, every 5 min<br/>(src/lib/metrics/sampler.ts)"]
  S --> DB[("metrics.sqlite")]
  DB --> API["GET /api/metrics<br/>owner or bearer token"]
  S --> HZ["/api/healthz resources<br/>(seven numbers)"]
```

**What is counted.** Plain in-memory numbers, always on (one property increment per event), named from a fixed list:

| Area | Counters (deltas per sample) | Where the hook is |
|---|---|---|
| Jetstream | messages, bytes, handling ms, applied / duplicate / ignored, unparseable, handler errors, #sync resyncs, connects, reconnects, gap repairs | `appview/jetstream.ts` (socket), `appview/service.ts` (`onEvent`, `repairGap`) |
| Appview store | write transactions, their ms, failed ones, the longest one per sample (`appview.writeTxMaxMs`, a gauge) and per kind (`appview.writeTxMaxMs.<kind>`: `live` Jetstream/write-through, `stage` and `commit` a backfill's pages and swap, `network`, `social`, `popfeed`, `friends`, `suggestions`, `members`, `discover`, `meta`, `notes`, `other`; the digest names the longest), the longest COMMIT alone (`appview.commitMaxMs`) and the longest WAL checkpoint (`appview.checkpointMaxMs`, run off the event loop, below); the TMDB disk cache's longest write and checkpoint (`tmdbCache.writeMaxMs`, `tmdbCache.checkpointMaxMs`); write-throughs; backfills, failures, pages, records, ms; reconcile-started backfills | `appview/store.ts` (`tx`), `appview/service.ts` (`backfill`, `onWrite`) |
| TMDB | upstream calls by kind (show, season, episode, credits, person, movie, search, trending, import, other), failures, upstream ms, guest refusals, poster fetches; cache memory/disk hits, misses, stale served, background refreshes (the cache's own counters, folded in) | `tmdb.ts` (`countedUpstream` around the cache's `fetchRaw` and search, `admitLookup`), `import/tmdb.ts` |
| PDS | reads and writes by host class (`bsky`: `bsky.social`, `*.bsky.network`; `other`), read / write failures, 429s, write points spent (as handed to the write budget), bulk time paused for the budget | `atproto/write.ts` (`countedRead`, `budgeted`), `atproto/writeBudget.ts` (`waitForBulkBudget`) |
| HTTP | requests, 5xx, handling ms, responses over 1 s (`slow`) and the slowest response per sample (`http.<group>.maxMs`, a gauge) per route group: `pages`, `api_log`, `api_import`, `api_auth`, `api_other`, `next_static` (`/_next/*` but the optimizer), `image` (`/_next/image`, sharp on a miss), `og` (`/og/*`, link-preview cards drawn on a miss), `static` (files from `public/`). Before 2026-12-29 `static` covered all four | Node's `http.server.request.start` / `http.server.response.finish` diagnostics channels (`metrics/server.ts`): every response, the middleware's 401s and redirects included, no route wrapped |
| Imports | started, finished, failed, records written | `import/job.ts` |
| Backdrop picker | jobs run (`backdrop.jobs`), their wall time (`backdrop.jobMs`), the maths's main-thread time summed over its steps (`backdrop.stepMs`) and the longest single step per sample (`backdrop.stepMaxMs`, a gauge); measured, failed, late, stale served, skipped (queue full), backoff, settle refusals | `pickQueue.ts` (`runPicker`), `artSimilarity.ts` (`runStepsAsync`, which the face finder shares), `showBackdrop.ts`, `seasonBackdrop.ts` |
| Activity row | network socket: messages, bytes, handling ms, applied / ignored / invalid, unparseable, handler errors, connects, reconnects, gaps; catch-ups, failures, records read, ms; discoveries and failures; Bluesky follows fetches (opted-in viewers only) and failures; opt-ins and opt-outs; suggestion queries; profile fetches and failures; queries and their ms | `friends/server.ts` (socket counters), `friends/core.ts` |
| Sampler | samples, its own ms, failures; samples whose event-loop max delay was over 250 ms (`metrics.eventLoopStalls`); timings dropped because their start wasn't a `performance.now()` reading (`metrics.badStarts`, should stay 0) | `metrics/sampler.ts`, `metrics/counters.ts` |

Gauges at each sample: RSS, heap used/total, external (MB); CPU (user + system time over the period, % of one core); event-loop delay p50/p99/max (`monitorEventLoopDelay`, 50 ms resolution, the resolution subtracted; the max is the one that shows a single long block, which p99 hides); garbage-collection pauses (`gcMaxMs` the longest, `gcMs` their sum, from a `PerformanceObserver`), to tell a GC pause from our own code; the longest synchronous handling of one Jetstream / network-socket message (`jetstream.handleMaxMs`, `network.handleMaxMs`); the first response per HTTP group after a start (`http.<group>.firstMs`); once, in the first sample, each start step's time (`startup.<step>Ms`: `session`, `friendsNotes`, `appview`, `friends`, `tmdbCache`, `metrics`, `tiers`, `imports`, `register` in all, from `src/instrumentation.ts`) `startup.firstTurnMs`, the time from the end of `register()` to the event loop's first check phase (Next preloads every route's modules in it, `experimental.preloadEntriesOnStart`), and `startup.loopMaxMs`, the longest event-loop block of the start up to then (the 1.5 s first-sample block on production after 9b5815b was this), and `startup.middlewareMs`: the middleware module, the one Next doesn't preload, is required at that point by the path Next uses, so Node's module cache serves Next's own require on the first request (which used to load it inside that request). The event-loop histogram starts again at that point, so a sample's `elMaxMs` is about serving; the appview's row counts are read by the checkpoint worker (a full scan of `records` every sample was ~100 ms of event loop on production), so they lag a sample and are missing from the first; the peaks since the last sample (slowest response per HTTP group, longest appview write transaction, longest backdrop-maths step); the backdrop picker's queue (`backdrop.running`, `backdrop.waiting`); uptime; `appview.sqlite` and its WAL, `tmdb-cache.sqlite`, `metrics.sqlite` (MB); appview row counts (accounts, records, watches, list items, lists, private notes, favorites, follows); accounts (stored sessions, friends cached, guests, test guests, indexed); Jetstream open and DIDs followed; the network index's socket open, known accounts, Bluesky follow lists, viewers with Bluesky suggestions on, profiles and `network_logs` rows; imports running, guest imports running and queued.

PDS calls outside `write.ts` (spaces admin calls in `spaces.ts`, the credential reads in `space-credentials.ts`, identity resolution, OAuth token refreshes) are not counted.

**Stored.** Every 5 minutes one row (`{ ts, periodMs, d: deltas, g: gauges }`, JSON, under 1 KB) in `metrics.sqlite` under `TVLOG_DATA_DIR`. A separate file rather than a table in `appview.sqlite`: it holds no user data, so it can be read or deleted without touching the index; the appview can be off or rebuilt without losing the history that measures it; and a sample write never takes the appview's write lock or grows its WAL. 5-minute rows are kept 30 days; older ones are rolled up into one row per hour (deltas summed, gauges averaged, peaks kept in `gmax`), kept 180 days — under 15 MB in all. The last day is also kept in memory, so the API answers without a data dir (dev) and while a write fails. The sampler never throws into a request, survives a failed write (counted, logged once by error code), runs on an unref'd timer, and costs about 1 ms per sample (`metrics.sampleMs`). `TVLOG_METRICS=off` stops the sampler and HTTP counters; `TVLOG_METRICS_INTERVAL_S` shortens the interval for testing.

**Reading it.** `GET /api/metrics` answers the owner's signed-in session (`TVLOG_OWNER_DID`) or `Authorization: Bearer $TVLOG_METRICS_TOKEN` (compared in constant time; unset or under 16 characters, the token path is off). Everyone else gets a bare 404 — the path is on the middleware's public list only so that a token request without a cookie reaches that check.

| Query | Answer |
|---|---|
| (none), `?hours=24` | `current` (totals since start, deltas since the last sample), `latest` (the last sample), `series` (column arrays aligned with `ts`: cpuPct, rssMb, heapMb, elP99Ms, elMaxMs, gcMaxMs, appview.writeTxMaxMs, appview.commitMaxMs, tmdbCache.writeMaxMs, backdrop.stepMaxMs (peaks: an hourly row gives the hour's peak, not its mean), dbMb, the picker's jobs and step ms, Jetstream messages and handling ms, TMDB misses, PDS writes, page requests) |
| `?res=5m` / `?res=1h` | series resolution (default 5m up to 48 h, hourly beyond; up to 180 days) |
| `?samples=1` | also every full sample of the period (5m, ≤ 48 h) |
| `?summary=1&hours=168` | a digest: averages, peaks, rates and the top consumers of handling time, plus `lines`, e.g. `jetstream: 12 msgs/min, … ; tmdb: 31 upstream calls/h, 94% cache hits; … RSS 310 MB peak; event-loop max peak: 3400 ms; 2 samples with a stall over 250 ms; http: pages 240 (0 5xx, 150 ms avg, 1800 ms max, 3 over 1 s); db 18 MB, +0.4 MB/day; … longest 2600 ms; backdrop picker: 2 jobs (4500 ms avg), 3000 ms of maths (1% of wall, longest step 310 ms); …` |

```sh
curl -s -H "Authorization: Bearer $TVLOG_METRICS_TOKEN" 'https://<your host>/api/metrics?summary=1&hours=24'
```

`/api/healthz` carries only `resources: { rssMb, heapMb, cpuPercent, eventLoopP99Ms, elMaxMs, dbMb, jetstreamMsgsPerMin }` (memory read now, the rest from the last sample; null before the first).

**After a deploy, read these** (`?summary=1&hours=24`, against the same window before it):

- **event-loop max peak** and **samples with a stall over 250 ms** (`event-loop max peak:` line): process-wide, so they cover the picker, the optimizer's sharp callbacks and everything else on the one thread.
- **per-group max and slow counts** (`http:` line, `maxMs` and `over 1 s` per group): `pages`, `image` and `og` first.
- **write-transaction max** (`db:` line, `longest … ms`).
- **picker queue and cpu** (`backdrop picker:` line: jobs, ms of maths and its % of wall, longest step, skipped, queue peak; live in healthz `backdropPick`). A longest step past ~100 ms or a queue that stays full is the picker's surprise slowdown.

**Privacy.** The rule that governs logs and healthz: counts, durations and sizes only — never a DID, handle, title, URL with identifiers, or note text. It holds by construction: counter names come from a fixed list (an unknown name is dropped), callers pass a class (`bsky`/`other`, a route group, a TMDB request kind) and never the value, and every stored value is a number. The sampler also runs each sample through a scan (`findIdentifiers` in `src/lib/metrics/core.ts`) and refuses one that fails. Checks: `node scripts/metrics-check.ts` (counter arithmetic, the wall-clock start guard, delta sampling, stalls and peaks (event-loop max, per-group slow and max, write-tx peak) through samples, roll-ups, series and the digest, retention and roll-up, failure isolation, the digest, owner/token/404 access, and a scan of a sample produced by the real PDS, appview and Jetstream code paths fed with DIDs, handles, at:// URIs and note text).
