# Sign-in, sessions and tiers

People sign in with atproto OAuth; tvlog asks only for its own record types. The session cookie names the account and the tokens stay on the server. Who you are decides one more thing, the **tier**: friends of the owner get the app unthrottled, everyone else is a guest with limits on the expensive parts.

```mermaid
sequenceDiagram
  participant B as Browser
  participant T as tvlog
  participant AS as User's authorization server
  B->>T: GET /api/auth/login?handle=...
  Note over T: resolve handle to DID and PDS, check the guest ceiling
  T->>AS: pushed authorization request (scopes: at.stim.tv.* only)
  T-->>B: redirect to the consent screen
  B->>AS: approve
  AS-->>B: redirect to /api/auth/callback?code=...
  B->>T: GET /api/auth/callback
  T->>AS: exchange the code (DPoP, signed client assertion)
  Note over T: store tokens in oauth-sessions.json, seal the DID in the cookie
  T-->>B: redirect back to the page (a first sign-in then sees /welcome)
```


## Who signs in, and how

People sign in with OAuth only (a confidential client, with DPoP): a handle, DID or PDS URL on `/login`, or **Create an account** with a provider ([below](#create-an-account)). The handle field (`HandleTypeahead`, in `src/app/login/LoginForm.tsx`) says plainly that any atproto account works, not just Bluesky. A muted "@" sits inside its left edge (decorative: a typed or pasted leading "@" is dropped from the value, and `/api/auth/login` drops one too, `src/lib/signInIdentifier.ts`, since the identity resolver refuses it). The placeholder reads "you.bsky.social or your.domain", the first handle changing every 3 s, with a short fade, through `you.blacksky.app` and `you.eurosky.social` (`src/app/login/HandlePlaceholder.tsx`; the "Create an account" providers, in their order): drawn over the empty field, it starts on bsky.social (the server render and the first paint agree) and holds still while the field has focus, while the tab is hidden and under reduced motion. A small (i) inside the right edge opens a note under the field (`src/app/login/AccountsInfo.tsx`): the providers' own marks in a row (`ProviderIcon`, as in the sheet, decorative), then "Bluesky, Blacksky, Eurosky or any atmosphere app. / Like you.bsky.social or your own domain." It is placed by CSS, absolute to the field, over what follows, so nothing moves; a tap on it keeps the field's focus; it closes on a second tap, a tap elsewhere or Escape; the field is `aria-describedby` it. Checks: `scripts/signin-field-check.ts`. Password sessions exist for testing and the importer, never for people: `/api/auth/test-login` and `/api/debug/**` are gated (`src/lib/debugRoutes.ts`): on under `next dev`; in a production build only with `TVLOG_DEBUG_ROUTES=on`, which `.aviator/scripts/preview-setup.sh` sets; otherwise 404. test-login also needs the `ATP_TEST_*` secrets (preview only). `POST /api/auth/password-login` and the password form (`/login?password`) follow the same gate, plus one production-only way in for live tests: `TVLOG_PASSWORD_SIGNIN_KEY` set on the server and presented by the request (`/login?password=<key>`, or the `X-Tvlog-Password-Key` header); otherwise the route answers 404 and `/login` has no password field (`passwordSignInAllowed`; checks: `scripts/password-signin-check.ts`). Password sessions created before this change keep working until they end; none can be started without the gate.

## OAuth scopes

The scope strings are in `src/lib/atproto/scopes.ts`. Neither OAuth client asks for `transition:generic`, so the consent screen lists only tvlog's data, never the user's Bluesky profile, posts, follows or preferences. Both ask only for `repo:` on the eleven public-repo collections the app writes, all its own (`PUBLIC_REPO_COLLECTIONS`: `at.stim.tv.log`, `.settings`, `.favorite`, `.favoriteSeason`, `.favoriteEpisode`, `.list`, `.listItem`, `.follow`, `.like`, `.reply`, `.rating`); the spaces client adds `include:at.stim.tv.permissions`. Every sign-in now uses the spaces client (the full grant, notes permissions included) and falls back to the default client where an authorization server refuses it ([spaces-oauth-scopes](./plans/spaces-oauth-scopes.md#update-december-2026-the-full-grant-up-front)). With `TVLOG_OAUTH_INCLUDE=on` they collapse into one `include:at.stim.tv.authApp` (falling back to the explicit scopes on `invalid_scope`). A session granted an older scope that can't write the lists is asked to sign in again (`ReauthPrompt`, [lexicons §11](./lexicons.md#11-own-lists-december-2026)); one that can't write follows is asked only when it taps Follow ([lexicons §12](./lexicons.md#12-follows-december-2026)), and one that can't write likes only when it taps a note's heart ([lexicons §17](./lexicons.md#17-likes-on-notes-december-2026)).

## Sign-in state

The iron-session cookie (400 days) names the DID; the tokens behind it live server-side — OAuth sessions and the client signing key, plus the latest rotated app-password tokens — in JSON files under `TVLOG_DATA_DIR` (`src/lib/durableStore.ts`), so a restart doesn't sign anyone out. Unset (dev), they are in memory. The device remembers accounts in `localStorage` (`tvlog.rememberedAccounts`) for one-tap "Continue as" on the sign-in screen. **The sign-in screen is `/` when signed out** (so an icon saved to the home screen from it launches the app's home); `/login` is an alias the middleware redirects (signed out: `/` with the same query; signed in: its `next`, or `/`), protected pages send a signed-out visitor to `/?next=<page>`, and signed in `/?next=<page>` goes to that page. A failed restore of an OAuth session is classified (`src/lib/atproto/restoreErrors.ts`): only a session that is gone (refresh refused, revoked, deleted, unusable) clears the cookie and leads to the sign-in screen; a passing failure (the account's server unreachable, slow, 5xx) keeps the cookie, and `/api/auth/expired` answers a plain "try again" page (503) while `withAuth` routes answer 503. Each failure and each cleared cookie is counted by class (`auth.*` in `/api/metrics`; checks: `scripts/session-restore-check.ts`). A failed OAuth step (authorize, callback, restore) is logged as a fixed reason and status only (`src/lib/atproto/oauthErrorReason.ts`: `identity-resolution`, `metadata`, `oauth-response:invalid_scope`, `callback:access_denied`, …), never the error's message or `error_description`, which name the handle, PDS, issuer or DID (checks: `scripts/auth-login-check.ts`).

## Create an account

tvlog hosts no accounts. `/login`'s quiet **Create an account** opens a bottom sheet (`src/components/SignupSheet.tsx`) listing account providers from one data module, `src/lib/signupProviders.ts` (name, host, a short blurb with its source (the provider's own words, except Bluesky's, which is tvlog's description), the provider's mark, a file in `public/signup-providers/`, and its own sign-up page): Bluesky first and preselected, then Blacksky and Eurosky. **Continue** goes to `GET /api/auth/signup?provider=<id>`, which starts the ordinary OAuth flow against that provider's server instead of a handle, with `prompt=create` (OpenID Connect Prompt Create, implemented by the reference atproto authorization server), so the provider opens its sign-up step (`…/oauth/authorize?client_id=…&request_uri=…#step=sign-up`). Finishing there returns through `/api/auth/callback` like any sign-in; a first sign-in lands in `/welcome`.

```mermaid
flowchart LR
  S["Create an account<br/>(pick a provider)"] --> R["/api/auth/signup<br/>prompt=create"]
  R --> P["provider's<br/>sign-up page"]
  P -->|"new account,<br/>consent"| CB["/api/auth/callback<br/>then /welcome"]
```

- **Same flow, nothing relaxed.** The route takes a provider **id**, never a host, so it can only start a flow against a listed server; from there it is `authorizeWithFallback` as for a sign-in: the SSRF guard, metadata/issuer resolution and the callback's issuer check are the SDK's, unchanged. The default client and its scopes (a new account has no settings record and none of these hosts is a spaces host, which is what `/api/auth/login` picks for it too); private and friends-only notes are offered later through the usual re-authorization.
- **Guest ceiling first.** A brand-new account is always a new guest, so the route checks `acceptingNewGuests()` before sending anyone away and answers `/login?error=closed` when no place is left (the callback still decides).
- **Failure** (provider down, request refused, unknown id): back to `/login?signup=<id>`, which reopens the sheet on that provider with a line linking its own sign-up page: create the account there, then come back and sign in.
- **Adding a provider**: its `/.well-known/oauth-authorization-server` must list `create` in `prompt_values_supported`, and a pushed authorization request with `prompt=create` and tvlog's scopes must be accepted; take the blurb from what the provider says about itself (site description or official account bio), trimmed, not reworded (or mark it as tvlog's own wording), and its mark from its own site or brand assets, unaltered. Blacksky (`blacksky.app`, its own server software) lists `create` but opens on its welcome screen ("Create a new account" / "Sign in") rather than straight on sign-up: one more tap.
- Checks: `node scripts/signup-providers-check.ts` (the data, the lookups, and the pushed request the real OAuth client builds for each provider against a fake server: `prompt=create`, the scope, no `login_hint`, the provider's own authorize URL). The return leg for a brand-new account has not been exercised end to end (it would mean creating a real account).

## Hosts

One process answers on several public origins, listed in `TVLOG_HOSTS` (comma-separated origins or bare hostnames, primary first; unset it falls back to `BASE_URL`, so a single-host deploy is unchanged). `src/config/hosts.ts` parses the list and resolves a request's origin: `X-Forwarded-Host`, then `Host`, each matched (lower-cased, trailing dot and default port dropped) against the list; anything else — an unknown, spoofed or IP host — is answered as the primary. A header value is never echoed into a URL: it only selects a configured origin. `requestOrigin()` (`src/lib/requestOrigin.ts`) is the request-scoped helper for route handlers and server components; the middleware calls `originForHeaders` directly.

```mermaid
flowchart LR
  REQ["request on host X<br/>(checked against TVLOG_HOSTS)"] --> CL["X's OAuth client<br/>(state remembers X)"]
  CL --> CB["callback exchanges<br/>the code with X's client"]
  CB --> SS["session stamped with X;<br/>refresh on any host uses it"]
```

**OAuth: one client per (origin, tag).** A web client's `client_id` is its metadata URL and its redirect URI must be on that origin, so each host publishes its own `/api/auth/client-metadata.json` and `/api/auth/spaces-client-metadata.json` (`client_id`, `client_uri`, `redirect_uris`, `jwks_uri` on that host; scopes identical; one shared signing key, so the jwks are the same everywhere). `getOAuthClient(tag, origin)` keeps one `NodeOAuthClient` per pair; all of them share one state map and one session map (`oauth-store.ts`), and the SDK's refresh lock is process-wide and keyed by DID.

- **Sign-in** on host X authorizes with X's client (`authorizeWithFallback(tag, input, X)`); the upgrade to the spaces client does the same.
- **State**: each client's wrapped state store records `nonce → { origin, tag }`; the callback resolves it single-use (`resolveCallbackClient`). An unknown nonce falls back to the callback's own host and the default client; a bare-tag entry (older format) is the primary host.
- **Sessions**: there is still ONE stored OAuth session per DID (the newest grant wins). Each client's session-store wrapper stamps the record with `tvlogClient: { origin, tag }` on every write (sign-in and refresh); the SDK ignores the extra field. `getAuthedAgent` and sign-out restore with the stamped client (`getSessionOAuthClient`), whatever host the request came in on and whatever tag the cookie remembers: a cookie on host A whose account's newest grant was made through host B (or B's spaces client) keeps working, because refresh happens server-side with the client the tokens were issued to. A record without a stamp (everything from before multi-host) is the primary host with the cookie's `oauthClient` tag — exactly the client that restored it before, so nobody is signed out by the change.
- **Consent per host**: the authorization server sees three apps, so a user approves tvlog once per domain they sign in on.
- **Removing a host** from `TVLOG_HOSTS` stops serving its metadata; sessions stamped with it still restore with its client, but their next refresh fails once the authorization server can no longer fetch that metadata, and those users sign in again.

**Everything else per host.** Cookies are host-only (no `Domain`), so a sign-in on one domain doesn't carry to another. Redirects from the auth routes and the middleware's sign-in redirect use the request's configured origin. The manifest's `id`, `start_url` and `scope` are relative, so each domain installs as its own PWA; the service worker is scoped to its own origin. `/install` names the host being viewed. The share button uses `window.location.origin`. **Records never vary by host**: nothing writes an origin into a record or lexicon. `/api/healthz` reports `hosts` (how many are configured). Checks: `node scripts/hosts-check.ts`.

## Friends and guests

Anyone with an atproto account can sign in. **Friends** get everything; **guests** (everyone else) get the same app with the expensive parts throttled, so a link going around can't swamp the server or the shared TMDB key.

```mermaid
flowchart LR
  DID["signed-in DID"] --> T{"tier<br/>(src/lib/tiers)"}
  F[("friends-cache.json<br/>owner's Bluesky follows")] --> T
  O[("friends.json<br/>allow / deny")] --> T
  T -->|friend| FULL["everything, unthrottled"]
  T -->|guest| G["TMDB lookups 30/min · imports queued + slow<br/>· new guests capped at 200"]
```

Not to be confused with the home's Activity row or "Friends" (mutual follows) on tvlog: this **friend tier** is only about load, and is the one place tvlog still uses a Bluesky follow list without asking, the **owner's** (never a viewer's).

**Who is a friend.** The owner (`TVLOG_OWNER_DID`; it defaults to the original owner's DID, so another instance must set it: [self-hosting](./self-hosting.md#tvlog_owner_did)) always; then `friends.json` (`deny` beats `allow`); then the accounts the owner follows on Bluesky. The follow list is read from the public, unauthenticated `app.bsky.graph.getFollows` (paginated) and cached as DIDs only in `friends-cache.json`; it is refreshed hourly in the background, and early when an account that isn't a friend signs in (at most once per 5 minutes, waiting at most 4 s). It is used for nothing but the tier: never shown, never stored beyond the DIDs. It fails safe: a failed refresh keeps the cached list, a half-read list is discarded, and with no list at all everyone but the owner and `allow` is a guest. The tier is computed from the DID on each check (a Set lookup), never stored in the session, so someone the owner follows gets friend treatment on the next request after the refresh, without signing in again.

**What guests get, and where it is enforced.** All numbers are in `src/lib/tiers/limits.ts`.

| Limit | Default | Where |
|---|---|---|
| New guests | 200 guests that have signed in (`accounts-seen.json`, DIDs + first-seen time; seeded from the appview's accounts on first run); past it a new guest sees "tvlog isn't open to new accounts yet". Friends and returning guests are never refused. The test accounts (`TEST_GUEST_DIDS` in `src/lib/tiers/limits.ts`: the test account and two probe accounts) are guests in every other way, so guest behaviour can be tested with them, but hold no place and are let in when the places are full. | Early in `/api/auth/login` (when the identifier resolves to a DID, before the consent screen); authoritatively in `/api/auth/callback` (the fresh grant is revoked) and in app-password sign-in |
| TMDB lookups | 30 per minute per guest (token bucket, in memory, refilled on restart). Only requests that would reach TMDB count: cache hits, joining a fetch already in flight and background refreshes are free. The home's Discover list (`getTrendingTv`, one list for every viewer) is fetched with `shared: true` and never asks the bucket. Every surface counts (search, show/season/episode/movie/person pages, and the home/history pages' lookups). A refused lookup serves an old cached copy when there is one; otherwise the API answers 429 "Slow down a little, try again in a minute." and pages show that line instead of a 404. A refusal never opens the TMDB circuit for anyone else. | The TMDB cache's `admit` hook (`src/lib/tmdbCache/cache.ts`) and `search()` in `src/lib/tmdb.ts` |
| Imports | One guest import at a time across the server; the rest wait as "queued" (Settings shows how many are ahead). A guest's import fetches TMDB one at a time with 250 ms pauses, pauses 2 s between diary batches and 100 ms after each show write; uploads over 25 MB are refused. Friends' imports start at once at full pace and never wait behind a guest's. | `src/lib/import/job.ts` + `src/lib/tiers/importQueue.ts` |
| Other people's profiles | 10 per minute per guest (`TVLOG_GUEST_PROFILE_READS_PER_MIN`, token bucket, in memory) for a `/profile/<handle>` view that has to read that person's PDS (an account the index doesn't hold, not cached in the last minute). Index answers and cached views are free. Refused: the page says "Slow down a little, try again in a minute." The TMDB lookups for that person's shows are ordinary lookups, so they spend the guest's own allowance (above), never the `shared` one. | `src/lib/social/person.ts` → `takeGuestProfileRead` (`src/lib/tiers/server.ts`) |
| Logging | No limit. | — |

**Restarts.** Imports, running or queued, are durable ([Durable imports](./imports.md#durable-imports)): after a restart a guest's import queues again for the guest slot, with its tier and pace. The lookup buckets reset on restart; the follow-list cache, `friends.json` and the signed-in set are files and survive.

**Editing `friends.json`.** No UI on purpose. It lives in the data volume next to the other state (`/data/friends.json` inside the container, in the `tvlog-data` volume). Easiest is to write it through the container, so it is owned by the app's user:

```sh
docker compose exec -T tvlog sh -c 'cat > /data/friends.json' <<'JSON'
{ "allow": ["did:plc:…", "friend.bsky.social"], "deny": ["did:plc:…"] }
JSON
```

Entries are DIDs or handles. Changes are picked up within 15 s, no restart. A handle is resolved to its DID through the same public API (re-resolved hourly); until it resolves, an `allow` handle grants nothing, and a `deny` handle also matches the signed-in handle. DIDs are the safer choice. A file that isn't valid JSON is left alone and the previous overrides stay in force (logged as `friends.json could not be read`); deleting the file drops all overrides. A file the app's user can't read counts as invalid.

**Environment.** Defaults are the production values; nothing needs to be set. A variable only reaches the container if it is in the compose project's `.env` (its `env_file`) or its `environment:` block.

| Variable | Default |
|---|---|
| `TVLOG_OWNER_DID` | the owner's DID |
| `TVLOG_GUEST_CEILING` | `200` (0 closes sign-in to everyone but friends) |
| `TVLOG_TEST_GUEST_DIDS` | the three test accounts (comma-separated DIDs; replaces the list) |
| `TVLOG_GUEST_TMDB_PER_MIN` | `30` |
| `TVLOG_GUEST_PROFILE_READS_PER_MIN` | `10` |
| `TVLOG_GUEST_IMPORT_MAX_MB` | `25` |
| `TVLOG_FOLLOWS_REFRESH_MIN` | `60` |
| `TVLOG_FOLLOWS_API` | `https://public.api.bsky.app` (tests/rehearsals only) |
| `TVLOG_FRIENDS` | on; `off` disables the home's Activity row (and its suggestion tiles): the network socket, catch-ups, Bluesky follows/profile reads, and the rows ([Activity](./activity.md)) |
| `TVLOG_RELAY_URL` | `https://bsky.network` (network index discovery; tests only) |
| `TVLOG_METRICS_TOKEN` | unset: `/api/metrics` is owner-session only. Set (≥ 16 characters) to let an operator read it with `Authorization: Bearer <token>` ([Resource metrics](./operations.md#resource-metrics)). Never in a committed env file. |

**Privacy.** The only outside calls are the owner's public follow list and the resolution of handles the owner typed into `friends.json`; nothing about tvlog's users is sent anywhere. Logs carry counts and error codes, never a DID or handle. `/api/healthz` → `tiers: { friendsCached, friendList: ok|stale|none, friendListAgeMin, guestsSignedIn, guestCeiling, testGuestsSignedIn, guestImportsRunning, guestImportsQueued, importsStored, importsWaitingSignIn }`, counts only (`guestsSignedIn` leaves the test accounts out; `testGuestsSignedIn` counts them). Checks: `node scripts/tiers-check.mjs` (stubbed follow list, fake clock).
