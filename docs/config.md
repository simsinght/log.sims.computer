# Configuration: environment variables

Every environment variable the app reads, from a grep of `src/` (and `next.config.ts`) for
`process.env`. `scripts/config-docs-check.ts` (part of `npm test`) fails when the code reads a
name this table doesn't list. Production sets the first five (`TVLOG_DATA_DIR` through
`infra/compose.yaml`, the rest in its `.env`; see [deploy](./deploy.md)), optionally
`TVLOG_METRICS_TOKEN`; everything else is an ops switch, a tuning knob or for tests.

"Off" switches accept `off` unless noted; anything else (or unset) means on.

## Required in production

| Name | Default | What it does | Read in |
| --- | --- | --- | --- |
| `SESSION_SECRET` | none: a production server refuses to start without it (32+ chars); `next dev` uses a dev constant | Seals the session cookie (iron-session) | `src/lib/sessionOptions.ts`, checked at startup in `src/instrumentation.ts` |
| `TMDB_API_KEY` | none (TMDB calls answer 503) | TMDB API key, server-side only | `src/lib/tmdb.ts`, `src/lib/import/tmdb.ts` |
| `TVLOG_HOSTS` | falls back to `BASE_URL`, then `http://localhost:3000` | Comma-separated public origins, primary first; each is its own OAuth client ([Hosts](./architecture.md#hosts)) | `src/config/hosts.ts` |
| `BASE_URL` | `http://localhost:3000` | The single origin, used only when `TVLOG_HOSTS` is unset (kept for rollback) | `src/config/hosts.ts` |
| `TVLOG_DATA_DIR` | unset: sign-ins in memory, appview and disk caches off | Directory for durable sign-ins (OAuth sessions, signing key, app-password tokens), the appview index, the TMDB disk cache, metrics history and Next's image cache (compose sets `/data`) | `src/lib/durableStore.ts` (`DATA_DIR_ENV`) |

## Feature and ops switches

| Name | Default | What it does | Read in |
| --- | --- | --- | --- |
| `TVLOG_APPVIEW` | on | `off` disables the appview (index, Jetstream, backfill); every read goes to the PDS | `src/lib/appview/service.ts` |
| `TVLOG_FRIENDS` | on (needs the appview) | `off` / `0` / `false` turns the home's Following row and People you know off: no network socket, no catch-ups, no Bluesky follows read for anyone, no "See who you know on tvlog?" | `src/lib/friends/feed.ts` |
| `TVLOG_LIST_COPY` | on | `off` holds the background one-time copy of Popfeed lists into `at.stim.tv.list` | `src/lib/appview/service.ts` |
| `TVLOG_OAUTH_INCLUDE` | off | `on` requests `include:at.stim.tv.authApp` instead of the explicit `repo:` scopes (falls back on `invalid_scope`) | `src/lib/atproto/scopes.ts` |
| `TVLOG_TMDB_CACHE` | on | `off` keeps the TMDB cache in memory only (no SQLite disk tier) | `src/lib/tmdb.ts` |
| `TVLOG_METRICS` | on | `off` stops the resource-metrics sampler | `src/lib/metrics/server.ts` |
| `TVLOG_METRICS_INTERVAL_S` | 300 | Metrics sampling interval in seconds (min 1) | `src/lib/metrics/server.ts` |
| `TVLOG_METRICS_TOKEN` | unset: only the owner's session can read `/api/metrics` | Bearer token for `/api/metrics` | `src/app/api/metrics/route.ts` |
| `SPACES_PDS_HOSTS` | none (adds to the built-in list) | Extra comma-separated PDS hostnames whose accounts keep their diary in a space when they have no settings record | `src/lib/atproto/spaces-hosts.ts` |
| `TVLOG_DEBUG_ROUTES` | off in a production build; always on under `next dev` | `on` serves `/api/auth/test-login`, `/api/debug/**` and the sample import in a production build. Only the Aviator preview sets it; never production | `src/lib/debugRoutes.ts` |

## Friends, guests and limits

| Name | Default | What it does | Read in |
| --- | --- | --- | --- |
| `TVLOG_OWNER_DID` | the owner's DID (`did:plc:gqorgf2irpe5vy6osekgc3be`) | Whose follows make someone a friend; who may read `/api/metrics` | `src/lib/tiers/limits.ts` |
| `TVLOG_FOLLOWS_API` | `https://public.api.bsky.app` | Where Bluesky follow lists are read: the owner's (the friend tier) and, only for viewers who opted in to Bluesky suggestions, theirs | `src/lib/tiers/limits.ts` |
| `TVLOG_FOLLOWS_REFRESH_MIN` | 60 | Minutes between refreshes of the **owner's** follow list (the friend tier only; a viewer's opted-in list uses a fixed 6 h, on visits) (min 1) | `src/lib/tiers/limits.ts` |
| `TVLOG_GUEST_CEILING` | 25 | How many guests (non-friends) may sign in | `src/lib/tiers/limits.ts` |
| `TVLOG_GUEST_TMDB_PER_MIN` | 30 | A guest's TMDB lookups per minute | `src/lib/tiers/limits.ts` |
| `TVLOG_GUEST_PROFILE_READS_PER_MIN` | 10 | A guest's reads of other people's PDSes per minute | `src/lib/tiers/limits.ts` |
| `TVLOG_GUEST_IMPORT_MAX_MB` | 25 | Largest Trakt zip a guest may upload | `src/lib/tiers/limits.ts` |
| `TVLOG_TEST_GUEST_DIDS` | the test account and two probe accounts | Comma-separated DIDs treated as guests that never take a guest place | `src/lib/tiers/limits.ts` |

## Upstreams and debugging

| Name | Default | What it does | Read in |
| --- | --- | --- | --- |
| `TMDB_API_BASE_URL` | `https://api.themoviedb.org/3` | TMDB API base (tests, proxies) | `src/lib/tmdb.ts` |
| `TMDB_LOG_REQUESTS` | off | `1` logs every outbound TMDB call (path only) | `src/lib/tmdb.ts` |
| `TVLOG_JETSTREAM_HOSTS` | `wss://jetstream.us-east.bsky.network`, `wss://jetstream.us-west.bsky.network` | Comma-separated Jetstream hosts for the appview and the Friends socket | `src/lib/appview/service.ts`, `src/lib/friends/server.ts` |
| `TVLOG_RELAY_URL` | `https://bsky.network` | Relay used to discover accounts with tvlog records | `src/lib/friends/server.ts` |
| `TVLOG_READER_LOG` | off | `1` logs which path (index or PDS) answered each read | `src/lib/appview/readers.ts` |

## Tests and previews

| Name | Default | What it does | Read in |
| --- | --- | --- | --- |
| `ATP_TEST_HANDLE`, `ATP_TEST_APP_PASSWORD` | unset | The test account `/api/auth/test-login` signs in as (also enables "Load sample export"), when the debug routes are on. Preview and local `.env.local` only; never production | `src/lib/debugRoutes.ts` (also `scripts/import-trakt.ts`) |

## Set by Node or Next (not configuration)

| Name | What it is | Read in |
| --- | --- | --- |
| `NODE_ENV` | `production` under `next build` / `next start` / the container; `development` under `next dev`. Gates secure cookies, the service worker, the debug routes and the session-secret rule | several |
| `NEXT_PHASE` | `phase-production-build` during `next build` (the session-secret rule doesn't apply there) | `src/lib/sessionOptions.ts` |
| `NEXT_RUNTIME` | `nodejs` or `edge`; instrumentation starts the server subsystems on `nodejs` only | `src/instrumentation.ts` |
| `TVLOG_BUILD_ID` | Generated per `next build` in `next.config.ts` and inlined; can be preset to pin it | `next.config.ts`, `src/lib/offlineHeaders.ts` |

The preview script (`.aviator/scripts/preview-setup.sh`) also exports `NEXT_PUBLIC_BASE_URL`, which nothing in `src/` reads.
