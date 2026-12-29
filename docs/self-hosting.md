# Self-hosting

You can run your own tvlog instance with your own TMDB key. Users' data still lives in their own atproto accounts, so an instance holds only sign-ins, an index and caches. This page describes what the code does today. Running it is not yet a polished path, and the [Not yet smooth](#not-yet-smooth) section lists what gets in the way.

```mermaid
flowchart LR
  U["Users' phones"] --> P["your reverse proxy<br/>(https, public name)"]
  P --> C["tvlog container<br/>port 3000"]
  C --> D[("data volume<br/>/data")]
  C --> T[("TMDB<br/>your API key")]
  C --> N["atproto network<br/>(PDSes, Jetstream, Bluesky AppView)"]
```

## What you need

- **A public https origin.** atproto OAuth servers fetch tvlog's client metadata from `https://<your host>/api/auth/client-metadata.json`, so the instance must be reachable from the internet under a real name with a valid certificate. There is no loopback (`http://localhost`) OAuth client: on a laptop you can only use password sign-in (below).
- **A TMDB API key** (free, from [themoviedb.org](https://www.themoviedb.org/settings/api)). Without one the app starts, but every TMDB call answers 503 and there is nothing to show.
- **Node 22.20 or newer**, or Docker. The image is built on `node:22-slim`. Node before 22.20 can't bind the numbered SQL parameters the index uses. The import needs the `unzip` binary (the image installs it).
- **A persistent directory** for `TVLOG_DATA_DIR`.

## Environment

Put these in a `.env` file next to the compose file (mode 600). Every other variable has a working default; the full list is [config.md](./config.md).

| Variable | What to set |
| --- | --- |
| `TMDB_API_KEY` | your TMDB key |
| `SESSION_SECRET` | 32 or more random characters. A production server refuses to start without it. |
| `TVLOG_HOSTS` | your public origin, e.g. `https://tv.example.com`. Several origins may be listed, comma-separated, primary first; each one is its own OAuth client. |
| `TVLOG_DATA_DIR` | `/data` in the container (compose sets it) |
| `TVLOG_OWNER_DID` | **your own DID** (see below) |
| `TVLOG_METRICS_TOKEN` | optional, 16+ characters, to read `/api/metrics` with a bearer token |

### `TVLOG_OWNER_DID`

The owner is the account the instance treats as its operator. The code uses it in three places:

- The owner is always a **friend** (the unthrottled tier), and the accounts the owner follows **on Bluesky** are friends too. Everyone else is a **guest**: TMDB lookups limited per minute, imports queued and slower, and at most `TVLOG_GUEST_CEILING` (25) guests may sign in. See [auth](./auth.md#friends-and-guests).
- The owner's signed-in session may read `/api/metrics`.

It **defaults to the original owner's DID** (`src/lib/tiers/limits.ts`). If you don't set it, your instance gives that person friend status and metrics access, and uses that person's Bluesky follows as your friend list. Set it to your own DID. `TVLOG_TEST_GUEST_DIDS` likewise defaults to the original owner's test accounts; they only bypass the guest ceiling, so leaving them is harmless, but you can set it to an empty string or your own list.

## Docker

The repository's `infra/compose.yaml` names a private registry image and has no `build:` section, so build the image yourself and point compose at it. In generic form:

```sh
docker build -f infra/Dockerfile --build-arg GIT_SHA=$(git rev-parse --short HEAD) -t tvlog:local .
```

```yaml
services:
  tvlog:
    image: tvlog:local
    env_file: .env
    environment:
      TVLOG_DATA_DIR: /data
    volumes:
      - tvlog-data:/data
    ports:
      - "3000:3000"
    restart: unless-stopped
volumes:
  tvlog-data:
```

The image runs the Next standalone server as the non-root `node` user (uid 1000) on port 3000. It creates `/data` owned by `node` with mode 0700, and Docker copies that ownership into a new named volume. A bind mount works too, but create the host directory first and `chown 1000:1000` / `chmod 700` it, or the app can't write it. `GIT_SHA` is only reported by `/api/healthz` (`build.commit`); without it the build says "unknown".

Put a reverse proxy in front that terminates TLS and passes the original `Host` (or `X-Forwarded-Host`). A request whose host isn't in `TVLOG_HOSTS` is answered as the primary host, so a proxy that rewrites the host shows up as sign-ins bouncing to the primary. Trakt uploads can be tens of MB; raise the proxy's body-size limit if `/api/import` answers 413.

Updating is: build a new image, then `docker compose up -d`. Sign-ins, the index and the caches survive as long as the volume does.

## The data directory

Everything the server keeps is under `TVLOG_DATA_DIR`, created with mode 0700; JSON and SQLite files are written 0600. It holds credentials, so keep it private and out of unencrypted backups.

| File | What it is | Safe to delete? |
| --- | --- | --- |
| `oauth-sessions.json` | OAuth refresh tokens and DPoP keys | signs everyone out |
| `oauth-signing-key.json` | the OAuth client's private signing key, generated on first use | signs everyone out |
| `password-sessions.json` | app-password sessions (testing and the CLI importer) | signs those out |
| `appview.sqlite` (+ `-wal`, `-shm`) | the index of signed-in accounts' records, private notes included | yes, rebuilt from the PDSes |
| `import-jobs.sqlite` | running imports: a normalised, gzipped copy of each export and its progress | drops running imports |
| `import-jobs.json` | markers left by imports that a build from before durable imports was running | yes |
| `accounts-seen.json` | DIDs of accounts that signed in (the guest ceiling counts them) | resets the ceiling count |
| `friends-cache.json` | the owner's Bluesky follows, as DIDs | yes, re-read |
| `friends.json` | optional hand-written allow/deny list for the friend tier | your overrides |
| `tmdb-cache.sqlite` | TMDB responses (no user data, at most 50 MB) | yes |
| `show-links.sqlite` | cached Wikipedia links per show | yes |
| `logo-tones.json` | each measured title logo's tone (light / dark), by TMDB file path | yes, measured again |
| `show-backdrops.json` | the backdrop picker's answer per show and poster (which TMDB backdrop the hero shows, its score, the pick version), by TMDB ids and file paths | yes, measured again (first views show TMDB's default until then) |
| `season-backdrops.json` | the season art answer per season and air window (the season's own backdrop path, or none) | yes, measured again |
| `metrics.sqlite` | resource-metrics history (counts and sizes only) | yes |
| `og-cache/` | drawn link-preview cards | yes |
| `image-cache/` | Next's optimized posters (in the container, `.next/cache/images` links here; at most 512 MB) | yes |

The JSON files are rewritten whole after a change, atomically (temp file, fsync, rename) and asynchronously: a change is written on the next turn of the event loop, at most one write per file at a time with the file's latest state, so a burst of changes is one write and no request waits on the disk (`writeFileSoon` in `src/lib/durableStore.ts`). A SIGTERM (`docker stop`, a redeploy) writes everything pending at once, and every change after it synchronously; a process exit writes what is still pending. Only a hard kill (SIGKILL, out of memory, power loss) in the few milliseconds between a change and its write loses that change; the file is then the version before it, never a torn one. For an OAuth token refresh that means that account signs in again. The signing key is written synchronously before it is used. Checks: `node scripts/durable-store-check.ts`.

Without `TVLOG_DATA_DIR` everything is in memory: a restart signs everyone out (the signing key is regenerated), and the index and disk caches are off. `/api/healthz` reports `"sessions": "durable"` or `"memory"`.

## Checking it runs

- `GET /api/healthz` answers JSON with `ok`, `sessions`, `appview`, `tmdbCache`, `tiers`, `resources`, `friends`, `friendsNotes`, `hosts` (a count) and `build`. All of it is counts and states, nothing about users.
- `curl https://<host>/api/auth/client-metadata.json` should show `client_id` and `redirect_uris` on your host.
- The container has no Docker healthcheck; point your own at `/api/healthz` if you want one.

## Running it locally

`npm ci`, then `npm run dev` with a `.env.local` holding at least `TMDB_API_KEY`. Under `next dev` password sign-in is always on (`/?password`), since OAuth needs a public origin. In a production build, password sign-in needs `TVLOG_PASSWORD_SIGNIN_KEY` and the key presented by the request; see [auth](./auth.md#who-signs-in-and-how). Password sign-in uses an app password and can't reach atproto spaces, so private and friends-only notes and lists are unavailable with it.

## Not yet smooth

- **The owner DID default.** Forgetting `TVLOG_OWNER_DID` silently hands the original owner friend status and metrics access on your instance and uses their follows as your friend list. There is no warning at startup.
- **The compose file names a private registry** and has no `build:` step; there is no published image.
- **Lexicons are published by the original owner.** Every record type is `at.stim.tv.*`. Sign-in through the spaces client asks for `include:at.stim.tv.permissions`, which the user's authorization server resolves through DNS (`_lexicon.tv.stim.at`) to schema records the original owner publishes. If that resolution ever fails, the sign-in falls back to the plain client, which has no access to spaces (no private or friends-only notes and lists). You can't publish your own copy under the same names.
- **No private-network servers.** Every fetch to a server chosen by a user (PDS, DID document, authorization server) goes through an SSRF guard (`src/lib/net/safeFetch.ts`): https on port 443 to public addresses only, with names like `.local`, `.lan`, `.home`, `.internal` and `.ts.net` refused. A PDS on your LAN or tailnet can't be used to sign in.
- **Fixed upstreams.** Handles resolve through `bsky.social`; profiles and follow lists come from `public.api.bsky.app`; the live index listens to Bluesky's Jetstream hosts (`TVLOG_JETSTREAM_HOSTS` overrides) and discovers accounts through `bsky.network` (`TVLOG_RELAY_URL` overrides).
- **A built-in spaces host list** (`src/lib/atproto/spaces-hosts.ts`) names the original owner's PDS and Bluesky's alpha sandbox: an account there without a settings record is treated as keeping its whole diary in a space. `SPACES_PDS_HOSTS` can add hosts but not remove these. It only matters for accounts on those hosts.
- **Sign-up providers** in the "Create an account" sheet are a fixed list in code (`src/lib/signupProviders.ts`).
- **Single process.** OAuth login state, rate-limit buckets and the hot caches are per process; run one instance per data directory. See [decisions](./decisions.md#one-process).
- **Cosmetic leftovers.** The session cookie is named `log_sims_session` and the OAuth key id `log-sims-oauth`, from the project's first name.
