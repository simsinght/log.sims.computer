# Configuration: environment variables

Every environment variable the app reads, from a grep of `src/` (and `next.config.ts`) for
`process.env`. Almost all are read through `src/lib/config.ts` (one accessor per variable, with
its default and parsing); the few read elsewhere are listed at the top of that file, and
`scripts/config-docs-check.ts` (part of `npm test`) fails on a `process.env` read in any other
file. It also fails when the code reads a name this table doesn't list. Production sets the first five (`TVLOG_DATA_DIR` through
`infra/compose.yaml`, the rest in its `.env`; see [operations](./operations.md)), optionally
`TVLOG_METRICS_TOKEN`; everything else is an ops switch, a tuning knob or for tests.

"Off" switches accept `off` unless noted; anything else (or unset) means on.

## Required in production

| Name | Default | What it does | Read in |
| --- | --- | --- | --- |
| `SESSION_SECRET` | none: a production server refuses to start without it (32+ chars); `next dev` uses a dev constant | Seals the session cookie (iron-session) | `src/lib/sessionOptions.ts`, checked at startup in `src/instrumentation.ts` |
| `TMDB_API_KEY` | none (TMDB calls answer 503) | TMDB API key, server-side only | `config.ts` `tmdbApiKey()`, for `src/lib/tmdb.ts`, `src/lib/import/tmdb.ts` |
| `TVLOG_HOSTS` | falls back to `BASE_URL`, then `http://localhost:3000` | Comma-separated public origins, primary first; each is its own OAuth client ([Hosts](./auth.md#hosts)) | `config.ts` `hostsEnv()`, for `src/config/hosts.ts` |
| `BASE_URL` | `http://localhost:3000` | The single origin, used only when `TVLOG_HOSTS` is unset (kept for rollback) | `config.ts` `hostsEnv()`, for `src/config/hosts.ts` |
| `TVLOG_DATA_DIR` | unset: sign-ins in memory, appview and disk caches off | Directory for durable sign-ins (OAuth sessions, signing key, app-password tokens), the appview index, the TMDB disk cache, metrics history and Next's image cache (compose sets `/data`) | `config.ts` `dataDirEnv()`, for `src/lib/durableStore.ts` |

## Feature and ops switches

| Name | Default | What it does | Read in |
| --- | --- | --- | --- |
| `TVLOG_APPVIEW` | on | `off` disables the appview (index, Jetstream, backfill); every read goes to the PDS | `config.ts` `appviewOff()`, for `src/lib/appview/service.ts` |
| `TVLOG_FRIENDS` | on (needs the appview) | `off` / `0` / `false` turns the home's Activity row (and its suggestion tiles) off: no network socket, no catch-ups, no Bluesky follows read for anyone | `config.ts` `friendsEnabled()`, for `src/lib/friends/server.ts` |
| `TVLOG_POPFEED` | on | `off` makes tvlog ignore Popfeed entirely: the signed-in account's Popfeed TV shelves, episode ticks and show/season ratings are no longer read where they live (`src/lib/sources`), the network socket stops ingesting Popfeed TV notes and logs, and the ones indexed are no longer shown (notes, note pages, History); nothing is copied (nothing ever is) | `config.ts` `popfeedReadOff()`, for `src/lib/sources/read.ts`, `src/lib/sources/popfeedIngest.ts` |
| `TVLOG_HIDDEN_DIDS` | empty | The operator's denylist: comma- or space-separated DIDs whose Popfeed notes and logs are never shown (dropped at ingest, purged from the index at server start, filtered on read). Takes effect on restart | `config.ts` `hiddenDidsEnv()`, for `src/lib/sources/popfeedIngest.ts` |
| `TVLOG_OAUTH_INCLUDE` | off | `on` requests `include:at.stim.tv.authApp` instead of the explicit `repo:` scopes (falls back on `invalid_scope`) | `config.ts` `includeEnabled()`, for `src/lib/atproto/scopes.ts` |
| `TVLOG_TMDB_CACHE` | on | `off` keeps the TMDB cache in memory only (no SQLite disk tier) | `config.ts` `tmdbDiskCacheOff()`, for `src/lib/tmdb.ts` |
| `TVLOG_LINK_PREVIEWS` | on | `off` turns per-page link previews off: a signed-out request for a show, season, episode, person or profile redirects to the sign-in screen at `/` (generic card) as before, and `/og/show/…`, `/og/person/…`, `/og/profile/…` answer with the static default card. A kill switch for the server's load ([link previews](./link-previews.md)) | `config.ts` `linkPreviewsOff()`, for `src/middleware.ts` and `src/lib/preview/server.ts` |
| `TVLOG_METRICS` | on | `off` stops the resource-metrics sampler | `config.ts` `metricsOff()`, for `src/lib/metrics/server.ts` |
| `TVLOG_METRICS_INTERVAL_S` | 300 | Metrics sampling interval in seconds (min 1) | `config.ts` `metricsIntervalMs()`, for `src/lib/metrics/server.ts` |
| `TVLOG_METRICS_TOKEN` | unset: only the owner's session can read `/api/metrics` | Bearer token for `/api/metrics` | `config.ts` `metricsToken()`, for `src/app/api/metrics/route.ts` |
| `SPACES_PDS_HOSTS` | none (adds to the built-in list) | Extra comma-separated PDS hostnames whose accounts keep their diary in a space when they have no settings record | `config.ts` `extraSpacesHosts()`, for `src/lib/atproto/spaces-hosts.ts` |
| `TVLOG_DEBUG_ROUTES` | off in a production build; always on under `next dev` | `on` serves `/api/auth/test-login`, `/api/debug/**`, the sample import and password sign-in in a production build. Only the Aviator preview sets it; never production | `src/lib/debugRoutes.ts` |
| `TVLOG_PASSWORD_SIGNIN_KEY` | unset: no password sign-in in production | A secret (32+ characters) that turns password sign-in on in production **for requests that present it**: `/login?password=<key>` shows a password form, or `POST /api/auth/password-login` with header `X-Tvlog-Password-Key: <key>`. For live tests with the test and probe accounts; everyone else signs in with OAuth and sees no password option. Without it, `/api/auth/password-login` answers 404. Keep it in the server's `.env` only, never in the repo or a log | `src/lib/debugRoutes.ts` `passwordSignInAllowed()` |

## Friends, guests and limits

| Name | Default | What it does | Read in |
| --- | --- | --- | --- |
| `TVLOG_OWNER_DID` | the owner's DID (another instance must set its own: [self-hosting](./self-hosting.md#tvlog_owner_did)) | Whose follows make someone a friend; who may read `/api/metrics` | `src/lib/tiers/limits.ts` (`config.ts` `envInt` / `envStr`) |
| `TVLOG_FOLLOWS_API` | `https://public.api.bsky.app` | Where Bluesky follow lists are read: the owner's (the friend tier) and, only for viewers who opted in to Bluesky suggestions, theirs | `src/lib/tiers/limits.ts` (`config.ts` `envInt` / `envStr`) |
| `TVLOG_FOLLOWS_REFRESH_MIN` | 60 | Minutes between refreshes of the **owner's** follow list (the friend tier only; a viewer's opted-in list uses a fixed 6 h, on visits) (min 1) | `src/lib/tiers/limits.ts` (`config.ts` `envInt` / `envStr`) |
| `TVLOG_GUEST_CEILING` | 200 | How many guests (non-friends) may sign in | `src/lib/tiers/limits.ts` (`config.ts` `envInt` / `envStr`) |
| `TVLOG_GUEST_TMDB_PER_MIN` | 30 | A guest's TMDB lookups per minute | `src/lib/tiers/limits.ts` (`config.ts` `envInt` / `envStr`) |
| `TVLOG_GUEST_PROFILE_READS_PER_MIN` | 10 | A guest's reads of other people's PDSes per minute | `src/lib/tiers/limits.ts` (`config.ts` `envInt` / `envStr`) |
| `TVLOG_GUEST_IMPORT_MAX_MB` | 25 | Largest Trakt zip a guest may upload | `src/lib/tiers/limits.ts` (`config.ts` `envInt` / `envStr`) |
| `TVLOG_TEST_GUEST_DIDS` | the test account and two probe accounts | Comma-separated DIDs treated as guests that never take a guest place | `src/lib/tiers/limits.ts` (`config.ts` `envInt` / `envStr`) |

## Upstreams and debugging

| Name | Default | What it does | Read in |
| --- | --- | --- | --- |
| `TMDB_API_BASE_URL` | `https://api.themoviedb.org/3` | TMDB API base (tests, proxies) | `config.ts` `tmdbApiBaseOverride()`, for `src/lib/tmdb.ts` |
| `TMDB_LOG_REQUESTS` | off | `1` logs every outbound TMDB call (path only) | `config.ts` `tmdbLogRequests()`, for `src/lib/tmdb.ts` |
| `TVLOG_JETSTREAM_HOSTS` | `wss://jetstream.us-east.bsky.network`, `wss://jetstream.us-west.bsky.network` | Comma-separated Jetstream hosts for the appview and the Friends socket | `config.ts` `jetstreamHosts()`, for `src/lib/appview/service.ts`, `src/lib/friends/server.ts` |
| `TVLOG_RELAY_URL` | `https://bsky.network` | Relay used to discover accounts with tvlog records | `config.ts` `relayUrl()`, for `src/lib/friends/server.ts` |
| `TVLOG_READER_LOG` | off | `1` logs which path (index or PDS) answered each read | `config.ts` `readerLog()`, for `src/lib/appview/readers.ts` |

## Tests and previews

| Name | Default | What it does | Read in |
| --- | --- | --- | --- |
| `ATP_TEST_HANDLE`, `ATP_TEST_APP_PASSWORD` | unset | The test account `/api/auth/test-login` signs in as (also enables "Load sample export"), when the debug routes are on. Preview and local `.env.local` only; never production | `src/lib/debugRoutes.ts` (also `scripts/import-trakt.ts`) |

## Set by Node or Next (not configuration)

| Name | What it is | Read in |
| --- | --- | --- |
| `NODE_ENV` | `production` under `next build` / `next start` / the container; `development` under `next dev`. Gates secure cookies, the service worker, the debug routes and the session-secret rule | `src/lib/env.ts` `isProduction()` (cookies; re-exported by `config.ts`, and the one accessor client code imports); `src/lib/sessionOptions.ts`, `src/lib/debugRoutes.ts`; inlined in `src/components/ServiceWorkerRegister.tsx` |
| `NEXT_PHASE` | `phase-production-build` during `next build` (the session-secret rule doesn't apply there) | `src/lib/sessionOptions.ts` |
| `NEXT_RUNTIME` | `nodejs` or `edge`; instrumentation starts the server subsystems on `nodejs` only | `src/instrumentation.ts` |
| `TVLOG_BUILD_ID` | Generated per `next build` in `next.config.ts` and inlined; can be preset to pin it | `next.config.ts`, `src/lib/offlineHeaders.ts`, `config.ts` `buildInfo()` |
| `TVLOG_COMMIT` | The commit a build was made from (short SHA), set in `next.config.ts` from `GIT_SHA` or `git rev-parse` and inlined; reported by `/api/healthz` (`build`) | `next.config.ts`, `config.ts` `buildInfo()` |
| `GIT_SHA` | Build arg / env at `next build`: the commit being built, for builds without `.git` (the Docker image: `--build-arg GIT_SHA=$(git rev-parse --short HEAD)`); "unknown" if unset there | `next.config.ts`, `infra/Dockerfile` |

The preview script (`.aviator/scripts/preview-setup.sh`) also exports `NEXT_PUBLIC_BASE_URL`, which nothing in `src/` reads.
