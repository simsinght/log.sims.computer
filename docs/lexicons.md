# Lexicons: what we speak, where it lives, and who can read it

A lexicon is a named, shared record schema — an NSID like `social.popfeed.feed.listItem` plus the shape of records stored under it. Apps interoperate on atproto by **writing each other's record types directly** into the user's repo, not by talking to each other. There is no bridge or translation layer anywhere in this app.

This is the single reference for every record and space type tvlog touches: the shapes, where each one is stored, and what the public/private split reveals. Field-level modeling rationale (per-work vs per-play grain, the Popfeed-first design rule) lives in [Record model](./records.md); the OAuth-scope machinery behind spaces is in [Spaces OAuth scopes](./plans/spaces-oauth-scopes.md).

## 1. Record and space types

"Ours" = the `at.stim.tv.*` namespace (NSID authority = the `tv.stim.at` domain; renamed from `computer.sims.log.*` on 2026-12-01, see [§6](#6-renamed-from-computersimslog-on-2026-12-01)). "Vendored" = Popfeed's `social.popfeed.*` schemas, which we write directly so a popfeed.social profile lights up with our data. Required fields are marked `*`.

| NSID | Origin | Lexicon type | Shape (required\* / optional) | Record key | Where it lives |
|---|---|---|---|---|---|
| `social.popfeed.feed.list` | vendored | record | `name*`, `createdAt*` / `authorDid`, `description`, `tags`, `listType`, `ordered`, `itemOrder` | `tid` | **public repo, always** |
| `social.popfeed.feed.listItem` | vendored | record | `identifiers*`, `creativeWorkType*`, `addedAt*`, `listUri*` / `title`, `posterUrl`, `poster` (blob), `backdropUrl`, `backdrop` (blob), `genres`, `mainCredit`, `mainCreditRole`, `releaseDate`, `watchedEpisodes`, `listType` | `tid` | **public repo, always** |
| `at.stim.tv.log` | ours | record | `tmdbId*`, `mediaType*` (open: `movie`, `tv`), `createdAt*` / `watchedAt` (absent = date unknown), `watchedAtPrecision` (open: `year`, `month`, `day`; absent = exact), `subject` (strongRef), `rewatch`, `season`, `episode`, `tags`, `note` (≤3000 graphemes) | `tid` | **public repo** by default; **diary space** for an account whose diary mode is `space` (§8) |
| `at.stim.tv.note` | ours | record | `text*` (≤ 3000 graphemes / 30000 bytes), `createdAt*` / `log` (at-uri of the public log), `tmdbId`, `mediaType` (open: `movie`, `tv`), `season`, `episode`, `updatedAt` | `any` (code uses the log's rkey) | **diary space only** — the private note on a public-repo log (see §8) |
| `at.stim.tv.settings` | ours | record | *(all optional)* `diaryLocation` (open: `repo`, `space`), `noteVisibility` (open: `public`, `private`) | `literal:self` | **public repo, always** — says where the diary and notes live, never their content (see §8) |
| `at.stim.tv.watchlistItem` | ours | record | `tmdbId*`, `mediaType*` (open: `movie`, `tv`), `title*`, `addedAt*` / `posterUrl`, `year` | `any` (code uses `tmdb-<id>`) | **shared watchlist space only** — never written to the public repo (see §2) |
| `at.stim.tv.favorite` | ours | record | `tmdbId*`, `createdAt*` / `season` (≥0), `episode` (≥0, needs `season`), `title`, `posterUrl` | `any` (code uses `<tmdbId>`, `<tmdbId>-s<season>`, `<tmdbId>-s<season>e<episode>`) | **public repo, always** — also for a space-diary account (see §9) |
| `at.stim.tv.diary` | ours | space type | `collections: [at.stim.tv.log, at.stim.tv.note]`, `key: literal:diary` | skey `diary` (one per owner) | space definition; published as a schema record on the authority repo |
| `at.stim.tv.watchlist` | ours | space type | `collections: [at.stim.tv.watchlistItem]`, `key: literal:watchlist` | skey `watchlist` (one per owner) | space definition; published as a schema record on the authority repo |
| `at.stim.tv.permissions` | ours | permission-set | 2 `space` permissions (diary + watchlist) | rkey = the NSID when published | authority repo, collection `com.atproto.lexicon.schema` (see §3) |
| `at.stim.tv.party` | ours | space type | *(planned — not yet in `lexicons/`)* | skey = per-party `tid` | **planned**, see §3 and [watch-parties-v1](./plans/watch-parties-v1.md) |

### How routing decides "where it lives"

The public-repo vs space decision is made in exactly one place — `src/lib/atproto/routing.ts` — and the record helpers take the resolved routing without re-deriving it. Since the private-notes change (§8) it keys off the account's **diary mode** (`src/lib/atproto/diaryMode.ts`): its public `at.stim.tv.settings/self` record, read without auth and cached in the session for 5 minutes, or with no record the host list in `spaces-hosts.ts`. A capable PDS alone routes nothing into a space.

- **Shelf** (`social.popfeed.feed.list` + `listItem`) → **always the public repo.** The write helpers hardcode `PUBLIC_REPO` for these collections; there is no space route for the shelf. The same goes for custom lists (§10), which are the same two collections.
- **Diary** (`at.stim.tv.log`) → the **diary space** iff the mode's `diaryLocation` is `space` (today: accounts on `pds.sims.computer`, by the host-list fallback), failing closed (`SpacesUnavailableError`) when spaces can't be confirmed; otherwise the public repo. A space-diary account's diary space is auto-ensured at sign-in (`initSpacesForSession` → `ensureDiarySpace`).
- **Notes** (`routing.notes`) → inside the log (`inline`), or, with `noteVisibility: private` on a public-repo diary, an `at.stim.tv.note` in the diary space (`private`); `unavailable` (note writes refused) when the mode couldn't be read and nothing was known before. See §8.
- **Favorites** (`at.stim.tv.favorite`) → **always the public repo**, whatever the diary mode (`src/lib/atproto/favorites.ts` hardcodes `PUBLIC_REPO`, like the shelf).
- **Watchlist** → the **shared watchlist space** iff `spacesCapable === true` **and** the watchlist space exists (`watchlistSpaceExists` probe). The watchlist space is opt-in — the owner creates it — so its existence gates routing. A probe failure falls back to public rather than breaking the request.

## 2. The public/private taxonomy

Three audiences, three homes. The rule is an audience taxonomy, not a schema one: *private is a location, not a shape.*

**Shelf — public, always.** The Popfeed list + listItem records go to the user's public repo unconditionally, for interop (posters are TMDB `posterUrl`s; tvlog stopped uploading poster blobs in December 2026, and older items keep theirs): this is what makes a popfeed.social profile — or any future lexicon-speaking app — light up with the user's watch history, with zero effort on either side. "Watched" status is expressed by *which* media-type-specific list an item sits in (`watched_movies`, `currently_watching_tv_shows`, `watched_tv_shows`), not a status field.

**Diary — the public repo by default; the user's own space for a space-diary account.** (Notes alone can be private; see §8.) `at.stim.tv.log` carries the per-play commentary the shelf can't hold: `watchedAt`, `tags`, `note`, `rewatch`, and TV `season`/`episode`. On a spaces-capable account these records live in the single-writer **diary space** (owner writes, friends are members/readers); on bsky.social they fall back to the public repo. Crucially the **record shape is identical either way** — only the location changes. (See the [discrepancy note](#5-accuracy-notes-code-vs-docs) on "mood," which the diary space *description* advertises but the record has no field for.)

**Shared watchlist — the shared watchlist space when it exists.** Here the split is sharper: the *concept* of "a show I mean to watch" has **two different record types depending on route**, not one shape in two places:

- In a **shared watchlist space**, an add is a `at.stim.tv.watchlistItem` — a lightweight per-show record written into the adding member's own space-repo, keyed `tmdb-<id>` so adds are idempotent. Any member can add; every member sees the union (a cross-member read sweeps each member's repo and dedupes by `tmdbId`, keeping the earliest add). Removing an entry removes only *your own* — another member's entry keeps the show on the shared list.
- In **public mode** (no watchlist space), a watchlist add is instead a `social.popfeed.feed.listItem` in the `tv_show_watchlist` list. This is the same shelf machinery, and logging the show's first episode migrates that same record in place from `tv_show_watchlist` into `currently_watching_tv_shows`.

So `at.stim.tv.watchlistItem` is **never** written to the public repo, and the public watchlist is **never** a `watchlistItem` record. This asymmetry (watch = one shape, two locations; watchlist = two shapes, two locations) is worth keeping in mind when reasoning about a given account's repo.

### The cross-boundary strongRef

Every `at.stim.tv.log` record the app writes carries `subject`, a `com.atproto.repo.strongRef` (URI + CID) pointing at the `social.popfeed.feed.listItem` for that work. On a spaces-capable account the watch record lives in the **private diary space** while its subject listItem lives in the **public repo** — so the strongRef crosses the privacy boundary, pointing *out* of the space into public data.

What this reveals to a public observer: only that the shelf item exists (which was already public — the whole point of the shelf). It does **not** reveal the diary commentary. The reference runs private→public, not the reverse; there is no pointer from the public listItem back to the diary entry, and a non-member cannot read the diary space at all. The `tmdbId`/`mediaType` (+ `season`/`episode`) on the watch record are what identify the work; `subject` is optional in the lexicon since 2026-12-05 and no reader depends on it (see [§7](#7-pre-launch-schema-relaxations-2026-12-05)). Note that on a **public-repo** diary (every non-allowlisted account, Bluesky-hosted ones included) none of this is private: the diary records themselves are public, and the sign-in page and Settings say so.

```mermaid
flowchart LR
  subgraph pub ["Public repo (anyone can read)"]
    LIST["social.popfeed.feed.list"]
    ITEM["social.popfeed.feed.listItem<br/>posterUrl (TMDB)"]
  end
  subgraph diary ["Diary space (owner writes, members read)"]
    WATCH["at.stim.tv.log<br/>tags · note · rewatch · watchedAt"]
  end
  subgraph wl ["Shared watchlist space (any member writes, members read)"]
    WLI["at.stim.tv.watchlistItem<br/>one per show, keyed tmdb-&lt;id&gt;"]
  end
  ITEM -->|listUri| LIST
  WATCH -.->|"subject (strongRef)<br/>crosses the boundary"| ITEM
```

## 3. Spaces and permissions

### The space types

| Space type | skey | Writers | Readers | Status |
|---|---|---|---|---|
| `at.stim.tv.diary` | fixed `diary` (one per owner) | owner only (single-writer) | owner + members | shipped |
| `at.stim.tv.watchlist` | fixed `watchlist` (one per owner) | any member (multi-writer, each into their own space-repo) | owner + members | shipped |
| `at.stim.tv.party` | per-party `tid` (many per host) | host writes the event; each member writes their own RSVP/comments | members | **planned** ([watch-parties-v1](./plans/watch-parties-v1.md)) |

Discovery is deterministic for the two shipped types: fixed `(type, skey)` conventions mean "does it exist" is a `getSpace` by URI, never a `listSpaces` scan. The planned party type breaks that pattern deliberately — one space per party at a generated `tid` skey — and would carry four collections (the `community.lexicon.calendar.event` + `rsvp` records reused verbatim, plus `at.stim.tv.watchParty` and `.partyComment` sidecars). It is groundwork only: no lexicon file, no permission-set entry, and no code exist for it yet.

Spaces do **not** validate app lexicons (`validationStatus: "unknown"`) — schema conformance is client discipline only. That is why the record-type lexicons in `lexicons/` are for reference and codegen, not enforcement.

### The permission set

`at.stim.tv.permissions` is a `permission-set` with two `space` permissions, one per shipped space type. Each grants, on its space type: `action: [read, create, update, delete]` on the type's collections (the diary's are `at.stim.tv.log` and, since the private-notes change, `at.stim.tv.note`), and `manage: [create, update, delete]` for space/membership lifecycle.

- **Why skey-specific (`skey: "diary"` / `"watchlist"`).** The grant is scoped to the exact fixed skey each space uses, matching `spaces.ts`. A wildcard `skey: "*"` would also work (there is one space per type per owner), so this is a tightening choice, not a requirement.
- **Why `authority: "*"`.** `authority` is the *owner DID whose spaces the token may act on*. tvlog is social: a user reads a friend's diary and co-writes a shared watchlist **owned by another member**, and every such cross-owner operation asserts against the owner's DID. `authority: "self"` resolves to the caller's own DID and would never match another owner, breaking friend-reads and shared writes — so both entries need `"*"`. The owner's PDS still enforces membership independently, and `manage` operations additionally call `assertSpaceOwner`, so holding the grant never lets a member manage someone else's space.

`transition:generic` (the scope the default client asked for until December 2026, which older sessions still carry) grants **no** space access at all — it is explicitly overridden to grant nothing for spaces. Neither does the default client's narrow scope, which has no space grant. That is why the capability probe reports "capable but unauthorized" for a default-client token, and why reaching spaces requires an OAuth token minted through a client that declares `include:at.stim.tv.permissions`. App-password sessions can't reach spaces at all (see "Spaces beta" below).

### The OAuth scopes

Both clients' scope strings live in `src/lib/atproto/scopes.ts` and are checked by `node scripts/oauth-scope-check.ts` (grammar via `@atproto/oauth-scopes`, every collection the app writes, no `transition:`/`rpc:` grant).

| Client | Scope |
|---|---|
| default (`client-metadata.json`) | `atproto repo:at.stim.tv.log repo:at.stim.tv.settings repo:at.stim.tv.favorite repo:social.popfeed.feed.list repo:social.popfeed.feed.listItem` |
| spaces (`spaces-client-metadata.json`) | the same plus `include:at.stim.tv.permissions` |

- `repo:<nsid>` (all actions) for each public-repo collection the app writes; `putRecord` needs both create and update. `at.stim.tv.favorite` is requested ahead of the favourites feature so nobody consents twice.
- No grant on the pre-rename collections (`computer.sims.log.watch`, `at.stim.tv.watch`). The first narrow release asked for `?action=delete` on both for the rename migration (§6); no real account has records there, so it was dropped. The appview checks the token's granted scope (`scopeCanDeleteLegacy`) and, without the grant, doesn't start the move at all: no PDS call, no log line, nothing recorded. Old-name records stay in the repo and are not shown (the app reads only `at.stim.tv.log`).
- No `blob` grant: tvlog uploads nothing. Shelf posters are TMDB URLs (`posterUrl`, w500), as on custom-list items and most of Popfeed's own items; items written earlier keep their uploaded `poster` blob.
- No read grants (public repo reads aren't scope-gated) and no `rpc:` grant (profiles and follows are read from the public appview without the user's token).
- The authorization server only accepts requested tokens that appear verbatim in the client metadata's `scope`, and the SDK requests exactly that string. A changed string applies to new sign-ins only; a refresh keeps the scope of the original grant.
- `PREVIOUS_OAUTH_SCOPE` / `PREVIOUS_SPACES_OAUTH_SCOPE` hold what the previous release's metadata declared. Right after a deploy an authorization server may still serve that metadata from its cache (10 minutes on the reference provider) and refuse the new scope with `invalid_scope`; `authorizeWithFallback` retries once with the previous string, which only that old metadata declares. Set them to the live strings whenever a scope changes.
- Identity on the consent screen: the metadata declares `client_name: "tvlog"` and `logo_uri` (the 192px app icon on the same host), but the reference consent UI shows them only for clients the server marks trusted; otherwise the title is the client_id URL (just the host when the client_id is the conventional `https://<host>/oauth-client-metadata.json`), and "Technical details" always shows the full client_id. No `tos_uri`/`policy_uri`: the "terms of service and privacy policy" line then renders as plain unlinked text.

### The resolution chain

When a spaces PDS sees `include:at.stim.tv.permissions` in a scope, it resolves the set like this:

1. **DNS authority.** TXT lookup on `_lexicon.tv.stim.at` (the NSID authority is the DNS-ordered domain: `at.stim.tv.permissions` → `tv.stim.at`). The single `did=` line names the **authority DID** — the dedicated lexicon account `lexicons.pds.sims.computer`, `did:plc:ah4kfdx2x66p6acwoxm7s4ok` on `https://pds.sims.computer` (it also publishes `at.stim.reading.*`). Any account works; the resolver only needs a signed, sync-fetchable repo.
2. **Signed fetch.** Fetch `at://<did>/com.atproto.lexicon.schema/at.stim.tv.permissions` via `com.atproto.sync.getRecord`, then verify the commit signature and walk the MST to the record. Resolution is authenticated, not a plain HTTP GET.
3. **Type check.** Require `defs.main.type === "permission-set"`.
4. **Consent-screen space types.** The authorize page *also* resolves each `space` **type** lexicon (`at.stim.tv.diary`, `.watchlist`) to render the consent unit. In the beta's `@atproto/oauth-provider` (0.28) that lookup is display-only for grants that name their collections (ours do); only a *bare* `space:<type>` grant needs its declaration, to expand it to the declared collections, and fails `invalid_scope` when it can't be resolved. Keep both published anyway.

### Spaces beta (December 2026)

tvlog moved from the 13 Nov alpha SDK builds to the spaces **public beta** (announced 1 Dec 2026 on atproto.com; shipped in [bluesky-social/atproto#6031](https://github.com/bluesky-social/atproto/pull/6031)). Verified against the published npm packages and their changelogs:

- **Packages.** Spaces are in the mainline releases, no more `0.0.0-spaces-alpha-*` builds: `@atproto/api` 0.32.11, `@atproto/crypto` 0.5.9, `@atproto/space` 0.1.0, `@atproto/xrpc` 0.8.22 (server side: `@atproto/pds` 0.6.0, `@atproto/syntax` 0.8.0, `@atproto/oauth-scopes` 0.6.0, `@atproto/oauth-provider` 0.28.0). `@atproto/oauth-client-node` needs no bump: it only carries our scope string; space scopes are enforced by the PDS.
- **Space URIs** use a new `at:space/` prefix — `at:space/<authority-did>/<type>/<skey>` for a space, plus `/<writer-did>/<collection>/<rkey>` for a record in it (lexicon format `space-ref`). The alpha form was `at://<did>/space/<type>/<skey>`. A beta PDS rejects the alpha form (400 `InvalidSpaceUri`) and an alpha PDS the beta form. `space-uri.ts` emits only the beta form and still parses the alpha form, so a URI stored before the upgrade (e.g. the appview's `accounts.diary_space`) normalizes rather than throws. In the appview a stored alpha URI simply differs from the routing's new one, which is handled as a routing change: the account's index is marked stale and re-read from the (new, empty) space.
- **Methods, record shapes, policies, credentials** (`getDelegationToken` → `authorizeSpaceSync` → `Atproto-Space-Credential` + RFC 9421 signature) are unchanged from the alpha client's point of view: the generated `com.atproto.space.*` / `memberspace.*` typings differ only in a doc comment, and `createSpaceSigHeaders` has the same signature.
- **App passwords are refused** on every space and memberspace route: they require the full-access scope, and an app-password session gets 400 `InvalidToken` "Bad token scope". A full `createSession` (account password) or an OAuth token with space grants works. tvlog therefore refuses app-password sign-in for an account on an allowlisted spaces host (`passwordSession.ts`) with a pointer to OAuth, and an existing app-password session fails closed on every diary operation; it never falls back to the public repo.
- **`describeServer` no longer reports `spacesAlpha`.** tvlog never used it; capability is probed with `getSpace` on the account's own diary space.
- **Spaces are on across the network, Bluesky's PDSes included.** So "the PDS supports spaces" no longer means "this account keeps its diary in a space": the account's settings record decides (§8), with the allowlist in `spaces-hosts.ts` as the fallback when there is none. Bluesky-hosted accounts keep their logs on the public repo and can choose private notes.
- **Alpha data is gone.** Bluesky's 13 Nov post warned the alpha → beta move would not be smooth; spaces, member lists and space records from the alpha don't survive the upgrade (relayed with the beta PDS image; not confirmed in a primary source, so tvlog assumes nothing carries over). Re-add diary members and recreate the shared watchlist after the upgrade. The diary-space branch of the lexicon migration is now a no-op (§6).
- **Not verified here:** whether Bluesky's hosted alpha sandbox (`spaces-alpha.host.bsky.network`) was upgraded or has a beta successor; it stays on the allowlist so its accounts keep failing closed.

## 4. How to change a lexicon

1. **Edit** the JSON under `lexicons/`.
2. **Republish** with `scripts/publish-lexicons.mjs`, signed in as the authority account (`lexicons.pds.sims.computer` — the handle prompt defaults to it; the password is read from stdin only). It writes each `at.stim.tv.*` lexicon as a `com.atproto.lexicon.schema` record (rkey = the NSID) to the authority repo. The `social.popfeed.*` files are skipped — they belong to a different authority. Publishing is **idempotent**: the script digests the existing record and prints `unchanged` when the doc matches, `published` when it writes. `--dry-run` prints the plan and the DNS TXT record the authority owner must create, with no network calls.
3. **Decide whether users must re-consent:**
   - **Re-consent required** for changes to the **permission set that affect granted scope** — new/changed space permissions, collections, actions, or `manage` ops. A token carries the permissions *resolved at issuance*, so existing sessions keep the old grants until the user re-authorizes through the spaces client. Republish the set (and any new space-type lexicon) **before** the next spaces login: an unresolvable permission set hard-fails the authorization request.
   - **No re-consent** for changes that are documentation only — edits to the **record-shape lexicons** (`at.stim.tv.log`, `.watchlistItem`). Spaces don't validate lexicons, so these files never gate a runtime write; they exist for humans and codegen. Editing them changes nothing users have consented to.

> Note: the script publishes **all** `at.stim.tv.*` files it finds — currently eight (five before `note` and `settings` were added, seven before `favorite`), including the two record-shape lexicons — but OAuth resolution only *consumes* three (`permissions`, and the `diary`/`watchlist` space types). Publishing the record-shape schemas is harmless (extra, unreferenced schema records), just broader than the resolver needs.

## 5. Accuracy notes (code vs docs)

Where a plan or a description disagrees with the code, the code is authoritative. The discrepancies found while writing this:

- **"mood" was advertised but never modeled.** The `at.stim.tv.diary` space description used to say "tags, notes, and mood" (fixed with the private-notes change); `spaces-v1.md` still lists *mood* as a diary field, but `at.stim.tv.log` has no `mood` property — the per-play fields are `tags`, `note`, `rewatch`, `season`, `episode`, `watchedAt`. Treat "mood" as aspirational copy, not a field.
- **The "ships without a lexicon file" comment is stale.** `records.ts` says `at.stim.tv.watchlistItem` "ships without a lexicon file" (because spaces don't validate). A `lexicons/at.stim.tv.watchlistItem.json` file *does* exist now (as does one for `watch`), and `publish-lexicons.mjs` publishes it. The claim that spaces don't validate is still true; the "no file" half is outdated.
- **Space URIs are `at:space/…` (beta), not `at://…/space/…` or `ats://…`.** `space-uri.ts` emits `at:space/<did>/<type>/<skey>[/<writer-did>/<collection>/<rkey>]` and parses the alpha forms for stored values. `watch-parties-v1.md` sketches use `ats://…` and `spaces-v1.md` calls the scheme unsettled; both predate the beta.
- **The movie list types are not in the code.** tvlog is TV only: the `ListType` union and `LIST_NAMES` hold only the three TV list types, and nothing writes `watched_movies` or `movie_watchlist`. The only watchlist list type created is `tv_show_watchlist`. (`tv_show_watchlist` itself remains our own coinage, not a value seen in live Popfeed repos; adopt Popfeed's value verbatim if a TV watchlist type ever appears there.)

### Determinable only from plans, not code

- The **party** space type, its collections, and its permission-set entry exist only in `watch-parties-v1.md` — no lexicon file, permission entry, or implementation is in the repo yet.
- Whether spike accounts also write the **public shelf** was left open by `spaces-oauth-scopes.md`; it is settled now: both clients carry the granular `repo:` grants for it (§3, "The OAuth scopes").

## 6. Renamed from `computer.sims.log.*` on 2026-12-01

The app's own lexicons moved from `computer.sims.log.*` (authority `log.sims.computer`) to `at.stim.tv.*` (authority `tv.stim.at`, published by `lexicons.pds.sims.computer`). The diary record `computer.sims.log.watch` became **`at.stim.tv.log`**; the other names after the last dot are unchanged: `watchlistItem`, `diary`, `watchlist`, `permissions` (and the planned `party`, `watchParty`, `partyComment`). The first cut of the rename (commit `acefd3b`, deployed briefly) named the record `at.stim.tv.watch`; records written under that short-lived name are migrated too. It was a clean cut: the app reads and writes only the new names, and the OAuth spaces scope is now `include:at.stim.tv.permissions`. Neither OAuth client asks for a grant on the two old collections any more (§3, "The OAuth scopes"), so the move only runs for a `transition:generic` session or a token from the release that asked for them; records still under the old names are not shown.

**Left in place, on purpose:** the old `computer.sims.log.*` schema records in the old authority repo (`did:plc:gqorgf2irpe5vy6osekgc3be`) and the `_lexicon.log.sims.computer` TXT record. Nothing in the app needs them any more; they just keep old references resolvable.

**Moving existing records** (`src/lib/atproto/lexiconMigration.ts`, run by the appview in `src/lib/appview/service.ts`). Once per account, in the background, the first time a signed-in request resolves its routing:

- **Public-repo diary** (bsky.social and other non-spaces accounts): every `computer.sims.log.watch` **and** `at.stim.tv.watch` record is re-written as `at.stim.tv.log` with the same value (only `$type` changes) under the **same rkey**, and the old record deleted. Each create and its delete(s) go in the same `applyWrites` call (≤200 ops), i.e. one atomic repo commit, so an old record is only ever removed together with its replacement. An rkey under both old names gets one create (from the `at.stim.tv.watch` copy, the more recent) and both deletes. Rate limits are waited out (the importer's backoff). An rkey already present in the new collection just has its old copy deleted. Re-running is safe: with no old records left there is nothing to do.
- **Diary space** (spaces accounts): **nothing to do** — the migration completes at once without touching the PDS. Old-named space data (the `computer.sims.log.diary` space, `at.stim.tv.watch` records in the new one) only ever existed on the spaces alpha, and the beta upgrade drops all alpha space data (see "Spaces beta" in §3). Diary members and a shared watchlist have to be set up again on the beta. (Until 2 Dec 2026 this branch copied the old-typed space's records across; that code was removed with the beta port.)
- **Index**: on completion the account's indexed rows for the old collections are dropped and the account re-read, so the index holds only new-collection records. Old rows purged: `computer.sims.log.watch`, `at.stim.tv.watch`, `computer.sims.log.watchlistItem`. Completion is recorded in the appview DB (`account_migrations`, schema v2) under a migration name that changed with the `at.stim.tv.log` rename, so accounts that completed the first cut run again; it is not repeated after that; when the appview is disabled it is remembered in memory for the process.
- **Failure**: logged as `[appview] lexicon migration failed; will retry`; sign-in and pages are unaffected. It is retried on a later request (at most every 15 minutes). Until it has completed, pages don't answer that account from the index (readiness reason `migrating`) but read the PDS directly, so the account just shows the diary entries already moved.

## 7. Pre-launch schema relaxations (2026-12-05)

Made before other people's records exist, because atproto lexicon evolution only allows loosening a schema in ways old readers already tolerate: new fields must be optional, and a required field, a constraint or a closed `enum` can't be relaxed once records are out there.

- **`mediaType` is `knownValues`, not `enum`** (in `at.stim.tv.log` and `at.stim.tv.watchlistItem`; same two values, `movie` and `tv`). A closed enum could never grow (an episode-less "special", anime, books, …) without a new NSID. The schema keeps both values; the app itself is TV only, writing `tv` and treating `movie` like any value it doesn't use (`src/lib/mediaType.ts`). Readers skip a record whose `mediaType` isn't `tv` rather than guess: `toWatchRecord` (`records.ts`) returns null and its callers drop it, `deriveWatch`/`deriveWatchlistItem` (`appview/derive.ts`) index no row for it, `toEpisodeWatch` (`watchIndex.ts`) already took only `tv`, and the shared-watchlist read takes only `tv` entries. Before this a non-`tv` value read as a movie.
- **`subject` is optional** on `at.stim.tv.log`. The app still writes it on every log, but it points at a listItem that is re-written in place, moved between lists and can be deleted, so it is a hint that may be stale, not an identity. Readers already identify the work by `tmdbId` + `mediaType` + `season`/`episode`; the only reader of `subject` (the appview's nullable `subject_uri`) tolerates its absence.
- **`watchedAt` is optional** on `at.stim.tv.log` (2026-12-06; `createdAt` stays required). "I watched that years ago, just mark it" is a real log with no honest date, and a required field would force a fake one (the import used to carry Trakt's 1970 placeholders through). Absent means watched, date unknown: counted as watched everywhere, on no timeline, earlier than any dated watch. Readers already mapped a missing value to `""` / `watched_ms 0`; see `docs/records.md` for the rules.
- **`watchedAtPrecision`** (optional, `knownValues` `year` / `month` / `day`), also 2026-12-06, for a watch known only to the day, month or year. A separate precision field rather than a partial-date string ("2019", "2019-03") because `watchedAt` stays a sortable `datetime` every existing reader already understands: an old reader just sees the period's start (local Jan 1 / the 1st / midnight) and orders it correctly; only the formatting and the stats need to know. Rules in `docs/records.md`.
- **`note` allows 3000 graphemes / 30000 bytes** (was 300 / 3000), also 2026-12-06. A cap can't be raised once other people's apps enforce it, and a longer review-style note is plausible; the app's own editors stay at 300 for now and no reader truncates.

All five are documentation-only changes in the sense of §4: no re-consent, and nothing at runtime validates against these files. Republish them with `scripts/publish-lexicons.mjs`; on their own the two record lexicons print `published` and the other three `unchanged`, but publishing together with §8's lexicons also republishes the permission set and the diary space type (see §8's deploy order).

## 8. Private notes and the settings record (December 2026)

Logs are public by default on every PDS. An account whose PDS supports spaces can keep just its **notes** private: the note text goes to an `at.stim.tv.note` record in the account's diary space (`at.stim.tv.diary`, skey `diary`) under **the same rkey as the public log**, and the public `at.stim.tv.log` carries no `note`. The default is chosen in Settings and stored in the user's own PDS as the public record `at.stim.tv.settings/self`; once private notes are on with the current sign-in, each note can also be made public or private where it is written (see [Architecture → Private notes](./architecture.md#private-notes)), with no lexicon change: a note simply lives in one home or the other:

| `diaryLocation` | `noteVisibility` | Logs | Note text |
|---|---|---|---|
| `repo` (or no record, host not allowlisted) | `public` | public repo | inside the log (`note`) |
| `repo` | `private` | public repo, no `note` | `at.stim.tv.note` in the diary space, same rkey |
| `space` (or no record, host on the `spaces-hosts.ts` allowlist) | (moot) | diary space | inside the log, in the space |

- **The settings record is public on purpose**: the login route reads it without auth to pick the OAuth client, and it says only where things live. An unknown `diaryLocation` reads as `space` and an unknown `noteVisibility` as `private` (fail closed).
- **`at.stim.tv.note` shape**: `text` (≤ 3000 graphemes / 30000 bytes, matching the raised log-note cap; the app's editor still stops at 300), `createdAt`, optional `log` (the public log's at-uri), `tmdbId`/`mediaType`/`season`/`episode` copied from the log so a note can be understood on its own, `updatedAt` on edits. `key: any` leaves room for notes that annotate something other than one log; the app only writes rkey = log rkey.
- **What a public observer learns**: that the account keeps private notes (the settings record), and nothing about which logs have one. A note written while notes were public stays in that log's public history; making notes private later (or editing such a note while private) removes it from the current record but cannot recall copies already served.
- **Re-consent**: adding `at.stim.tv.note` to the diary permission (and the space type's collections) changes granted scope, so the permission set must be republished **before** any account turns private notes on (see §4). Whole-diary accounts write no note records and do not need to re-consent.
- **Mode resolution and fail-closed** (`diaryMode.ts`): a clean `RecordNotFound` means "no record" (host list decides); any other failure keeps the last mode read successfully (session cookie or process), however old, so a private mode is never downgraded by a failed read. With nothing known and an unlisted host the mode is public but *unverified*: note writes are refused, and if the session's token came from the spaces client every diary operation is refused, since that account chose a space for something.
- **OAuth client**: the login route reads the settings record (unauthenticated) and picks the spaces client for `diaryLocation: space` or `noteVisibility: private`, the host list when there's no record or the read fails. Turning private notes on re-authorizes the signed-in account through the spaces client (`/api/auth/upgrade`); the callback runs the authenticated probe, ensures the diary space, checks the token's grant covers `at.stim.tv.note`, and only then writes `noteVisibility: private`. The spaces client's scope therefore carries every public-repo grant too (`repo:at.stim.tv.log`, `repo:at.stim.tv.settings`, `repo:at.stim.tv.favorite`, the Popfeed collections), because its token replaces the default client's for that DID.
- **Writes** (`privateNotes.ts`): create picks the log's rkey (a TID) and writes the space note first, then the shelf and the public log without `note`; a failed space write saves nothing. Edit writes (or deletes) the space note first, then rewrites the public log without any older public `note`. Delete removes the public log, then the note (best effort). A note kept private stays private when edited after the setting is turned off (as long as the session reaches the space). The catch-up and import paths write no notes.
- **Reads**: the signed-in owner's own pages overlay private notes onto logs by rkey (`withPrivateNotes` in `appview/readers.ts`); an orphan note is never shown. See [Architecture → Private notes](./architecture.md#private-notes).

**Deploy order.** (1) Publish the lexicons (`scripts/publish-lexicons.mjs`: the permission set and the diary space type change; `note` and `settings` are new). (2) Deploy. Whole-diary accounts' existing spaces sessions don't need to re-consent (they write no `at.stim.tv.note` and no public `at.stim.tv.log`/`settings`); a new consent (any sign-in through the spaces client) picks up the new grants. If the app is deployed before the permission set is republished, turning private notes on ends with "didn't give tvlog access to a private space" (the grant check finds no `at.stim.tv.note` in the token) and the setting stays public; nothing is written publicly.


## 9. Favorites (December 2026)

`at.stim.tv.favorite` marks a show, a season or an episode with the heart. It is a **separate record type, not a field on the log**, so a reader can list someone's favorites by reading only those few records, never their (thousands of) logs.

```json
{
  "lexicon": 1,
  "id": "at.stim.tv.favorite",
  "defs": { "main": { "type": "record", "key": "any", "record": {
    "type": "object",
    "required": ["tmdbId", "createdAt"],
    "properties": {
      "tmdbId":    { "type": "string" },
      "season":    { "type": "integer", "minimum": 0 },
      "episode":   { "type": "integer", "minimum": 0 },
      "title":     { "type": "string", "maxLength": 3000, "maxGraphemes": 300 },
      "posterUrl": { "type": "string", "format": "uri" },
      "createdAt": { "type": "string", "format": "datetime" }
    } } } }
}
```

(Descriptions trimmed; the file is `lexicons/at.stim.tv.favorite.json`.)

- **Subject.** The same identifiers `at.stim.tv.log` uses: `tmdbId` (string) + optional `season` / `episode`. No season: the show. Season only: that season (0 = specials). Season and episode: that episode. An episode without a season is invalid; readers skip it.
- **Record key = the subject**: `1396` (show), `1396-s2` (season), `1396-s1e4` (episode); all characters are in the record-key grammar. Favoriting is a `putRecord` at that key (idempotent), checking one is a `getRecord`, un-favoriting a `deleteRecord`; no search. Readers ignore a record whose key doesn't match its fields (it could never be found or removed by key).
- **Display copies.** `title` (the show's) and `posterUrl` (the season's own poster for a season favorite, else the show's) are denormalized, like `watchlistItem`'s, so a favorite can be shown without TMDB. The log record carries no title, so there was no log field to mirror; the names follow `watchlistItem`. The server fills them from TMDB (cached), not from the client.
- **No `mediaType`.** The collection is `at.stim.tv.*` and TV by name, and the season/episode fields only mean anything for TV. Leaving the field out means nothing can write a "movie favorite" through the schema. If a non-TV favorite is ever wanted, an optional open field (absent = TV) can be added later without breaking old readers. The API refuses a request that says `mediaType` other than `tv`, and readers skip a record that carries one.
- **No rating or note** in v1; the schema is open (all extra fields optional), so they can be added.
- **Always public.** Favorites go to the user's public repo even when the diary lives in a private space. Anyone can list them (`com.atproto.repo.listRecords` on the collection), and they reveal what the user favorited and when, nothing about their logs or notes.
- **Permission set.** Unchanged: `at.stim.tv.permissions` only lists *space* collections, and favorites never live in a space. Writing them needs `repo:at.stim.tv.favorite` in an OAuth scope. The default client's `transition:generic` covers it; the spaces client's granular scope does **not** yet (it lists `repo:at.stim.tv.log`, `.settings` and the Popfeed collections), so until that scope gains `repo:at.stim.tv.favorite` a favorite write from a spaces-client session fails with the PDS's scope error, shown as a toast with the heart rolled back. That scope change is separate from this lexicon.
- **Deploy.** Publish the new lexicon with `scripts/publish-lexicons.mjs` (documentation only, in §4's sense: nothing validates against it and no re-consent follows from the file itself).

## 10. Custom lists (December 2026)

Users group shows into their own named lists ("Comfort rewatch", a separate TV watchlist they kept on Trakt). **No new lexicon:** a custom list is another `social.popfeed.feed.list` and each show on it another `social.popfeed.feed.listItem`, shaped the way Popfeed writes a user-made list (seen in live repos, 2026-12: `listType: "default"`, items without a `listType`), so popfeed.social and any other reader of those collections sees an ordinary list.

```json
// social.popfeed.feed.list
{ "$type": "social.popfeed.feed.list", "name": "Comfort rewatch", "listType": "default",
  "authorDid": "did:plc:…", "description": "", "tags": [], "ordered": false,
  "createdAt": "2026-12-07T…" }
// social.popfeed.feed.listItem — one per (list, show)
{ "$type": "social.popfeed.feed.listItem", "creativeWorkType": "tv_show",
  "identifiers": { "tmdbId": "1396", "imdbId": "tt0903747" },
  "listUri": "at://did:plc:…/social.popfeed.feed.list/3n…", "title": "Breaking Bad",
  "posterUrl": "https://image.tmdb.org/t/p/w500/…", "releaseDate": "…", "genres": [ … ],
  "mainCredit": "AMC", "mainCreditRole": "network", "addedAt": "…" }
```

- **Telling them apart** (`src/lib/lists.ts`, the one rule every reader applies). A list is a **shelf** when its `listType` is one of the three TV shelf types, **custom** when its `listType` is `"default"` or absent; anything else (Popfeed's book, game and movie shelves, `"favorites"`, …) is neither, and tvlog leaves it alone. A listItem is a **shelf item** only when its `listType` is a shelf type (`isShelfItem`); a custom-list item has none and belongs to the list its `listUri` names.
- **The shelf machinery never sees a custom item.** `records.ts` `matchesWork` (logging, watchlist add/remove, the show's watched episodes, unwatch, the show page's state) and the importer's shelf index match shelf items only. Before this, "one listItem per work, matched on tmdbId across every list" would have picked a show's custom-list item and moved it onto a shelf at its next log. So the "one listItem per work" rule ([records](./records.md)) is about shelf items; a show can additionally be on any number of custom lists, one item each, with no `watchedEpisodes` (episodes live on the shelf item).
- **A Popfeed TV item with no shelf `listType`** that an account already held (another client's) used to count as the show's shelf item, in state "watching". It now counts only as a member of the list its `listUri` names. No tvlog code ever wrote such an item.
- **Posters** are TMDB URLs (`posterUrl`, w500), not uploaded blobs, as on Popfeed's own list items and the importer's shelf items: adding a show to a list is one record write.
- **No `itemOrder`.** `ordered: false`; tvlog orders a list newest-added first by `addedAt` (the import keeps Trakt's `listed_at`). Nothing rewrites the list record when items change, so adding/removing a show is one write.
- **Names**: whitespace collapsed, 1–100 characters (the lexicon's `maxLength`), unique per account ignoring case (so the import can match by name). **Limits**: 50 custom lists per account, 500 shows per list (`MAX_CUSTOM_LISTS`, `MAX_LIST_ITEMS`).
- **Always public**, like the shelves: there is no space route for lists. A list that was private on Trakt becomes public here; the import preview says so.
- **Scopes**: unchanged. `repo:social.popfeed.feed.list` and `repo:social.popfeed.feed.listItem` are already in both OAuth clients' scopes.
