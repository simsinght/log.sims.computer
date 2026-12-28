# Lexicons: what we speak, where it lives, and who can read it

A lexicon is a named, shared record schema — an NSID like `at.stim.tv.listItem` plus the shape of records stored under it. Apps interoperate on atproto by reading (and, if they choose, writing) each other's record types in the user's repo, not by talking to each other. There is no bridge or translation layer anywhere in this app, and atproto has no way to declare one record type equivalent to another (see [§11](#11-own-lists-december-2026)).

**Since December 2026 tvlog writes only its own `at.stim.tv.*` records.** The shelves and custom lists used to be Popfeed's `social.popfeed.feed.list` / `.listItem`; they moved to `at.stim.tv.list` / `.listItem` (field-for-field Popfeed's names where they mean the same thing), copied once per account, the Popfeed records left as they were. See [§11](#11-own-lists-december-2026).

This is the single reference for every record and space type tvlog touches: the shapes, where each one is stored, and what the public/private split reveals. Field-level modeling rationale (per-work vs per-play grain; the Popfeed-first rule that held until December 2026 and was retired by [§11](#11-own-lists-december-2026)) lives in [Record model](./records.md); the OAuth-scope machinery behind spaces is in [Spaces OAuth scopes](./plans/spaces-oauth-scopes.md).

## 1. Record and space types

"Ours" = the `at.stim.tv.*` namespace (NSID authority = the `tv.stim.at` domain; renamed from `computer.sims.log.*` on 2026-12-01, see [§6](#6-renamed-from-computersimslog-on-2026-12-01)). "Read only" = Popfeed's `social.popfeed.*` schemas, which tvlog wrote until December 2026 and now only reads, for the one-time copy ([§11](#11-own-lists-december-2026)). Required fields are marked `*`.

| NSID | Origin | Lexicon type | Shape (required\* / optional) | Record key | Where it lives |
|---|---|---|---|---|---|
| `at.stim.tv.list` | ours | record | `name*`, `listType*` (open: `currently_watching_tv_shows`, `watched_tv_shows`, `tv_show_watchlist`, `default`), `createdAt*` / `description`, `importedFrom` (§20) | `any` (code: a shelf's key is its `listType`; a custom list's a TID) | shelves: **public repo, always**; a custom list: the **public repo**, the **friends space** (Friends) or the **diary space** (Private), one home at a time (§15) |
| `at.stim.tv.listItem` | ours | record | `identifiers*` (`tmdbId*`, `imdbId`), `creativeWorkType*` (open: `tv_show`), `listUri*`, `addedAt*` / `listType`, `title`, `posterUrl`, `backdropUrl`, `releaseDate`, `genres`, `mainCredit`, `mainCreditRole`, `watchedEpisodes`, `position` (§16), `nextUpHiddenAt` (§21), `nextUpBumpedAt` (§22) | `any` (code: `<tmdbId>` for a shelf item, `<listRkey>-<tmdbId>` on a custom list) | a shelf item: **public repo, always**; a custom-list item: its list's home (§15) |
| `social.popfeed.feed.list` / `.listItem` | read only | record | Popfeed's ([§11](#11-own-lists-december-2026)) | `tid` | never written since December 2026; read for the one-time copy |
| `at.stim.tv.log` | ours | record | `tmdbId*`, `mediaType*` (open: `movie`, `tv`; tvlog is TV-only and writes `tv`), `createdAt*` / `watchedAt` (absent = date unknown), `watchedAtPrecision` (open: `year`, `month`, `day`; absent = exact), `subject` (strongRef), `rewatch`, `season`, `episode`, `tags`, `note` (≤3000 graphemes) | `tid` | **public repo** by default; **diary space** for an account whose diary mode is `space` (§8) |
| `at.stim.tv.note` | ours | record | `text*` (≤ 3000 graphemes / 30000 bytes), `createdAt*` / `log` (at-uri of the public log), `tmdbId`, `mediaType` (open: `movie`, `tv`; written as `tv`), `season`, `episode`, `updatedAt` | `any` (code uses the log's rkey) | **a space only**: the **diary space** for a private note on a public-repo log (§8), the **friends space** for a friends-only note (§13) |
| `at.stim.tv.settings` | ours | record | *(all optional)* `diaryLocation` (open: `repo`, `space`), `noteVisibility` (open: `public`, `friends`, `private`), `displayName` (≤64 graphemes / 640 bytes) | `literal:self` | **public repo, always** — says where the diary and notes live, never their content (see §8), and the name tvlog shows for the account (§14) |
| `at.stim.tv.watchlistItem` | ours | record | `tmdbId*`, `mediaType*` (open: `movie`, `tv`; written as `tv`), `title*`, `addedAt*` / `posterUrl`, `year` | `any` (code uses `tmdb-<id>`) | **shared watchlist space only** — never written to the public repo (see §2) |
| `at.stim.tv.favorite` | ours | record | `tmdbId*`, `createdAt*` / `title`, `posterUrl`, `position` (order key, ≤64) | `any` (code uses `<tmdbId>`; legacy season/episode records use the keys below) | **public repo, always** — also for a space-diary account (see §9, §16) |
| `at.stim.tv.favoriteSeason` | ours | record | `tmdbId*`, `season*` (≥0), `createdAt*` / `title`, `posterUrl` | `any` (code uses `<tmdbId>-s<season>`) | **public repo, always** (§16) |
| `at.stim.tv.favoriteEpisode` | ours | record | `tmdbId*`, `season*`, `episode*` (≥0), `createdAt*` / `title`, `posterUrl` | `any` (code uses `<tmdbId>-s<season>e<episode>`) | **public repo, always** (§16) |
| `at.stim.tv.follow` | ours | record | `subject*` (did), `createdAt*` | `any` (code uses the subject's DID with `%` → `~`) | **public repo, always** (see §12) |
| `at.stim.tv.like` | ours | record | `subject*` (strongRef: the liked log), `createdAt*` | `any` (code: base32 of SHA-256 of the subject's at-uri, first 128 bits, 26 chars) | a public note's like: the liker's **public repo**; a friends-only note's: the liker's **friends space** (see §17) |
| `at.stim.tv.reply` | ours | record | `subject*` (strongRef: the log), `text*` (1–1000 graphemes), `createdAt*` | `tid` | a public note's reply: the replier's **public repo**; a friends-only note's: the replier's **friends space** (see §18) |
| `at.stim.tv.rating` | ours | record | `tmdbId*`, `createdAt*` / `season`, `episode`, `rating` (1–10), `finishedAt`, `finishedAtPrecision`, `review`, `title`, `updatedAt` | `any` (code uses `<tmdbId>` / `<tmdbId>-s<season>`) | **public repo, always** (see §19) |
| `at.stim.tv.diary` | ours | space type | `collections: [at.stim.tv.log, at.stim.tv.note, at.stim.tv.list, at.stim.tv.listItem]`, `key: literal:diary` | skey `diary` (one per owner) | space definition; published as a schema record on the authority repo |
| `at.stim.tv.friends` | ours | space type | `collections: [at.stim.tv.note, at.stim.tv.list, at.stim.tv.listItem, at.stim.tv.like, at.stim.tv.reply]`, `key: literal:friends` | skey `friends` (one per owner) | space definition; published as a schema record on the authority repo. Friends-only notes (§13) and lists (§15); members are the owner's tvlog mutuals, kept in step by tvlog |
| `at.stim.tv.watchlist` | ours | space type | `collections: [at.stim.tv.watchlistItem]`, `key: literal:watchlist` | skey `watchlist` (one per owner) | space definition; published as a schema record on the authority repo |
| `at.stim.tv.permissions` | ours | permission-set | 3 `space` permissions (diary: `log` + `note` + `list` + `listItem`; friends: `note` + `list` + `listItem` + `like` + `reply`; watchlist: `watchlistItem`) | rkey = the NSID when published | authority repo, collection `com.atproto.lexicon.schema` (see §3) |
| `at.stim.tv.authApp` | ours | permission-set | 1 `repo` permission: the eleven public-repo collections (`follow` since §12, `favoriteSeason` / `favoriteEpisode` since §16, `like` since §17, `reply` since §18, `rating` since §19) | rkey = the NSID when published | authority repo; requested only with `TVLOG_OAUTH_INCLUDE=on` (§11, §12) |
| `at.stim.tv.party` | ours | space type | *(planned — not yet in `lexicons/`)* | skey = per-party `tid` | **planned**, see §3 and [watch-parties-v1](./plans/watch-parties-v1.md) |

### How routing decides "where it lives"

The public-repo vs space decision is made in exactly one place — `src/lib/atproto/routing.ts` — and the record helpers take the resolved routing without re-deriving it. Since the private-notes change (§8) it keys off the account's **diary mode** (`src/lib/atproto/diaryMode.ts`): its public `at.stim.tv.settings/self` record, read without auth and cached in the session for 5 minutes, or with no record the host list in `spaces-hosts.ts`. A capable PDS alone routes nothing into a space.

- **Shelf** (`at.stim.tv.list` + `listItem`) → **always the public repo.** The shelf write helpers hardcode `PUBLIC_REPO`; there is no space route for the shelf. A **custom list** (§10, the same two collections) lives where its owner put it: the public repo, the friends space or the diary space (§15); its writes go to that home (`src/lib/ownLists.ts` `homeDest`), decided per list, not by routing.
- **Diary** (`at.stim.tv.log`) → the **diary space** iff the mode's `diaryLocation` is `space` (today: accounts on a host in `spaces-hosts.ts` with no settings record, by the host-list fallback), failing closed (`SpacesUnavailableError`) when spaces can't be confirmed; otherwise the public repo. A space-diary account's diary space is auto-ensured at sign-in (`initSpacesForSession` → `ensureDiarySpace`).
- **Notes** (`routing.notes`) → inside the log (`inline`), or, with `noteVisibility: private` on a public-repo diary, an `at.stim.tv.note` in the diary space (`private`); `unavailable` (note writes refused) when the mode couldn't be read and nothing was known before. See §8.
- **Favorites** (`at.stim.tv.favorite`, `.favoriteSeason`, `.favoriteEpisode`) → **always the public repo**, whatever the diary mode (`src/lib/atproto/favorites.ts` hardcodes `PUBLIC_REPO`, like the shelf).
- **Follows** (`at.stim.tv.follow`) → **always the public repo** too (`src/lib/atproto/follows.ts`; §12).
- **Watchlist** → the **shared watchlist space** iff `spacesCapable === true` **and** the watchlist space exists (`watchlistSpaceExists` probe). The watchlist space is opt-in — the owner creates it — so its existence gates routing. A probe failure falls back to public rather than breaking the request.

## 2. The public/private taxonomy

Three audiences, three homes. The rule is an audience taxonomy, not a schema one: *private is a location, not a shape.*

**Shelf — public, always.** The list + listItem records (`at.stim.tv.list` / `.listItem`; Popfeed's until December 2026, §11) go to the user's public repo unconditionally (posters are TMDB `posterUrl`s; tvlog uploads nothing). Any app that reads them sees the user's shelves; the field names are Popfeed's, so a Popfeed-aware reader maps them mechanically. "Watched" status is expressed by *which* shelf an item sits on (`currently_watching_tv_shows`, `watched_tv_shows`, `tv_show_watchlist`), not a status field.

**Diary — the public repo by default; the user's own space for a space-diary account.** (Notes alone can be private; see §8.) `at.stim.tv.log` carries the per-play commentary the shelf can't hold: `watchedAt`, `tags`, `note`, `rewatch`, and TV `season`/`episode`. On a spaces-capable account these records live in the single-writer **diary space** (owner writes, friends are members/readers); on bsky.social they fall back to the public repo. Crucially the **record shape is identical either way** — only the location changes. (See the [discrepancy note](#5-accuracy-notes-code-vs-docs) on "mood," which the diary space *description* advertises but the record has no field for.)

**Shared watchlist — the shared watchlist space when it exists.** Here the split is sharper: the *concept* of "a show I mean to watch" has **two different record types depending on route**, not one shape in two places:

- In a **shared watchlist space**, an add is a `at.stim.tv.watchlistItem` — a lightweight per-show record written into the adding member's own space-repo, keyed `tmdb-<id>` so adds are idempotent. Any member can add; every member sees the union (a cross-member read sweeps each member's repo and dedupes by `tmdbId`, keeping the earliest add). Removing an entry removes only *your own* — another member's entry keeps the show on the shared list.
- In **public mode** (no watchlist space), a watchlist add is instead an `at.stim.tv.listItem` on the `tv_show_watchlist` shelf, at the show's key (`<tmdbId>`). This is the same shelf machinery, and logging the show's first episode moves that same record in place (same key) from `tv_show_watchlist` into `currently_watching_tv_shows`. Unifying the two record types was considered and rejected (§11).

So `at.stim.tv.watchlistItem` is **never** written to the public repo, and the public watchlist is **never** a `watchlistItem` record. This asymmetry (watch = one shape, two locations; watchlist = two shapes, two locations) is worth keeping in mind when reasoning about a given account's repo.

### The cross-boundary strongRef

Every `at.stim.tv.log` record the app writes carries `subject`, a `com.atproto.repo.strongRef` (URI + CID) pointing at the shelf `at.stim.tv.listItem` for that work (logs written before December 2026 point at the old `social.popfeed.feed.listItem`; nothing reads `subject`, so those stay as they are, §11). On a spaces-capable account the watch record lives in the **private diary space** while its subject listItem lives in the **public repo** — so the strongRef crosses the privacy boundary, pointing *out* of the space into public data.

What this reveals to a public observer: only that the shelf item exists (which was already public — the whole point of the shelf). It does **not** reveal the diary commentary. The reference runs private→public, not the reverse; there is no pointer from the public listItem back to the diary entry, and a non-member cannot read the diary space at all. The `tmdbId`/`mediaType` (+ `season`/`episode`) on the watch record are what identify the work; `subject` is optional in the lexicon since 2026-12-05 and no reader depends on it (see [§7](#7-pre-launch-schema-relaxations-2026-12-05)). Note that on a **public-repo** diary (every non-allowlisted account, Bluesky-hosted ones included) none of this is private: the diary records themselves are public, and the sign-in page and Settings say so.

```mermaid
flowchart LR
  subgraph pub ["Public repo (anyone can read)"]
    LIST["at.stim.tv.list"]
    ITEM["at.stim.tv.listItem<br/>key &lt;tmdbId&gt; · posterUrl (TMDB)"]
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
| `at.stim.tv.friends` | fixed `friends` (one per owner) | owner only | owner + members (= the owner's tvlog mutuals, kept by tvlog) | built, not published (§13) |
| `at.stim.tv.party` | per-party `tid` (many per host) | host writes the event; each member writes their own RSVP/comments | members | **planned** ([watch-parties-v1](./plans/watch-parties-v1.md)) |

Discovery is deterministic for the two shipped types: fixed `(type, skey)` conventions mean "does it exist" is a `getSpace` by URI, never a `listSpaces` scan. The planned party type breaks that pattern deliberately — one space per party at a generated `tid` skey — and would carry four collections (the `community.lexicon.calendar.event` + `rsvp` records reused verbatim, plus `at.stim.tv.watchParty` and `.partyComment` sidecars). It is groundwork only: no lexicon file, no permission-set entry, and no code exist for it yet.

Spaces do **not** validate app lexicons (`validationStatus: "unknown"`) — schema conformance is client discipline only. That is why the record-type lexicons in `lexicons/` are for reference and codegen, not enforcement.

### The permission set

`at.stim.tv.permissions` is a `permission-set` with one `space` permission per space type (diary, watchlist, and since §13 friends). Each grants, on its space type: `action: [read, create, update, delete]` on the type's collections (the diary's are `at.stim.tv.log` and, since the private-notes change, `at.stim.tv.note`), and `manage: [create, update, delete]` for space/membership lifecycle.

- **Why skey-specific (`skey: "diary"` / `"watchlist"`).** The grant is scoped to the exact fixed skey each space uses, matching `spaces.ts`. A wildcard `skey: "*"` would also work (there is one space per type per owner), so this is a tightening choice, not a requirement.
- **Why `authority: "*"`.** `authority` is the *owner DID whose spaces the token may act on*. tvlog is social: a user reads a friend's diary and co-writes a shared watchlist **owned by another member**, and every such cross-owner operation asserts against the owner's DID. `authority: "self"` resolves to the caller's own DID and would never match another owner, breaking friend-reads and shared writes — so both entries need `"*"`. The owner's PDS still enforces membership independently, and `manage` operations additionally call `assertSpaceOwner`, so holding the grant never lets a member manage someone else's space.

`transition:generic` (the scope the default client asked for until December 2026, which older sessions still carry) grants **no** space access at all — it is explicitly overridden to grant nothing for spaces. Neither does the default client's narrow scope, which has no space grant. That is why the capability probe reports "capable but unauthorized" for a default-client token, and why reaching spaces requires an OAuth token minted through a client that declares `include:at.stim.tv.permissions`. App-password sessions can't reach spaces at all (see "Spaces beta" below).

### The OAuth scopes

Both clients' scope strings live in `src/lib/atproto/scopes.ts` and are checked by `node scripts/oauth-scope-check.ts` (grammar via `@atproto/oauth-scopes`, every collection the app writes, no `transition:`/`rpc:` grant).

| Client | Scope |
|---|---|
| default (`client-metadata.json`) | `atproto repo:at.stim.tv.log repo:at.stim.tv.settings repo:at.stim.tv.favorite repo:at.stim.tv.list repo:at.stim.tv.listItem repo:at.stim.tv.follow repo:at.stim.tv.favoriteSeason repo:at.stim.tv.favoriteEpisode repo:at.stim.tv.like repo:at.stim.tv.reply repo:at.stim.tv.rating` (`PUBLIC_REPO_COLLECTIONS`) |
| spaces (`spaces-client-metadata.json`) | the same plus `include:at.stim.tv.permissions` |
| default, `TVLOG_OAUTH_INCLUDE=on` | asks for `atproto include:at.stim.tv.authApp` (metadata declares both forms; falls back to the explicit string on `invalid_scope`) |
| spaces, `TVLOG_OAUTH_INCLUDE=on` | asks for `atproto include:at.stim.tv.permissions include:at.stim.tv.authApp` (same fallback) |

- `repo:<nsid>` (all actions) for each public-repo collection the app writes; `putRecord` needs both create and update. Every one is tvlog's own; the Popfeed grants were dropped when the lists moved (§11), so a session granted before that is asked to sign in again.
- No grant on the pre-rename collections (`computer.sims.log.watch`, `at.stim.tv.watch`). The first narrow release asked for `?action=delete` on both for the rename migration (§6); no real account has records there, so it was dropped. The appview checks the token's granted scope (`scopeCanDeleteLegacy`) and, without the grant, doesn't start the move at all: no PDS call, no log line, nothing recorded. Old-name records stay in the repo and are not shown (the app reads only `at.stim.tv.log`).
- No `blob` grant: tvlog uploads nothing. Shelf posters are TMDB URLs (`posterUrl`, w500); the copy from Popfeed carries no blob (§11).
- No read grants (public repo reads aren't scope-gated) and no `rpc:` grant (profiles and follows are read from the public appview without the user's token).
- The authorization server only accepts requested tokens that appear verbatim in the client metadata's `scope`, and the SDK requests exactly that string. A changed string applies to new sign-ins only; a refresh keeps the scope of the original grant.
- `PREVIOUS_OAUTH_SCOPE` / `PREVIOUS_SPACES_OAUTH_SCOPE` hold what the previous release's metadata declared (since §18: the nine-collection strings production requested at main `8e8f920`, without `repo:at.stim.tv.reply`; at §16 and §17 the six-collection strings, without `repo:at.stim.tv.favoriteSeason`, `.favoriteEpisode` and `.like`; at §12 the five-collection strings, without `repo:at.stim.tv.follow`; before that, the Popfeed-grant strings). Right after a deploy an authorization server may still serve that metadata from its cache (10 minutes on the reference provider) and refuse the new scope with `invalid_scope`; `authorizeWithFallback` walks `clientScopes(tag)`: the request, then its fallbacks (the explicit scopes when the include form was refused, then the previous string, which only that old metadata declares). A token from the previous-string retry lacks the newest grant (now: replies), and the app asks for a fresh sign-in where that grant is needed (now: the reply composer only). Set them to the live strings whenever a scope changes. Note that since §12 only *added* a token, the previous string is no longer undeclared by the new metadata (the retry could also succeed against it); that is acceptable only because a token without the follow grant is handled at the button and the previous string is tried last (`scripts/oauth-scope-check.ts` pins this).
- Identity on the consent screen: the metadata declares `client_name: "tvlog"` and `logo_uri` (the 192px app icon on the same host), but the reference consent UI shows them only for clients the server marks trusted; otherwise the title is the client_id URL (just the host when the client_id is the conventional `https://<host>/oauth-client-metadata.json`), and "Technical details" always shows the full client_id. No `tos_uri`/`policy_uri`: the "terms of service and privacy policy" line then renders as plain unlinked text.

### The resolution chain

When a spaces PDS sees `include:at.stim.tv.permissions` in a scope, it resolves the set like this:

1. **DNS authority.** TXT lookup on `_lexicon.tv.stim.at` (the NSID authority is the DNS-ordered domain: `at.stim.tv.permissions` → `tv.stim.at`). The single `did=` line names the **authority DID** — a dedicated lexicon account kept by the owner. Any account works; the resolver only needs a signed, sync-fetchable repo.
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
2. **Republish** with `scripts/publish-lexicons.mjs`, signed in as the authority account (the handle prompt defaults to it; the password is read from stdin only). It writes each `at.stim.tv.*` lexicon as a `com.atproto.lexicon.schema` record (rkey = the NSID) to the authority repo. The `social.popfeed.*` files are skipped — they belong to a different authority. Publishing is **idempotent**: the script digests the existing record and prints `unchanged` when the doc matches, `published` when it writes. `--dry-run` prints the plan and the DNS TXT record the authority owner must create, with no network calls.
3. **Decide whether users must re-consent:**
   - **Re-consent required** for changes to the **permission set that affect granted scope** — new/changed space permissions, collections, actions, or `manage` ops. A token carries the permissions *resolved at issuance*, so existing sessions keep the old grants until the user re-authorizes through the spaces client. Republish the set (and any new space-type lexicon) **before** the next spaces login: an unresolvable permission set hard-fails the authorization request.
   - **No re-consent** for changes that are documentation only — edits to the **record-shape lexicons** (`at.stim.tv.log`, `.watchlistItem`). Spaces don't validate lexicons, so these files never gate a runtime write; they exist for humans and codegen. Editing them changes nothing users have consented to.

> Note: the script publishes **all** `at.stim.tv.*` files it finds — currently eighteen (eight before `list`, `listItem` and `authApp`; `follow` since §12, `favoriteSeason` / `favoriteEpisode` since §16, `like` since §17, `reply` since §18, `rating` since §19), including the record-shape lexicons — but OAuth resolution only *consumes* the permission sets (`permissions`, and `authApp` when `TVLOG_OAUTH_INCLUDE=on`) and the `diary`/`watchlist` space types. Publishing the record-shape schemas is harmless (extra, unreferenced schema records), just broader than the resolver needs.

## 5. Accuracy notes (code vs docs)

Where a plan or a description disagrees with the code, the code is authoritative. The discrepancies found while writing this:

- **"mood" was advertised but never modeled.** The `at.stim.tv.diary` space description used to say "tags, notes, and mood" (fixed with the private-notes change); `spaces-v1.md` still lists *mood* as a diary field, but `at.stim.tv.log` has no `mood` property — the per-play fields are `tags`, `note`, `rewatch`, `season`, `episode`, `watchedAt`. Treat "mood" as aspirational copy, not a field.
- **The "ships without a lexicon file" comment is stale.** `records.ts` says `at.stim.tv.watchlistItem` "ships without a lexicon file" (because spaces don't validate). A `lexicons/at.stim.tv.watchlistItem.json` file *does* exist now (as does one for `watch`), and `publish-lexicons.mjs` publishes it. The claim that spaces don't validate is still true; the "no file" half is outdated.
- **Space URIs are `at:space/…` (beta), not `at://…/space/…` or `ats://…`.** `space-uri.ts` emits `at:space/<did>/<type>/<skey>[/<writer-did>/<collection>/<rkey>]` and parses the alpha forms for stored values. `watch-parties-v1.md` sketches use `ats://…` and `spaces-v1.md` calls the scheme unsettled; both predate the beta.
- **The movie list types are not in the code.** tvlog is TV only: the `ListType` union and `LIST_NAMES` hold only the three TV list types, and nothing writes `watched_movies` or `movie_watchlist`. The only watchlist list type created is `tv_show_watchlist`. (`tv_show_watchlist` itself is our own coinage, not a value seen in live Popfeed repos; it stays the shelf's `listType` and record key in `at.stim.tv.list`.)

### Determinable only from plans, not code

- The **party** space type, its collections, and its permission-set entry exist only in `watch-parties-v1.md` — no lexicon file, permission entry, or implementation is in the repo yet.
- Whether spike accounts also write the **public shelf** was left open by `spaces-oauth-scopes.md`; it is settled now: both clients carry the granular `repo:` grants for it (§3, "The OAuth scopes").

## 6. Renamed from `computer.sims.log.*` on 2026-12-01

The app's own lexicons moved from `computer.sims.log.*` (authority `log.sims.computer`) to `at.stim.tv.*` (authority `tv.stim.at`, published by a dedicated lexicon account). The diary record `computer.sims.log.watch` became **`at.stim.tv.log`**; the other names after the last dot are unchanged: `watchlistItem`, `diary`, `watchlist`, `permissions` (and the planned `party`, `watchParty`, `partyComment`). The first cut of the rename (commit `acefd3b`, deployed briefly) named the record `at.stim.tv.watch`; records written under that short-lived name are migrated too. It was a clean cut: the app reads and writes only the new names, and the OAuth spaces scope is now `include:at.stim.tv.permissions`. Neither OAuth client asks for a grant on the two old collections any more (§3, "The OAuth scopes"), so the move only runs for a `transition:generic` session or a token from the release that asked for them; records still under the old names are not shown.

**Left in place, on purpose:** the old `computer.sims.log.*` schema records in the old authority repo (the owner's account) and the `_lexicon.log.sims.computer` TXT record. Nothing in the app needs them any more; they just keep old references resolvable.

**Moving existing records: retired (December 2026).** From 2026-12-01 a one-time background move (`lexiconMigration.ts`) re-wrote an account's `computer.sims.log.watch` / `at.stim.tv.watch` records as `at.stim.tv.log` (same rkey, old copy deleted in the same `applyWrites`). Neither OAuth client has asked for delete rights on the old collections since the narrow scopes, so it could only run for `transition:generic` sessions, and no real account had records there. It was removed with the move of the lists (§11): the code, its check, the appview's `purgeRenamed`, and the `migrating` readiness gate. Records still under the old names stay in the repo, unread; appview schema v7 drops any indexed rows for them.

## 7. Pre-launch schema relaxations (2026-12-05)

Made before other people's records exist, because atproto lexicon evolution only allows loosening a schema in ways old readers already tolerate: new fields must be optional, and a required field, a constraint or a closed `enum` can't be relaxed once records are out there.

- **`mediaType` is `knownValues`, not `enum`** (in `at.stim.tv.log` and `at.stim.tv.watchlistItem`; same two values, `movie` and `tv`). A closed enum could never grow (an episode-less "special", anime, books, …) without a new NSID. The schema keeps both values; the app itself is TV only, writing `tv` and treating `movie` like any value it doesn't use (`src/lib/mediaType.ts`). Readers skip a record whose `mediaType` isn't `tv` rather than guess: `toWatchRecord` (`records.ts`) returns null and its callers drop it, `deriveWatch`/`deriveWatchlistItem` (`appview/derive.ts`) index no row for it, `toEpisodeWatch` (`watchIndex.ts`) already took only `tv`, and the shared-watchlist read takes only `tv` entries. Before this a non-`tv` value read as a movie.
- **`subject` is optional** on `at.stim.tv.log`. The app still writes it on every log, but it points at a listItem that is re-written in place, moved between lists and can be deleted, so it is a hint that may be stale, not an identity. Readers already identify the work by `tmdbId` + `mediaType` + `season`/`episode`; the only reader of `subject` (the appview's nullable `subject_uri`) tolerates its absence.
- **`watchedAt` is optional** on `at.stim.tv.log` (2026-12-06; `createdAt` stays required). "I watched that years ago, just mark it" is a real log with no honest date, and a required field would force a fake one (the import used to carry Trakt's 1970 placeholders through). Absent means watched, date unknown: counted as watched everywhere, on no timeline, earlier than any dated watch. Readers already mapped a missing value to `""` / `watched_ms 0`; see `docs/records.md` for the rules.
- **`watchedAtPrecision`** (optional, `knownValues` `year` / `month` / `day`), also 2026-12-06, for a watch known only to the day, month or year. A separate precision field rather than a partial-date string ("2019", "2019-03") because `watchedAt` stays a sortable `datetime` every existing reader already understands: an old reader just sees the period's start (local Jan 1 / the 1st / midnight) and orders it correctly; only the formatting and the stats need to know. Rules in `docs/records.md`.
- **`note` allows 3000 graphemes / 30000 bytes** (was 300 / 3000), also 2026-12-06. A cap can't be raised once other people's apps enforce it, and a longer review-style note is plausible; the app's own editors stopped at 300 then and stop at 1000 now (`MAX_NOTE_GRAPHEMES`), and no reader truncates.

All five are documentation-only changes in the sense of §4: no re-consent, and nothing at runtime validates against these files. Republish them with `scripts/publish-lexicons.mjs`; on their own the two record lexicons print `published` and the other three `unchanged`, but publishing together with §8's lexicons also republishes the permission set and the diary space type (see §8's deploy order).

## 8. Private notes and the settings record (December 2026)

Logs are public by default on every PDS. An account whose PDS supports spaces can keep just its **notes** private: the note text goes to an `at.stim.tv.note` record in the account's diary space (`at.stim.tv.diary`, skey `diary`) under **the same rkey as the public log**, and the public `at.stim.tv.log` carries no `note`. The default is chosen in Settings and stored in the user's own PDS as the public record `at.stim.tv.settings/self`; once private notes are on with the current sign-in, each note can also be made public or private where it is written (see [Architecture → Private notes](./notes.md#private-notes)), with no lexicon change: a note simply lives in one home or the other:

| `diaryLocation` | `noteVisibility` | Logs | Note text |
|---|---|---|---|
| `repo` (or no record, host not allowlisted) | `public` | public repo | inside the log (`note`) |
| `repo` | `private` | public repo, no `note` | `at.stim.tv.note` in the diary space, same rkey |
| `space` (or no record, host on the `spaces-hosts.ts` allowlist) | (moot) | diary space | inside the log, in the space |

- **The settings record is public on purpose**: the login route reads it without auth to pick the OAuth client, and it says only where things live. An unknown `diaryLocation` reads as `space` and an unknown `noteVisibility` as `private` (fail closed).
- **`at.stim.tv.note` shape**: `text` (≤ 3000 graphemes / 30000 bytes, matching the raised log-note cap; the app's editors stop at 1000), `createdAt`, optional `log` (the public log's at-uri), `tmdbId`/`mediaType`/`season`/`episode` copied from the log so a note can be understood on its own, `updatedAt` on edits. `key: any` leaves room for notes that annotate something other than one log; the app only writes rkey = log rkey.
- **What a public observer learns**: that the account keeps private notes (the settings record), and nothing about which logs have one. A note written while notes were public stays in that log's public history; making notes private later (or editing such a note while private) removes it from the current record but cannot recall copies already served.
- **Re-consent**: adding `at.stim.tv.note` to the diary permission (and the space type's collections) changes granted scope, so the permission set must be republished **before** any account turns private notes on (see §4). Whole-diary accounts write no note records and do not need to re-consent.
- **Mode resolution and fail-closed** (`diaryMode.ts`): a clean `RecordNotFound` means "no record" (host list decides); any other failure keeps the last mode read successfully (session cookie or process), however old, so a private mode is never downgraded by a failed read. With nothing known and an unlisted host the mode is public but *unverified*: note writes are refused, and if the session's token came from the spaces client every diary operation is refused, since that account chose a space for something.
- **OAuth client**: the login route reads the settings record (unauthenticated) and picks the spaces client for `diaryLocation: space` or `noteVisibility: private`, the host list when there's no record or the read fails. Turning private notes on re-authorizes the signed-in account through the spaces client (`/api/auth/upgrade`); the callback runs the authenticated probe, ensures the diary space, checks the token's grant covers `at.stim.tv.note`, and only then writes `noteVisibility: private`. The spaces client's scope therefore carries every public-repo grant too (`repo:at.stim.tv.log`, `.settings`, `.favorite`, `.list`, `.listItem`), because its token replaces the default client's for that DID.
- **Writes** (`privateNotes.ts`): create picks the log's rkey (a TID) and writes the space note first, then the shelf and the public log without `note`; a failed space write saves nothing. Edit writes (or deletes) the space note first, then rewrites the public log without any older public `note`. Delete removes the public log, then the note (best effort). A note kept private stays private when edited after the setting is turned off (as long as the session reaches the space). The catch-up and import paths write no notes.
- **Reads**: the signed-in owner's own pages overlay private notes onto logs by rkey (`withPrivateNotes` in `appview/readers.ts`); an orphan note is never shown. See [Architecture → Private notes](./notes.md#private-notes).

**Deploy order.** (1) Publish the lexicons (`scripts/publish-lexicons.mjs`: the permission set and the diary space type change; `note` and `settings` are new). (2) Deploy. Whole-diary accounts' existing spaces sessions don't need to re-consent (they write no `at.stim.tv.note` and no public `at.stim.tv.log`/`settings`); a new consent (any sign-in through the spaces client) picks up the new grants. If the app is deployed before the permission set is republished, turning private notes on ends with "didn't give tvlog access to a private space" (the grant check finds no `at.stim.tv.note` in the token) and the setting stays public; nothing is written publicly.


## 9. Favorites (December 2026)

> **Since §16** a favorite season or episode has its own collection (`at.stim.tv.favoriteSeason` / `.favoriteEpisode`), `at.stim.tv.favorite` holds shows only (no `season`/`episode` in its schema), and a favorite show may carry a `position`. What follows is the original design; legacy season/episode records in `at.stim.tv.favorite` are still read and are moved once per account.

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
- **Permission set.** `at.stim.tv.permissions` only lists *space* collections, and favorites never live in a space. Writing them needs `repo:at.stim.tv.favorite`, which both clients' scopes carry (and the `at.stim.tv.authApp` set, §11).
- **Deploy.** Publish the new lexicon with `scripts/publish-lexicons.mjs` (documentation only, in §4's sense: nothing validates against it and no re-consent follows from the file itself).

## 10. Custom lists (December 2026)

Users group shows into their own named lists ("Comfort rewatch", a separate TV watchlist they kept on Trakt). A custom list is an `at.stim.tv.list` with `listType: "default"` (Popfeed's value for a user-made list, kept) and each show on it an `at.stim.tv.listItem` with no `listType`. (They shipped on 2026-12-07 as Popfeed `social.popfeed.feed.list` / `.listItem` records and moved a day later, §11.)

```json
// at.stim.tv.list, key: a TID
{ "$type": "at.stim.tv.list", "name": "Comfort rewatch", "listType": "default",
  "createdAt": "2026-12-07T…" }
// at.stim.tv.listItem, key "<listRkey>-<tmdbId>": one per (list, show)
{ "$type": "at.stim.tv.listItem", "creativeWorkType": "tv_show",
  "identifiers": { "tmdbId": "1396", "imdbId": "tt0903747" },
  "listUri": "at://did:plc:…/at.stim.tv.list/3n…", "title": "Breaking Bad",
  "posterUrl": "https://image.tmdb.org/t/p/w500/…", "releaseDate": "…", "genres": [ … ],
  "mainCredit": "AMC", "mainCreditRole": "network", "addedAt": "…" }
```

- **Telling them apart** (`src/lib/lists.ts`, the one rule every reader applies). A list is a **shelf** when its `listType` is one of the three TV shelf types, **custom** when its `listType` is `"default"` or absent; anything else is neither, and tvlog leaves it alone. A listItem is a **shelf item** only when its `listType` is a shelf type (`isShelfItem`); a custom-list item has none and belongs to the list its `listUri` names.
- **The shelf machinery never sees a custom item.** `records.ts` `matchesWork` (logging, watchlist add/remove, the show's watched episodes, unwatch, the show page's state) and the importer's shelf index match shelf items only, and shelf items live at a different key (`<tmdbId>`) from custom ones (`<listRkey>-<tmdbId>`). A show can be on its shelf and on any number of custom lists, one item each, with no `watchedEpisodes` on the custom ones (episodes live on the shelf item).
- **Keys make the writes idempotent.** "Is this show on the list" is one `getRecord` at `<listRkey>-<tmdbId>`, an add a create at that key (nothing written when it is there), a remove a delete of it. Deleting a list deletes its items first (found by their `listUri`), then the list.
- **Posters** are TMDB URLs (`posterUrl`, w500), not uploaded blobs.
- **No order field.** tvlog orders a list newest-added first by `addedAt` (the import keeps Trakt's `listed_at`). Nothing rewrites the list record when items change, so adding/removing a show is one write.
- **Names**: whitespace collapsed, 1–100 characters (the lexicon's `maxLength`), unique per account ignoring case (so the import can match by name). **Limits**: 50 custom lists per account, 500 shows per list (`MAX_CUSTOM_LISTS`, `MAX_LIST_ITEMS`).
- **Public by default.** Since §15 a custom list can be made Friends or Private; until then they were always public, like the shelves. A list that was private on Trakt becomes a public list here (the import preview says so), unless an existing Friends or Private list has its name: then its new shows go into that list, in its home.

## 11. Own lists (December 2026)

On 2026-12-08 the shelves (Currently Watching, Watched Shows, TV Watchlist) and the custom lists moved from Popfeed's `social.popfeed.feed.list` / `.listItem` to tvlog's own **`at.stim.tv.list`** / **`at.stim.tv.listItem`**. Why: tvlog wants to own its data model (Popfeed's schemas and appview are closed and change under us: its published `listItem` has since grown `status`, `startedAt`, `sourceLogUri`), and with every collection under `at.stim.tv.*` the consent screen names only tvlog's own data and can collapse into a single permission set. Popfeed visibility was given up knowingly: its appview did index tvlog's list records (verified 2026-12-08); a mirror could restore that later (below).

### Is there a way to mark one lexicon "compatible" with another?

No, not in atproto today. Researched 2026-12-08:

- **Shipped:** the lexicon spec has no alias, equivalence or compatibility declaration. Lexicon resolution (`_lexicon` DNS TXT + `com.atproto.lexicon.schema` records) publishes schemas only. Readers must ignore unknown fields, and unions are open, so apps can embed or add to each other's records, and the recommended way to extend another app's record is a **sidecar** record in your own namespace (same rkey or a strongRef), which is what `at.stim.tv.log` was to the Popfeed listItem.
- **Proposals only:** schema "lenses" (Cambria-style translation between lexicons) have been discussed; Panproto is a community lens engine that parses lexicons. No appview consumes either.
- **Shared community schemas:** lexicon.community has calendar, bookmarks, location, likes, book editions/reviews. Nothing for TV, lists or watch logs.

So the practical form of "compatible" is **the same field names and shapes**, which makes a mapping or a mirror mechanical. That is what the new records do.

### The records

`lexicons/at.stim.tv.list.json` and `lexicons/at.stim.tv.listItem.json` (descriptions trimmed):

```json
{ "lexicon": 1, "id": "at.stim.tv.list", "defs": { "main": { "type": "record", "key": "any", "record": {
  "type": "object", "required": ["name", "listType", "createdAt"], "properties": {
    "name":        { "type": "string", "maxLength": 100 },
    "listType":    { "type": "string", "maxLength": 50,
                     "knownValues": ["currently_watching_tv_shows", "watched_tv_shows", "tv_show_watchlist", "default"] },
    "description": { "type": "string", "maxLength": 500 },
    "createdAt":   { "type": "string", "format": "datetime" } } } } } }

{ "lexicon": 1, "id": "at.stim.tv.listItem", "defs": {
  "main": { "type": "record", "key": "any", "record": {
    "type": "object", "required": ["identifiers", "creativeWorkType", "listUri", "addedAt"], "properties": {
      "identifiers":      { "type": "ref", "ref": "#identifiers" },
      "creativeWorkType": { "type": "string", "knownValues": ["tv_show"] },
      "listUri":          { "type": "string", "format": "at-uri" },
      "listType":         { "type": "string", "maxLength": 50 },
      "title":            { "type": "string", "maxLength": 1000 },
      "posterUrl":        { "type": "string", "format": "uri" },
      "backdropUrl":      { "type": "string", "format": "uri" },
      "releaseDate":      { "type": "string" },
      "genres":           { "type": "array", "items": { "type": "string", "maxLength": 50 } },
      "mainCredit":       { "type": "string", "maxLength": 1000 },
      "mainCreditRole":   { "type": "string", "maxLength": 50 },
      "watchedEpisodes":  { "type": "array", "items": { "type": "ref", "ref": "#watchedEpisode" } },
      "addedAt":          { "type": "string", "format": "datetime" } } } },
  "identifiers":    { "type": "object", "required": ["tmdbId"],
                      "properties": { "tmdbId": { "type": "string" }, "imdbId": { "type": "string" } } },
  "watchedEpisode": { "type": "object", "required": ["seasonNumber", "episodeNumber"],
                      "properties": { "seasonNumber": { "type": "integer" }, "episodeNumber": { "type": "integer" },
                                      "tmdbId": { "type": "string" } } } } }
```

- **Record keys** (deterministic, so toggles are idempotent and need no search): a shelf list at its `listType` (`at.stim.tv.list/tv_show_watchlist`), a custom list at a TID; a show's **shelf item at `<tmdbId>`**, one per show across the three shelves (logging, the watchlist button and unwatching rewrite that one record in place), a custom-list item at `<listRkey>-<tmdbId>`. Readers don't require the key form (another writer's item at another key still shows), but tvlog's writes only ever touch the canonical key.
- **`watchedEpisodes` stays on the shelf item.** It is the set of episodes seen (the diary holds each play; an import or the watchlist "way back" can leave episodes on a watchlisted item, and unwatching removes one). The home's Next up grid, the show page's ticks and the watchlist's "N episodes seen" all read it from the one record, as before; deriving it from thousands of logs on every read was not worth the change. Same shape as Popfeed's.
- **TV only by schema**: `creativeWorkType` is open but only `tv_show` is written; readers skip any other value (as before, `isTvShowItem`). There is no movie list type.
- **Open for later fields**: every addition must be optional (§7). Candidates: Popfeed's `status` / `startedAt` / `completedAt`, a custom list's `description` in the UI.
- **Not unified with `at.stim.tv.watchlistItem`.** That record lives in the shared watchlist SPACE, written by every member into their own space repo and merged on read; it is a flat per-show entry with no list to point at (the space is the list), keyed `tmdb-<id>`, and named by the published permission set and space type, so changing it would mean re-consent for every spaces user. The public shelves need list membership, shelf moves and `watchedEpisodes`. Two shapes for two jobs; the shared-watchlist code is untouched.

### Field mapping to Popfeed

| `at.stim.tv.*` | `social.popfeed.feed.*` | Notes |
|---|---|---|
| list `name`, `listType`, `description`, `createdAt` | the same | `listType` values are Popfeed's (`default` for a user-made list; `tv_show_watchlist` is tvlog's coinage, Popfeed has none for TV) |
| (none) | list `authorDid`, `tags`, `ordered`, `itemOrder` | dropped: the repo is the author; tvlog orders by `addedAt` |
| listItem `identifiers.tmdbId`, `.imdbId` | `identifiers.tmdbId`, `.imdbId` | Popfeed's legacy `tmdbTvSeriesId` is read as `tmdbId` by the copy |
| listItem `creativeWorkType` (`tv_show`) | `creativeWorkType` | |
| listItem `listUri` | `listUri` | points at an `at.stim.tv.list`; a mirror rewrites it to the mirrored list's URI |
| listItem `listType` | `listType` | on shelf items only, as tvlog wrote Popfeed's |
| `title`, `posterUrl`, `backdropUrl`, `releaseDate`, `genres`, `mainCredit`, `mainCreditRole`, `addedAt` | the same | `mainCreditRole` is free text here (Popfeed: an enum that includes `network`) |
| `watchedEpisodes[{seasonNumber, episodeNumber, tmdbId}]` | the same | |
| (none) | `poster`, `backdrop` (blobs), `status`, `startedAt`, `completedAt`, `description`, `sourceLogUri`, `bookProgress`, `position` | not written by tvlog |
| record key `<tmdbId>` / `<listRkey>-<tmdbId>` | `tid` | |

The diary has a counterpart now, too: Popfeed published `social.popfeed.feed.log` ("one dated experience of a creative work": `identifiers` with `seasonNumber`/`episodeNumber`, `creativeWorkType: tv_episode`, `experiencedOn` as a local date, `isRevisit`, `tags`, `rating`, `historical` for backfills). `at.stim.tv.log` maps onto it approximately (`watchedAt` → `experiencedOn` as a date only; `rewatch` → `isRevisit`; precision and private notes have no counterpart). Not adopted; noted for a future mirror.

> **Late December 2026:** tvlog no longer copies and will not mirror. It reads an account's Popfeed TV records where they live and never writes a `social.popfeed.*` record ([records](./records.md#popfeed-read-where-it-lives)). The two sections below describe the mirror idea and the one-time copy as they were; records the copy made stay in those accounts.

### How a Popfeed mirror could be added (not built)

A one-way mirror would write, beside each own record, a `social.popfeed.feed.list` / `.listItem` with the mapped fields above (`$type` and `listUri` rewritten, shelf lists found or created by `listType`). It needs `repo:social.popfeed.feed.list` and `.listItem` back in the scopes (they can't go in tvlog's permission set: an include may only grant its own namespace), so the consent screen grows two Popfeed rows and users re-consent; a write path that writes both in one `applyWrites` (one commit), plus a reconcile for drift when Popfeed's app edits its copy; and a choice about the frozen snapshot (adopt the existing Popfeed records by `identifiers.tmdbId` rather than duplicating them). Best done as an opt-in Settings switch, off by default.

### The one-time copy (`src/lib/atproto/listCopy.ts`, rule in `src/lib/lists.ts` `planListCopy`)

**Copy only.** tvlog never writes, changes or deletes a `social.popfeed.*` record. People may use Popfeed itself, and tvlog can't tell its own custom lists from ones made in Popfeed; the old records stay there as a frozen snapshot (Popfeed keeps showing them as they were on the day of the copy, and later changes in either app don't cross over).

What is copied, from the account's Popfeed records (public reads, no scope needed):

- **The three TV shelves**, always (empty or not): they are also the mark that the copy has finished.
- **Every TV shelf item** (`creativeWorkType: tv_show`, a TV shelf `listType`, a usable TMDB id) as the show's shelf item at `<tmdbId>`, on the same shelf, with its `watchedEpisodes`. A show with two shelf items (another client's duplicate) gets one: the first in `listRecords` order (newest key) decides the shelf and display fields, as the shelf code always picked, and the episodes of all of them are merged so none is lost. Uploaded poster blobs are not carried; the `posterUrl` is (for the few items whose poster was uploaded, that URL is Bluesky's CDN link to the blob, which keeps working while the Popfeed record references it).
- **`default` lists** (or lists with no `listType`) **created on or after 2026-12-07** — tvlog could not make one before custom lists shipped that day, so anything older was made in Popfeed or elsewhere — **and whose items are all TV shows tvlog can show** (an empty one qualifies). Same record key; one item per (list, show) at `<listRkey>-<tmdbId>`, earliest add kept. A recent `default` list made in Popfeed itself and holding only TV shows would be copied too; that is harmless (it shows in tvlog, which is what such a user would want).
- **Skipped**: Popfeed's movie, book, game shelves and other list types (`favorites`, …), older `default` lists, `default` lists holding anything that isn't a TV show, and every movie item.

How it runs:

- **Items first, list records last**, as `applyWrites` creates at their deterministic keys (≤200 per call, sized to the bulk write budget, `paused` until the reset when it runs out, like the importer). "Has an `at.stim.tv.list` record" therefore means "finished". A run cut short carries on: item keys already written are skipped, so a re-run never duplicates. A finished account costs one one-record `listRecords` to confirm.
- **When**: in the background on the first signed-in request after deploy (`service.ts migrateLists`, recorded in `account_migrations` under `2026-12-08 social.popfeed.feed.list* -> at.stim.tv.list*`, retried at most every 15 minutes, `TVLOG_LIST_COPY=off` holds it), and in any case **before the account's first list write** (`ensureOwnLists`, the gate every shelf, watchlist, custom-list, unwatch and import write goes through), so a write never lands in a half-moved account.
- **Until it has run, nothing looks empty**: PDS-path list readers read `readListRecords`, which answers the account's own records once they exist and otherwise **exactly what the copy would write** (the same `planListCopy` over the Popfeed records, read only). The appview indexes only the new collections and its list readers wait for the account's own lists to be indexed (`readyListStore`); the diary keeps answering from the index meanwhile.
- **The owner's account** (counted read-only, 2026-12-08): 200 creates = 3 shelves + 2 custom lists, 156 shelf items (77 watching, 77 watched, 2 watchlist; 4,978 episodes) and 39 custom-list items; nothing skipped. One bulk batch plus the list batch.
- **Logs keep their old `subject`.** A log's `subject` strongRef points at the listItem as it was when the log was written: for logs before the move, a `social.popfeed.feed.listItem`. Nothing reads `subject` (readers identify the show by `tmdbId` + `season`/`episode`; the appview stores the URI but no query uses it), and the lexicon has always said it may be stale. Re-writing ~5,000 logs to change a pointer would cost an hour of write budget for nothing, so they stay. New logs point at the new `at.stim.tv.listItem`.

### Scopes, consent, and signed-in users after the deploy

- **New scope** (default client): `atproto repo:at.stim.tv.log repo:at.stim.tv.settings repo:at.stim.tv.favorite repo:at.stim.tv.list repo:at.stim.tv.listItem`; spaces client: the same with `include:at.stim.tv.permissions` after `atproto`. The reference consent screen shows them as five rows naming tvlog's collections (the "Technical details" list).
- **Single-include consent (`TVLOG_OAUTH_INCLUDE=on`, off by default).** `lexicons/at.stim.tv.authApp.json` is a permission set with one `repo` permission on the same five collections, `title: "tvlog"`, `detail: "Log what you watch, and keep your watchlist, lists, favorites and settings"`. A sign-in then asks for `atproto include:at.stim.tv.authApp` (spaces: plus `include:at.stim.tv.permissions`) and the consent screen shows one "tvlog" entry with that line, the expanded grants under "Technical details". Verified against `@atproto/oauth-scopes` 0.6.0 (`IncludeScope`): repo permissions are allowed in a set; every collection must sit under the set's own NSID authority (`at.stim.tv.`), which these do (a Popfeed collection would be silently dropped); the token carries the expanded `repo:` scopes, so the app's checks are unchanged. Risks, and why it is switchable: resolution is a network step (DNS `_lexicon.tv.stim.at` → the authority repo → a signed schema record) and a set that can't be resolved at authorization time (not cached) hard-fails it with `invalid_scope`; that is caught and retried with the explicit scopes (`authorizeWithFallback`), but a server that resolves yet behaves differently would not be. Bluesky's hosted entryway has not been confirmed to accept includes. Publish `at.stim.tv.authApp` first, test a real sign-in on bsky.social with the test account, then set `TVLOG_OAUTH_INCLUDE=on`. Upstream source suggests a refresh rebuilds a token's scope from the current set; unverified, so treat any change to the set as needing a new sign-in.
- **Existing sessions** were granted the old scope (the Popfeed collections, not `at.stim.tv.list*`), and a refresh keeps it, so the PDS would refuse their list writes. Handled up front: `scopeCanWriteLists` reads the session's granted scope (`getTokenInfo(false)`); `transition:generic` and app-password sessions can write anything and are never asked.
  1. They open the app after the deploy. Everything reads as before: the copy can't run for them, so the pages show the Popfeed records through the plan.
  2. A calm card at the top: "tvlog was updated. Your watchlist and lists now live in tvlog's own records. Sign in again once so tvlog can keep them." with **Sign in again** and **Later** (`src/components/ReauthPrompt.tsx`, asked once per page load from `/api/auth/scope`).
  3. **Sign in again** goes to `/api/auth/login?handle=<their DID>&next=<this page>`: straight to their server's consent screen for the same account (no typing), which shows the new grants once; the callback brings them back to the page they were on.
  4. The first signed-in request with the new token starts the copy in the background; their first list write would run it anyway. Pages switch to the copied records with identical content.
  - **Later** hides the card for the browser session. Logging an episode, a watchlist or list change, unwatching, deleting an episode's log or starting an import with the old token answers **403 `{ reauth: true }`** with `X-Tvlog-Reauth: 1` before anything is written (`ReauthRequiredError`, `src/lib/apiErrors.ts`, which also maps the PDS's own "Missing required scope" refusal the same way), and the card comes back.

### Deploy order

1. **Publish the lexicons** (`scripts/publish-lexicons.mjs`): `at.stim.tv.list`, `.listItem` (documentation only: nothing validates against them) and `at.stim.tv.authApp`. Only the permission set is load-bearing, and only once `TVLOG_OAUTH_INCLUDE=on`; publishing before the deploy is safe and simplest.
2. **Deploy** with `TVLOG_OAUTH_INCLUDE` unset. New sign-ins get the explicit at.stim.tv scopes; existing sessions see the card. The appview migrates its database to schema v7 on start (drops the Popfeed rows, re-reads each account on its next request).
3. **Optional:** test `include:at.stim.tv.authApp` against bsky.social with the test account, then set `TVLOG_OAUTH_INCLUDE=on` and restart.


## 12. Follows (December 2026)

People follow each other **on tvlog**, apart from Bluesky: following someone's TV diary is not following their posts, and nothing here ever writes `app.bsky.graph.follow` (or anything in `app.bsky.*` / `social.popfeed.*`). `lexicons/at.stim.tv.follow.json`:

```json
{ "lexicon": 1, "id": "at.stim.tv.follow", "defs": { "main": { "type": "record", "key": "any", "record": {
  "type": "object", "required": ["subject", "createdAt"], "properties": {
    "subject":   { "type": "string", "format": "did" },
    "createdAt": { "type": "string", "format": "datetime" } } } } } }
```

- **Record key = the subject's DID, made rkey-safe.** A DID's characters are `[A-Za-z0-9._:%-]`, a record key's `[A-Za-z0-9._:~-]`; the one that doesn't carry over is `%` (only in a percent-encoded did:web port or path), so the key is the DID with every `%` replaced by `~`, which no DID contains: one-to-one and reversible (`src/lib/follows.ts` `followRkey` / `didFromFollowRkey`). `did:plc:abc…` is its own key; `did:web:example.com%3A8443` is `did:web:example.com~3A8443`. So following is a `putRecord` at that key (idempotent: one record per subject, whatever is tapped), unfollowing a `deleteRecord`, and "does A follow B" one `getRecord` on A's repo. Readers ignore a record whose key isn't its subject's, and a self-follow.
- **Always public**, in the follower's public repo, whatever the diary mode: who you follow is public (like Bluesky follows). A follow says nothing about the diary; a followed account whose diary is in a private space still shows nothing on its profile.
- **No mutual record.** "Friends" (both follow each other) is computed: A's record for B and B's for A.
- **Scopes.** Both clients' explicit scopes gain `repo:at.stim.tv.follow`, and so does the `at.stim.tv.authApp` permission set (its `detail` now names follows). `PREVIOUS_*` moved to the five-collection strings (see §3).
- **Existing sessions** lack the grant and keep working for everything else. There is **no global card** for this: `/api/auth/scope` (which drives `ReauthPrompt`) asks only about the lists. Only when the user taps **Follow** and the write is refused for scope (`scopeCanFollow` on the granted scope before writing, or the PDS's own "Missing required scope") does `/api/follow` answer **403 `{ reauth: true }` without the `X-Tvlog-Reauth` header**, and the button shows "Sign in again to follow. **Sign in**". That goes through `/api/auth/login?handle=<their DID>&next=<this profile>` (the consent screen once, then back to the same profile), and the follow is finished there once (the subject is kept in session storage, never in the URL, so a link can't make anyone follow anyone). If it is refused again right after signing in (e.g. include consent against a permission set that wasn't republished), the button says "Couldn't follow yet. Try again later." instead of looping.
- **Index** (appview schema v8): `tv_follows` holds every indexed account's follows (backfill, the DID-filtered Jetstream socket, write-through), so "who I follow", "who follows me" (among accounts that have signed in here) and mutuals are local queries. See [Architecture → Profiles and follows](./activity.md#profiles-and-follows).

### Deploy order

1. **Publish the lexicons** (`scripts/publish-lexicons.mjs`): `at.stim.tv.follow` (documentation only) and the changed `at.stim.tv.authApp`. With `TVLOG_OAUTH_INCLUDE` unset (the default) nothing depends on it, so publishing before or after the deploy both work; **with `TVLOG_OAUTH_INCLUDE=on`, publish `authApp` before deploying**, or include sign-ins (and the Follow button's sign-in) get a token without the follow grant (the button then says "Couldn't follow yet").
2. **Deploy.** The appview migrates to schema v8 on start (new table, `follows.via`, every account re-read on its next request or reconcile tick). New sign-ins get the follow grant; existing sessions see nothing new until they tap Follow.

## 13. Friends-only notes (December 2026)

A third home for a note, between public and private: **readable by the author's tvlog friends** (people they follow on tvlog who follow them back, §12). Built on a member-list space, so the author's PDS decides who reads; tvlog only keeps the member list in step and fetches as the reader.

- **Space type `at.stim.tv.friends`** (`lexicons/at.stim.tv.friends.json`), skey literal `friends`, one per author, member-list policy (`com.atproto.memberspace.policy`, no public read). It holds `at.stim.tv.note` records with the **same shape and key rule as private notes** (§8): rkey = the public log's rkey, `text`, `createdAt`, `tmdbId`/`mediaType`/`season`/`episode` copied from the log, `updatedAt` on edits. Separate from the diary space so private notes stay owner-only. Members: the author's mutuals, **read-only** (`write: false`).
- **Permission set**: one more entry in `at.stim.tv.permissions`, mirroring the diary's: `spaceType: at.stim.tv.friends`, `authority: "*"`, `skey: "friends"`, `collection: [at.stim.tv.note]`, `action: [read, create, update, delete]`, `manage: [create, update, delete]`. `authority: "*"` is what lets a *reader* get a delegation token for someone else's friends space (`getDelegationToken` asserts `read` on the space, whose authority is the author); write and manage are still enforced by the author's PDS (only the owner manages; members were added with `write: false`). A split (`read` on `*`, writes on `self`) was considered; `self` is in `@atproto/oauth-scopes` but untested against the live authorization servers, and the diary's proven shape was kept. The set's `detail` now names friends-only notes.
- **`at.stim.tv.settings`**: `noteVisibility` gains `friends` (`knownValues: public, friends, private`). Builds from before this read an unknown value as `private` (fail closed), so an older build never publishes a friends note. The login route picks the spaces client for `friends` as for `private`.
- **No client scope string changes.** The friends grant rides in `include:at.stim.tv.permissions`, which the spaces client already asks for, so sign-in is the same before and after the set is republished; `PREVIOUS_*` are untouched. A token consented before the republish simply lacks `space:at.stim.tv.friends…`, which `scopeHasFriendsGrant` (`scopes.ts`, checked against `SpacePermission.matches`) detects without a network call.
- **Sessions without the grant** are asked to sign in again only at the point of use: choosing Friends (or, since 2026-12-10, Private: the same `for=grant` sign-in, whose spaces-client token reaches the diary space too) in a note editor ("Friends-only notes need a new sign-in. **Sign in**" under the field, `POST /api/auth/upgrade` `for=grant`, back to the same page), choosing Friends in Settings (`for=friends`), or, once per device, one quiet line where friends left notes the viewer can't read. Writes refuse a Friends choice this session can't make (409 `{ error, reauth: "friends" }`, no `X-Tvlog-Reauth` header, nothing written). If a sign-in made for this comes back **still** without the grant (the set not yet republished), Friends reads as unavailable for a day instead of offering the same sign-in again.

### Deploy order

1. **Publish the lexicons** (`scripts/publish-lexicons.mjs`): `at.stim.tv.permissions` (new entry), `at.stim.tv.friends` (new space type: the consent screen resolves it), `at.stim.tv.settings` and `at.stim.tv.note` (documentation). Publishing **before** the deploy is harmless: older builds ask for the same include and ignore the extra grant. Publishing **after** works too: until then the Friends choice leads to a consent that comes back without the grant ("Friends-only notes aren't available yet"), and nothing is written anywhere.
2. **Deploy.** The appview migrates to schema v9 on start (`friend_notes`, `friend_spaces`; metadata only). Nothing changes for anyone until they choose Friends.
3. Existing spaces sessions (private notes) keep working and see Friends offered with the sign-in line until they consent again.

## 14. tvlog display name (December 2026)

An account can have a name on tvlog that differs from its Bluesky display name: Settings → Account → **Display name**.

- **Field, not collection**: an optional `displayName` string in the existing public `at.stim.tv.settings/self` record (`maxGraphemes: 64`, `maxLength: 640` bytes). No new collection, so **no new OAuth scope and no new consent**: every client already holds `repo:at.stim.tv.settings`. Absent (or removed): tvlog shows the Bluesky display name, else the handle.
- **Writing it** (`PUT /api/settings/display-name`, `src/lib/displayNameServer.ts`): the owner's input is trimmed; empty clears it; line breaks, other control characters, zero-width spaces and bidi marks/overrides are refused (ZWJ/ZWNJ are allowed: emoji sequences and many scripts need them); over 64 graphemes or 640 bytes is refused (`parseOwnDisplayName`, `src/lib/displayName.ts`). The write reads the current record, sets or deletes `displayName` and keeps every other field (`diaryLocation`, `noteVisibility`, anything newer), then `putRecord` with `swapRecord` = the CID it read (null when there was no record), retried once on `InvalidSwap`. The app's other settings write (`writeNoteVisibility`) already spreads the existing record, so neither clobbers the other.
- **Reading other people's**: treated as hostile. `cleanDisplayName` strips control, zero-width and bidi characters, folds whitespace, caps at 64 graphemes / 640 bytes; it is rendered as text only. Older builds ignore the field.
- **Where it shows**: everywhere tvlog names a person — own and other profile headers, the Activity row, friends' notes, Find friends, Following, Members search — in the order **tvlog name → Bluesky name → handle** (`personName` / `friendName`). The handle is still shown where it was. Indexing and the directory: [Architecture → Search](./activity.md#search).

### Deploy order

1. **Deploy.** The appview migrates to schema v10 (the members directory) and re-reads every signed-in account, now including its settings record. The field works before the lexicon is published: writes use `validate: false` like the other settings writes, and readers don't consult the published schema.
2. **Publish the lexicon** (`scripts/publish-lexicons.mjs`: `at.stim.tv.settings`) for documentation and third-party validators. Before or after the deploy is harmless; nothing resolves it at sign-in.

## 15. Per-list visibility (December 2026)

Each custom list (§10; not the shelves, which stay public with no choice) is **Public**, **Friends** or **Private**. Private is a location, not a shape: the list's `at.stim.tv.list` record and all its `at.stim.tv.listItem`s, the same shapes under the same keys, live in exactly one home:

| Choice | Home | Who can read it |
|---|---|---|
| Public (default) | the public repo | anyone |
| Friends | the author's friends space (`at.stim.tv.friends`/`friends`, §13) | the author's tvlog mutuals (its members), read with their own space credential |
| Private | the author's diary space (`at.stim.tv.diary`/`diary`) | the author only |

- **`listUri` doesn't change with the home.** An item's `listUri` is always `at://<did>/at.stim.tv.list/<rkey>`, the list's repo-style URI, so moving a list is a byte-for-byte copy and readers match items to their list by that string within the home they read. In a space it names the list's key, not a public record.
- **Private needs an owner-only diary space.** A public-repo diary's diary space has no members (there is no UI for them); a whole diary in a space can have members (Settings → Spaces). So Private is refused while the diary space has members (`409`, "Your diary space has members…"), and adding a diary member is refused while there are private lists (`/api/spaces` addMember, 409). Nothing is ever made readable to someone the owner didn't choose.
- **Moving** (`src/lib/atproto/listMove.ts`, `POST /api/lists/<rkey>/visibility`): items are copied to the new home first (`applyWrites` creates, ≤ 100 a call; items already there from a cut-short attempt are skipped), then the list record; the new copy is verified (the list record and every item); only then is the old list record deleted, then its items. A failure before the old list record goes undoes the new copy and keeps the old. The move checks the account's write budget for all of it first (4 points per record) and is refused with 429 before writing anything when it can't fit. While a list is moving its other writes answer 409.
- **Cut short anyway** (a crash, a failed undo): readers show such a list **once**, in the **narrower** home (Private over Friends over Public), with every show from every home (one per show), and the owner's next visit repairs it in the background (`repairList`): items only another home has are copied into the list's home first, then the other copies are deleted. So an interrupted move to a narrower home is finished, one to a wider home is rolled back; a list is never left wider than its owner last had it, never shown twice, and no show is lost.
- **Limits** count across every home: 50 lists, 500 shows a list; names are unique across homes.
- **The Trakt import** still creates public lists. A Trakt list named like an existing Friends or Private list adds its new shows to that list, in its home (never the public repo). The one-time copy from Popfeed (§11) is unaffected: it only ever writes public records, before any list write.

### Who sees what

| Viewer \ list | Public | Friends | Private |
|---|---|---|---|
| the owner | yes | yes (label "Friends") | yes (label "Private") |
| a tvlog mutual | yes | yes, read with **their** credential | no |
| follows them, not back / a stranger | yes | no | no |
| signed out | (profiles need a sign-in) | no | no |

Mutuality is checked against the follow index before a Friends list is fetched and again after; the author's PDS enforces membership independently (the member list is the author's mutuals, kept by the friends-notes reconcile).

### Permissions and sign-in

- **Permission set**: `at.stim.tv.list` and `at.stim.tv.listItem` join the `collection` lists of both the diary and the friends entries of `at.stim.tv.permissions` (the space types' `collections` too, for the consent screen). This changes granted scope: tokens consented before the republish lack them.
- **No client scope string changes** (the grants ride in `include:at.stim.tv.permissions`), so sign-in is the same before and after the set is republished; `PREVIOUS_*` are untouched.
- **Detection without a network call**: `scopeCanKeepListsIn(scope, did, "friends" | "private")` (`src/lib/atproto/scopes.ts`): create/update/delete on both list collections in the account's own space, reading it and creating it (Friends also needs `scopeHasFriendsGrant`). App-password sessions are probed instead (the spaces beta refuses them anyway; full-password sessions pass).
- **At the point of use only**: picking Friends or Private for a list on a sign-in without the grant shows "Friends lists need a new sign-in." (or "Private …") with **Sign in** (`POST /api/auth/upgrade` `for=lists`, back to the same page); a write anyway answers **409** `{ error, reauth: "lists" }` without the global reauth header, and nothing is written (never public instead). If the sign-in made for it comes back still without the grant (the set not yet republished), Friends/Private read as unavailable for a day (`session.listsGrantMissingAt`) instead of offering the same sign-in again.
- **Reading a friend's Friends lists** needs only `read` on their friends space, which every token with the friends-notes grant already has: viewers don't need to re-consent.

### Deploy order

1. **Publish the lexicons** (`scripts/publish-lexicons.mjs`): `at.stim.tv.permissions` (the list collections in two entries), `at.stim.tv.friends` and `at.stim.tv.diary` (their collections and descriptions). Publishing **before** the deploy is harmless: older builds ignore the extra grants. Publishing **after** works too: until then Friends/Private for a list leads to a consent that comes back without the grant, then "unavailable" for a day; nothing is written anywhere.
2. **Deploy.** No appview schema change (nothing about a Friends or Private list is stored in SQLite). Existing lists stay public.
3. Users who want a Friends or Private list sign in once more when they first pick it.

## 16. Favorites by kind, and user order (December 2026)

**Why.** Favorites include episodes, so a heavy user can keep thousands of them while their favorite *shows* are a handful. One collection meant reading everything to find the shows (for a profile row) and paging an order across kinds. Split while there were almost no season/episode records.

**Collections.**

- `at.stim.tv.favorite`: a favorite **show** (record key `<tmdbId>`), unchanged shape; `season` / `episode` are no longer in its schema. Existing show favorites need no migration.
- `at.stim.tv.favoriteSeason` (key `<tmdbId>-s<n>`, `season` required) and `at.stim.tv.favoriteEpisode` (key `<tmdbId>-s<n>e<m>`, `season` and `episode` required): the same fields as before. A record in one of these whose fields name another kind is ignored.
- **`position`** (on `at.stim.tv.favorite` only: shows are the only kind with a manual order; seasons and episodes are shown grouped by show, newest group first, and a `position` on one is ignored): a fractional order key (`src/lib/fractionalIndex.ts`): base-62 digits `0-9A-Za-z`, compared as plain strings, 1 to 64 characters, never ending in `0` when tvlog writes it. Absent until the user reorders. `at.stim.tv.listItem` gains the same optional `position` (used on items of a list the user made; shelves have no manual order).

**Legacy records.** Season/episode favorites written before the split sit in `at.stim.tv.favorite` with `season`/`episode` set. Readers take them as their kind (the key decides); where a legacy record and its moved copy both exist, the new collection's wins. Un-favoriting deletes both locations. A **one-time background move** per account (`src/lib/favoritesSplit.ts` → `migrateLegacyFavorites`; `account_migrations` name `favorites-split-2026-12`) copies each legacy record to its new collection (same key, same fields, new `$type`) and deletes the old one, a record's create and delete in the same `applyWrites` (batches of 50, at most 1,000 per run; idempotent: a copy already there is not rewritten). It starts when the owner's own favorites are read, needs the new grant (silently skipped until the session has it, retried at most every 10 minutes per process) and is marked done at once when the index shows nothing to move. Counted 2026-12-10 (unauthenticated `listRecords`): the owner's repo has 5 favorites, all shows; the test account had none.

**Scopes and consent.** Both new collections are in the explicit `repo:` scopes and in `at.stim.tv.authApp`. Sessions granted before keep favoriting **shows**; hearting a season or episode answers `403 { reauth: true, did }` *without* the `X-Tvlog-Reauth` header (no global card), and the heart's toast offers **Sign in**, which goes through authorization for the same account and back, where the favorite is finished once (session storage). `PREVIOUS_*_OAUTH_SCOPE` is now the release-before string (with `follow`), so a sign-in right after the deploy against cached old client metadata still succeeds, without the two new grants (handled as above).

**Order.** Only favorite **shows** (and custom-list items) have a manual order; the profile row and the favorites page's Shows view follow it. The Seasons and Episodes views group by show (groups newest first by their most recent favorite; seasons / episodes in season-episode order inside a group); the order route refuses a season or episode key (400). The rule everywhere: items **with** a position first, ascending (ties: newest first, then key); then items **without** one in the usual order (newest first; list items newest add first). Nothing changes for anyone until they reorder; a new favorite lands at the top of the unordered tail. A `position` that isn't 1-64 base-62 digits (someone else's garbage) counts as none.

**Moving one item** (`src/lib/ordering.ts` `planMove`; `POST /api/favorite/order` and `POST /api/lists/<rkey>/order` with `{ key, after?, before? }`; the server re-reads the current order and computes every key, a client never sends one). Positioned items always sort first, so the order is a positioned prefix (length P) then the unpositioned tail. For a drop at index t of the order without the moved item:

1. t ≤ P (the top, inside the prefix, or right after it): **one write**, a key between the new neighbours' keys.
2. t > P (among unordered items): the tail items above the drop point and the moved item get keys after the prefix's last, in their current order, in **one** `applyWrites` (t − P + 1 records). Bounded: at most **50** records, so t ≤ P + 49; clients clamp a drag there and the server refuses beyond (409). "Move to top" is always one write.
3. When the new key would pass 64 characters (one gap split dozens of times) or the neighbours' keys are unusable (equal keys from another client), the smallest window around the drop (≤ 50 records) whose outer neighbours leave room is **re-spread** in one batch.

Neighbours are re-anchored, not trusted: the item lands right after `after` in the current order (absent: the top); if `after` is gone, right before `before`; both gone: 409. The answer carries the resulting order and how many items now lead with a position.

**Deploy order.** (1) Publish the lexicons (`scripts/publish-lexicons.mjs`: two new records, `favorite` and `listItem` changed, the `authApp` set). (2) Deploy. Either order works for sign-in: before the set is republished, an include sign-in that resolves the old set gets a token without the new grants (the heart asks for a sign-in later); the explicit-scope client declares the new strings at once, and the previous-string fallback covers authorization servers holding the old metadata. Existing sessions are untouched until someone hearts a season or episode.

## 17. Likes on notes (December 2026)

A heart on someone's note. `lexicons/at.stim.tv.like.json`: `subject` (a `com.atproto.repo.strongRef`) and `createdAt`.

- **Subject = the log.** A log has at most one note, in one home at a time (inline in the public log, or an `at.stim.tv.note` at the log's rkey in the author's friends space), so the log's at-uri in the author's public repo (`at://<author>/at.stim.tv.log/<rkey>`) names the note unambiguously, and its CID when liked pins the version. Friends-only notes only exist beside a public log, so every likeable note has one. A note-specific subject (a space record URI) was rejected: it isn't an at-uri, and it would change when the note moves home.
- **Record key = the subject's**: the first 128 bits of SHA-256 of the subject's at-uri, base32 lower-case (26 characters, `src/lib/likes.ts` `likeRkey`). One like per (liker, note); liking is a `putRecord`, unliking a `deleteRecord`, "did I like it" one lookup. Readers ignore a record whose key isn't its subject's.
- **Where it lives follows the note.** A public note's like: the liker's **public repo** (anyone may see it). A **friends-only** note's like: the **liker's own `at.stim.tv.friends` space** (members = the liker's tvlog mutuals, which include the author, so the author can read it with their own credential). Never public: a public like would reveal that the note exists, who wrote it and that the liker read it. A write this session can't make there is refused, never sent public. Private notes and your own notes can't be liked.
- **Who sees what** (`likeView`): the **author** sees every like and who; anyone else on a **public** note sees the number of public likes (not who); anyone else on a **friends-only** note sees only their own heart (another friend of the author isn't necessarily one of the liker's mutuals, so telling them would leak the liker's like).
- **Permissions.** `repo:at.stim.tv.like` joins both clients' explicit scopes and `at.stim.tv.authApp`; `PREVIOUS_*` are the six-collection strings production requested before §16/§17 (§3). `at.stim.tv.like` joins the friends entry of `at.stim.tv.permissions` and the `at.stim.tv.friends` space type's collections (changes granted scope). Detection without a network call: `scopeCanLike` (public), `scopeCanLikeInFriends` (`src/lib/atproto/scopes.ts`).
- **Old sessions**: asked only at the heart. `PUT /api/likes` answers **403 `{ reauth: "like" | "friends" }` without `X-Tvlog-Reauth`**; the heart shows "Sign in again to like. **Sign in**" (`like`: sign in again for the same account; `friends`: the friends-space consent, `POST /api/auth/upgrade for=grant`). No global card.
- **How tvlog learns of likes**: write-through for every like made here; public likes made elsewhere on the network socket (only when the liker or the author is a tvlog member; validated as hostile input); likes in a friends space only from tvlog itself, plus the liker's own re-read of their friends space during the friends reconcile (a like made there by another client is invisible until then; spaces have no firehose). Index and notifications: [Architecture → Likes on notes](./notes.md#likes-on-notes).

### Deploy order

1. **Publish the lexicons** (`scripts/publish-lexicons.mjs`): `at.stim.tv.permissions` (the friends entry gains `like`), `at.stim.tv.friends` (its collections), `at.stim.tv.authApp` (gains `like`) and `at.stim.tv.like` (documentation). Before the deploy is harmless (older builds ignore the extra grants). **With `TVLOG_OAUTH_INCLUDE=on`, publish `authApp` before deploying**, or include sign-ins come back without the like grant (the heart then asks again).
2. **Deploy.** The appview migrates to schema v14 (`note_likes`, `notifications`, `notifications_seen`; nothing re-read). New sign-ins get `repo:at.stim.tv.like`; everyone else is asked only when they tap a heart. Friends-only likes need a spaces sign-in consented after step 1.
3. Note for the merge: the scope change and the v14 number are isolated (`scopes.ts`, `PREVIOUS_*`, the three permission files, one `MIGRATIONS` entry that is `SOCIAL_MIGRATION`); renumber when rebasing.

## 18. Replies on notes (December 2026)

A short plain-text reply under someone's note (or your own). `lexicons/at.stim.tv.reply.json`: `subject` (a `com.atproto.repo.strongRef`), `text` (1–1000 graphemes, trimmed, plain text: no markup, no facets; links are not turned into links in v1, as note text isn't), `createdAt`.

- **Subject = the log**, exactly as for likes (§17): the log's at-uri in the author's public repo and its CID when replied. **Flat thread**: every reply attaches to the note; no reply-to-reply, no quoting.
- **Record key = a TID** (`key: "tid"`), chosen by tvlog (`nextTid`) so both homes take the same create: many replies per replier and note. Replies are never edited by tvlog (create and delete only); an edit made by another client is picked up for public replies (the socket's update).
- **Where it lives follows the note.** A public note's reply: the replier's **public repo**. A **friends-only** note's reply: the **replier's own `at.stim.tv.friends` space** (members = the replier's tvlog mutuals, which include the author), never public. This holds for the author replying on their own friends note too (their own friends space). Private notes take no replies. A write this session can't make in the friends space is refused, never sent public.
- **Who reads a reply** (`replyVisible`, `src/lib/replies.ts`): a **public** reply: anyone who can see the note. A **friends** reply: the replier, and anyone who is a current mutual of the **replier** (so a member of the space it sits in, whose own credential can read it) **and** can see the note (its author, or a mutual of the author). In a table:

  | Viewer | public reply | friends reply |
  | --- | --- | --- |
  | the note's author | yes | yes (while still a mutual of the replier) |
  | mutual of the author **and** the replier | yes | yes |
  | mutual of the author only | yes | no |
  | mutual of the replier only | yes (if they can see the note) | no (can't see the note) |
  | stranger | yes, on a public note | no |

- **Permissions.** `repo:at.stim.tv.reply` joins both clients' explicit scopes and `at.stim.tv.authApp`; `PREVIOUS_*` are now exactly what production requested at main `8e8f920` (the nine collections, likes included). `at.stim.tv.reply` joins the friends entry of `at.stim.tv.permissions` and the `at.stim.tv.friends` space type's collections. Detection without a network call: `scopeCanReply`, `scopeCanReplyInFriends` (`src/lib/atproto/scopes.ts`).
- **Old sessions**: asked only at the composer. `POST /api/replies` answers **403 `{ reauth: "reply" | "friends" }` without `X-Tvlog-Reauth`**; the composer shows "Sign in again to reply. **Sign in**". No global card.
- **Deleting.** A replier deletes their own reply (the record, then the index row). The **note's author can't hide someone else's reply in v1** (an author-side hide was left out: it would only hide it on tvlog, while other clients still show a public reply). Deleting the note or its log removes its replies (and their notifications) from tvlog's index; the repliers' records stay in their repos and spaces as orphans (theirs to keep; nothing shows them without the note). A replier can still delete an orphan of theirs through tvlog: an unknown key is deleted from both homes.
- **How tvlog learns of replies**: write-through for every reply made here; public replies made elsewhere on the network socket (only when the replier or the author is a tvlog member; validated as hostile input); friends-space replies only from tvlog itself, plus the replier's own re-read of their friends space during the friends reconcile. Index, limits and notifications: [Architecture → Replies on notes](./notes.md#replies-on-notes).

### Deploy order

1. **Publish the lexicons** (`scripts/publish-lexicons.mjs`): `at.stim.tv.permissions` (the friends entry gains `reply`), `at.stim.tv.friends` (its collections), `at.stim.tv.authApp` (gains `reply`) and `at.stim.tv.reply` (new). Before the deploy is harmless (older builds ignore the extra grants). **With `TVLOG_OAUTH_INCLUDE=on`, publish `authApp` before deploying**, or include sign-ins come back without the reply grant (the composer then asks again).
2. **Deploy.** The appview migrates to schema v15 (`note_replies`; nothing re-read). New sign-ins get `repo:at.stim.tv.reply`; everyone else is asked only when they send a reply. Replies on friends-only notes need a spaces sign-in consented after step 1.
3. Note for the merge: the scope change and the v15 number are isolated (`scopes.ts`, `PREVIOUS_*`, the three permission files, one `MIGRATIONS` entry that is `REPLIES_MIGRATION`); renumber when rebasing.

## 19. Ratings of shows and seasons (December 2026)

A new record, `at.stim.tv.rating` (`lexicons/at.stim.tv.rating.json`; code `src/lib/ratings.ts`, `src/lib/atproto/ratings.ts`), not a stretched log: a rating is about a whole show or season ("rated season 2 when she finished it"), not one play.

- **One record per subject**, key derived from it: `<tmdbId>` (show), `<tmdbId>-s<season>` (season; `s0` specials), `<tmdbId>-s<season>e<episode>` reserved for episodes (the fields and the key grammar take one now, so adding episode ratings later is no breaking change; tvlog writes none yet and the routes refuse them). The favorites' key grammar. Rating again overwrites with `putRecord`; putting the same rating twice is idempotent; clearing deletes the record. Readers ignore a record whose key doesn't match its fields.
- **Fields**: `tmdbId` (string), `season`, `episode` (integers, optional), `rating` (integer 1-10, shown as five stars with halves; Trakt's and Popfeed's 10-point scale), `finishedAt` + `finishedAtPrecision` (optional; exactly the diary's `watchedAt` / `watchedAtPrecision` rules, `src/lib/watchDate.ts`), `review` (optional, plain text, 3,000 graphemes), `title` (display copy), `createdAt` (first rating, kept on change), `updatedAt` (last change).
- **The heart is not here**: it is the subject's favorite (`at.stim.tv.favorite` / `.favoriteSeason`). The rating sheet shows and toggles it.
- **Where**: always the PUBLIC repo, whatever the diary mode, like favorites.
- **Review visibility is not decided.** For now the review is public, inside the record. `reviewHome()` in `src/lib/ratings.ts` is the one switch: following the notes' Public / Friends / Private homes later would mean an `at.stim.tv.note`-like record in the friends or diary space under the same rkey, read and written in that one place.
- **Popfeed (`social.popfeed.feed.review`)**, for comparison: rating `integer 0-10` (same scale: interop is a straight copy), the work named by an `identifiers` object (`tmdbId`, `tmdbTvSeriesId`, `seasonNumber`, `episodeNumber`, plus a dozen other ids) and `creativeWorkType` (`tv_season`, ...), TID keys (any number of reviews per work, rating required in each), and many display copies (poster and backdrop blobs and URLs, genres, main credit, cross-posts, facets). tvlog keeps the show's TMDB id + season number as its logs do and one record per subject.
- **Stars are optional** (December 2026, the show page's Log sheet): `rating` is no longer `required` (now `tmdbId` + `createdAt`), so a review or a finished date can be kept without stars, in the same record. A record carries at least one of `rating`, `review`, `finishedAt` (the route clears the record instead of writing an empty one; `toRating` ignores an empty one). Readers that show or average stars skip a record without `rating` (History's rows and Rating filter, the people lists' stars on Notes): never "0 stars". The show and season controls stay "Log" / "Rate" with the outline star until there are stars. The appview's `ratings.rating` became nullable in schema v19. **Popfeed**: its review requires a rating, so a starless tvlog record cannot be mirrored to `social.popfeed.feed.review`; only records with stars can.
- **Permissions.** `repo:at.stim.tv.rating` joins both clients' explicit scopes and `at.stim.tv.authApp`; `PREVIOUS_*` are now main's ten-collection strings (replies included). A session without the grant is asked only when it saves or clears a rating (`/api/rating` 403 `{ reauth, did }` without `X-Tvlog-Reauth`; the sheet's toast offers "Sign in" and reopens the unsaved rating on return).

### Deploy order

1. **Publish the lexicons** (`at.stim.tv.rating`, and `at.stim.tv.authApp` with the rating grant). Not done on the branch; needs the owner.
2. **Deploy.** The appview migrates to schema v18 (`ratings`; accounts already backfilled are marked as holding their ratings, since the collection is new). New sign-ins get `repo:at.stim.tv.rating`; everyone else is asked only when they rate.
Then, for optional stars: **republish `at.stim.tv.rating`** (the published schema record, read 2026-12-22, still lists `rating` as required; owner's step). Nothing validates against it at write time, so the app works before or after; until then the published schema disagrees with starless records. **Deploy** migrates the appview to schema v19: the `ratings` table is rebuilt with `rating` nullable and every row copied, in one transaction on first start (no re-read: no starless record could exist before).
3. For the merge: the scope change and v18 are isolated (`scopes.ts`, `PREVIOUS_*`, `authApp.json`, one `MIGRATIONS` entry, `RATINGS_MIGRATION`); renumber when rebasing.

## 20. Imported lists remember their source (December 2026)

`at.stim.tv.list` gains an optional `importedFrom` (`#importSource`: `service`, e.g. "trakt", and that service's `id` for the list). The Trakt import sets it on the lists it makes, and on an existing list it matched by name or by its shows, so a later import finds the list by it whatever the owner renamed it to (renames keep the record's other fields). Readers ignore it. Optional and additive: writes work before the updated lexicon is published; publish `at.stim.tv.list` with the next lexicon publish.

## 21. Removing a show from Next up (December 2026)

`at.stim.tv.listItem` gains an optional `nextUpHiddenAt` (`datetime`) on a **shelf item**: when the user took the show out of the home's Next up ("Remove from Next up" in the card's hold menu: "I don't plan to watch this"). Code: `setNextUpHidden` and `isNextUpHidden` in `src/lib/atproto/records.ts`, `POST`/`DELETE /api/next-up/hidden`.

- **Why on the shelf item, not `at.stim.tv.settings/self`**: it is a fact about one show, and the show's one shelf item (key `<tmdbId>`) is already the record every log rewrites, so "logging an episode brings it back" needs no extra read or write; a list in the settings record would grow without bound, be read on every home render, and need its own clean-up rule on every log. It follows the account (public repo, every device), never a server table or browser storage.
- **What it does**: Next up only. A show with a parseable `nextUpHiddenAt` is never a Next up card, a recent-watchlist bump or floor padding (`shownInNextUp`, `src/lib/watchingRank.ts`), and isn't counted for the empty line. The shelf, `watchedEpisodes`, the diary, the show page, the profile and the Watchlist page are unchanged: the show still reads as Watching (or on the watchlist) everywhere else.
- **What clears it**: logging any episode of the show (the log sheet, catch-up, an import that adds episodes: each rebuilds the item without it); the watchlist button moving the show from Currently Watching onto the watchlist; the toast's Undo (`DELETE`). Unwatching an episode and taking the show off the watchlist (back to Currently Watching) keep it.
- **Writes**: a `putRecord` of the same record at the same key, only that field added or dropped; nothing when it already says so. Covered by the existing `repo:at.stim.tv.listItem` grant in both clients (and `authApp`): **no scope change, no re-consent**. The appview stores listItems' raw JSON and the Next up reader parses it (`watchingInputsFromIndex` → `toCurrentlyWatching` / `toRecentWatchlistAdds`), so the write-through makes the change visible at once with **no schema step**; the PDS path reads the same field from the listItem scan (its cache is invalidated by the write).
- Optional and additive (§7): old readers ignore it; writes work before the lexicon is published. Publish `at.stim.tv.listItem` before or after the deploy, whichever is convenient.

## 22. Bump next (December 2026)

`at.stim.tv.listItem` gains an optional `nextUpBumpedAt` (`datetime`) on a **watchlist shelf item**: when the user asked for the show first in the home's Next up ("Bump next": the button on Discover's season card once the show is on the watchlist, and under each show on `/watchlist`). Modelled on §21's `nextUpHiddenAt`, for the same reasons (a fact about one show, on the record every log rewrites). Code: `setNextUpBumped` and `nextUpBumpedMs` in `src/lib/atproto/records.ts`, `POST`/`DELETE /api/next-up/bumped`.

- **What it does**: Next up only. Bumped shows come right after the 2 most recently watched shows, most recently bumped first, with no 180-day, 30-day or 4-add rule (`bumpedShows`, `nextUpCandidates`, `arrangeNextUp` in `src/lib/watchingRank.ts`); a show never watched starts at S1E1. One whose next episode hasn't aired gets an upcoming card (never above 3rd place). It is honoured only on a watchlist item. Hidden (`nextUpHiddenAt`) wins if a record somehow carries both; tvlog never writes both. (Until the Next up rules of late December 2026 bumped shows came first and an unaired one made no card.)
- **What sets and clears it**: bumping sets it and drops `nextUpHiddenAt`; Undo (the lit button again) drops it; logging any episode of the show drops it (the log rebuilds the item, which also moves it to Currently Watching); taking the show off the watchlist drops it (the item is deleted, or moved back to Currently Watching without it: `moveListItem`). Only a show on the public watchlist can be bumped (`404` otherwise; a shared watchlist has no shelf items).
- **Writes**: a `putRecord` of the same record at the same key, only that field changed; nothing when it already says so. Covered by the existing `repo:at.stim.tv.listItem` grant: **no scope change, no re-consent**. The appview stores listItems' raw JSON and the Next up reader parses it (`toCurrentlyWatching` / `toRecentWatchlistAdds`, which keeps a bumped show whatever its `addedAt`), so the write-through shows it at once with **no schema step** (schema stays 19).
- Optional and additive (§7): old readers ignore it; writes work before the lexicon is published. Not published yet: publish `at.stim.tv.listItem` with the next lexicon publish.
