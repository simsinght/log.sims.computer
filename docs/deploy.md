# Deploy: tvlog on nimbus

Every environment variable the app reads: [config.md](./config.md).

How the production instance runs. Network path: **Cloudflare (proxied DNS for
`tvlog.sims.computer`, `tv.stim.at`, `tvlog.stim.at`) → apartment public IP →
router → nimbus → DSM routing → container on port 3000**. One container
serves all three domains (`docs/architecture.md` → Hosts).

## The pieces

- **Image**: built from `infra/Dockerfile` (multi-stage, Next standalone
  output, `unzip` installed for the import flow, runs as the non-root `node`
  user, serves on 3000). Build for the NAS from a Mac:
  `docker buildx build --platform linux/amd64 -f infra/Dockerfile --build-arg GIT_SHA=$(git rev-parse --short HEAD) -t registry.sims.computer/tvlog:latest .` (the `GIT_SHA` build arg is the commit `/api/healthz` reports as the running build; without it it says "unknown")
- **Delivery**: push to `registry.sims.computer` (a registry container on
  nimbus) and `docker compose pull` on the NAS — or, registry-free,
  `docker save … | gzip` → scp → `sudo docker load`.
- **Runtime**: `infra/compose.yaml` as a **Container Manager Project** on
  nimbus, rooted at `~/tvlog/` next to a `.env` (chmod 600) holding:
  `TVLOG_HOSTS=https://tvlog.sims.computer,https://tv.stim.at,https://tvlog.stim.at`,
  `BASE_URL=https://tvlog.sims.computer`, `SESSION_SECRET`, `TMDB_API_KEY`
  (and optionally `TVLOG_METRICS_TOKEN` for `/api/metrics`).
  `TVLOG_HOSTS` lists every public origin, **primary first**: stored
  sign-ins from before multi-host belong to the primary, and an unknown host
  is answered as it, so `tvlog.sims.computer` must stay first. Unset, it
  falls back to `BASE_URL` (single host, the old behaviour); `BASE_URL` is
  otherwise unused and can stay for rollback.
  `SESSION_SECRET` (32+ chars) must be set: without it (or with a shorter
  one) the server refuses to start — the log says
  `[startup] FATAL: SESSION_SECRET …` and the container exits, so
  `restart: unless-stopped` shows it restarting. Only `next dev` and the
  offline checks fall back to a dev constant (it is in the public source).
  The image build doesn't need it.
- **Durable sign-ins**: compose sets `TVLOG_DATA_DIR=/data` and mounts the
  named volume `tvlog-data` there. The image creates `/data` owned by `node`
  (uid 1000), mode 0700, and Docker seeds a new named volume with that
  ownership. A bind mount works too, but the host directory must be created
  first and `chown 1000:1000` / `chmod 700` (Docker creates a missing one as
  root, which the app can't write). The volume holds credentials — OAuth
  refresh tokens + DPoP keys (`oauth-sessions.json`), the OAuth client's
  signing key (`oauth-signing-key.json`), app-password tokens
  (`password-sessions.json`) — and the appview index (`appview.sqlite` +
  `-wal`/`-shm`: signed-in users' records, private diary notes included;
  disposable, rebuilt from the PDS if deleted), running imports
  (`import-jobs.sqlite`: each confirmed import's normalised export and
  progress until it finishes, so a deploy doesn't stop it: see
  `docs/architecture.md` → Durable imports; deleting it drops running
  imports, whose owners then re-upload), plus disposable files with
  no user data: TMDB API responses (`tmdb-cache.sqlite`, ≤ 50 MB), the resource-metrics history
  (`metrics.sqlite`, counts and sizes only, a few MB) and Next's
  optimized images (`image-cache/`, ≤ 512 MB, created at container start) — so keep it private and out of
  any shared or backed-up-in-the-clear folder. `GET /api/healthz` answers
  `"sessions": "durable"` when it is in use, `"memory"` when not (unset or
  unwritable; the log then says why).
  **Never set `ATP_TEST_*` or `TVLOG_DEBUG_ROUTES` in production.**
  `/api/auth/test-login`, `/api/debug/**` and the settings "Load sample
  export" button answer 404 in a production build unless
  `TVLOG_DEBUG_ROUTES=on` (the Aviator preview script sets it); test-login
  and the sample import also need the `ATP_TEST_*` credentials. Password
  sign-in (`/api/auth/password-login`) is off in production too; for live
  tests with the test or probe accounts, set `TVLOG_PASSWORD_SIGNIN_KEY` (a
  random 32+ character secret, in the project's `.env` only) and use
  `/?password=<key>` (or the old `/login?password=<key>`). Leave it unset otherwise.
  `restart: unless-stopped` gives start-on-boot; no Task Scheduler needed.
- **Ingress on the NAS**: either a Web Station web portal bound to the
  Container Manager project (hostname `tvlog.sims.computer` → container 3000),
  or a DSM reverse-proxy rule (`tvlog.sims.computer` → `http://localhost:3000`)
  — same pattern as `registry.sims.computer`. Two-minute GUI swap between them.

## Adding a domain

1. **DNS**: a proxied Cloudflare record for the name (same target as
   `tvlog.sims.computer`).
2. **Proxy + certificate**: a DSM reverse-proxy rule / web portal for the
   name → `http://localhost:3000`, with a certificate covering it (or
   Cloudflare's edge cert in front). The proxy must pass the original host
   (`Host` or `X-Forwarded-Host`); a request whose host isn't listed is
   answered as the primary, so a misconfigured proxy shows up as sign-in
   bouncing to `tvlog.sims.computer`.
3. **Env**: append the origin to `TVLOG_HOSTS` and recreate the container.
   Check: `curl https://<name>/api/auth/client-metadata.json` shows a
   `client_id` and `redirect_uris` on `<name>`, and `/api/healthz` reports
   the new `hosts` count.
4. **Each domain is a separate OAuth client**: users approve tvlog once per
   domain they sign in on, and a sign-in on one domain doesn't sign them in
   on another (cookies are per host). Their data is the same everywhere.
   Installed PWAs are per domain too.
5. **Removing a domain** later signs out (at their next token refresh) the
   people whose newest sign-in was made through it.

## Updating the app

1. Build + tag from the desired commit (`:latest` plus the short sha).
2. Deliver (push+pull, or save/scp/load).
3. `sudo docker compose up -d` in `~/tvlog` (recreates on new image).

Sign-ins survive restarts and redeploys as long as the `tvlog-data` volume
does (the session cookie lasts 400 days). Without `TVLOG_DATA_DIR` every
restart signs everyone out: the OAuth sessions are in memory and the signing
key is regenerated. In-flight logins (the OAuth state, ~minutes) are in memory
either way. With the volume, TMDB responses and optimized images survive a
redeploy too, so a new container starts warm (`docs/architecture.md` → TMDB
cache). Losing the volume just means signing in again.

## Release notes that need an order

**Own lists (December 2026, branch `own-lists`).** The shelves and lists move
from Popfeed's records to `at.stim.tv.list` / `.listItem`
(`docs/lexicons.md` §11). Order:

1. Publish the lexicons first: `scripts/publish-lexicons.mjs` (new:
   `at.stim.tv.list`, `.listItem`, and the permission set
   `at.stim.tv.authApp`; the rest print `unchanged`).
2. Deploy with `TVLOG_OAUTH_INCLUDE` unset (explicit `repo:at.stim.tv.*`
   scopes). On start the appview migrates its database to schema v7 (drops the
   indexed Popfeed rows; accounts re-read on their next request).
3. Signed-in users with the old scope see "tvlog was updated: sign in again";
   their pages keep working meanwhile. Each account's lists are copied once
   (background, or before its first list write). `TVLOG_LIST_COPY=off` holds
   the background copy if something looks wrong; nothing is ever written to
   or deleted from the Popfeed collections.
4. Optional, after a real sign-in test against bsky.social with
   `include:at.stim.tv.authApp`: set `TVLOG_OAUTH_INCLUDE=on` and recreate the
   container (one "tvlog" consent entry instead of five rows; refused
   includes fall back to the explicit scopes).

## Gotchas learned the hard way

- Plain `ssh nimbus` gets a non-login PATH **without** `/usr/local/bin` —
  Container Manager's `docker` lives there and looks "not installed" if you
  forget. The ssh user also can't reach the docker socket; daemon operations
  need interactive `sudo`.
- DSM's sshd has SFTP disabled: every file copy must be `scp -O`.
- Synology nginx layers can ship a small `client_max_body_size` — if Trakt
  zip uploads to `/api/import` return 413, raise the body-size limit on the
  portal/reverse-proxy rule, not in the app.
- The import flow shells out to `unzip -p` at runtime — any new image recipe
  must keep `unzip` installed.

**Cloudflare and signed-out pages.** Signed-out preview pages (shows, profiles, public notes) are `Cache-Control: no-store`, the same as the signed-in pages at those URLs, so no cache (Cloudflare, a browser, the service worker's fetch) keeps either. They were briefly `public, s-maxage=60, stale-while-revalidate=300`, which was unsafe without a Cloudflare rule: Chromium handed the signed-out copy back after sign-in (stale-while-revalidate through the service worker), Next replaces a middleware `Vary: Cookie` with its own Vary on app pages, Cloudflare ignores `Vary: Cookie` anyway, and Cloudflare caches any path ending in a static file extension (a handle such as `name.zip`) by default. Repeat signed-out renders are bounded by the per-address limit (`src/lib/signedOutLimit.ts`). Caching them at the edge would need a Cache Rule that bypasses when the `log_sims_session` cookie is present, plus headers only Cloudflare reads.

