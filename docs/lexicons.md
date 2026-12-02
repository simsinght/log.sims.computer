# Lexicons: what we speak, where it lives, and who can read it

A lexicon is a named, shared record schema — an NSID like `social.popfeed.feed.listItem` plus the shape of records stored under it. Apps interoperate on atproto by **writing each other's record types directly** into the user's repo, not by talking to each other. There is no bridge or translation layer anywhere in this app.

This is the single reference for every record and space type tvlog touches: the shapes, where each one is stored, and what the public/private split reveals. Field-level modeling rationale (per-work vs per-play grain, the Popfeed-first design rule) lives in [Record model](./records.md); the OAuth-scope machinery behind spaces is in [Spaces OAuth scopes](./plans/spaces-oauth-scopes.md).

## 1. Record and space types

"Ours" = the `at.stim.tv.*` namespace (NSID authority = the `tv.stim.at` domain; renamed from `computer.sims.log.*` on 2026-12-01, see [§6](#6-renamed-from-computersimslog-on-2026-12-01)). "Vendored" = Popfeed's `social.popfeed.*` schemas, which we write directly so a popfeed.social profile lights up with our data. Required fields are marked `*`.

| NSID | Origin | Lexicon type | Shape (required\* / optional) | Record key | Where it lives |
|---|---|---|---|---|---|
| `social.popfeed.feed.list` | vendored | record | `name*`, `createdAt*` / `authorDid`, `description`, `tags`, `listType`, `ordered`, `itemOrder` | `tid` | **public repo, always** |
| `social.popfeed.feed.listItem` | vendored | record | `identifiers*`, `creativeWorkType*`, `addedAt*`, `listUri*` / `title`, `posterUrl`, `poster` (blob), `backdropUrl`, `backdrop` (blob), `genres`, `mainCredit`, `mainCreditRole`, `releaseDate`, `watchedEpisodes`, `listType` | `tid` | **public repo, always** |
| `at.stim.tv.log` | ours | record | `subject*` (strongRef), `tmdbId*`, `mediaType*`, `watchedAt*`, `createdAt*` / `rewatch`, `season`, `episode`, `tags`, `note` | `tid` | **diary space** on spaces-capable accounts; **public repo** otherwise |
| `at.stim.tv.watchlistItem` | ours | record | `tmdbId*`, `mediaType*`, `title*`, `addedAt*` / `posterUrl`, `year` | `any` (code uses `tmdb-<id>`) | **shared watchlist space only** — never written to the public repo (see §2) |
| `at.stim.tv.diary` | ours | space type | `collections: [at.stim.tv.log]`, `key: literal:diary` | skey `diary` (one per owner) | space definition; published as a schema record on the authority repo |
| `at.stim.tv.watchlist` | ours | space type | `collections: [at.stim.tv.watchlistItem]`, `key: literal:watchlist` | skey `watchlist` (one per owner) | space definition; published as a schema record on the authority repo |
| `at.stim.tv.permissions` | ours | permission-set | 2 `space` permissions (diary + watchlist) | rkey = the NSID when published | authority repo, collection `com.atproto.lexicon.schema` (see §3) |
| `at.stim.tv.party` | ours | space type | *(planned — not yet in `lexicons/`)* | skey = per-party `tid` | **planned**, see §3 and [watch-parties-v1](./plans/watch-parties-v1.md) |

### How routing decides "where it lives"

The public-repo vs space decision is made in exactly one place — `src/lib/atproto/routing.ts` — and the record helpers take the resolved routing without re-deriving it. The decision keys off `session.spacesCapable`, cached at sign-in by the capability probe (`detectSpacesCapability` in `spaces.ts`, a `getSpace` on the account's own diary space):

- **Shelf** (`social.popfeed.feed.list` + `listItem`) → **always the public repo.** The write helpers hardcode `PUBLIC_REPO` for these collections; there is no space route for the shelf.
- **Diary** (`at.stim.tv.log`) → the **diary space** iff `spacesCapable === true`, else the public repo. A capable account's diary space is auto-ensured at sign-in (`initSpacesForSession` → `ensureDiarySpace`), so no per-write existence probe is needed. Only a definitive `true` routes into the space; `undefined`/`false` (e.g. bsky.social, where the space methods aren't implemented) stays public with **zero** extra network calls.
- **Watchlist** → the **shared watchlist space** iff `spacesCapable === true` **and** the watchlist space exists (`watchlistSpaceExists` probe). The watchlist space is opt-in — the owner creates it — so its existence gates routing. A probe failure falls back to public rather than breaking the request.

## 2. The public/private taxonomy

Three audiences, three homes. The rule is an audience taxonomy, not a schema one: *private is a location, not a shape.*

**Shelf — public, always.** The Popfeed list + listItem records (plus the uploaded poster/backdrop blobs) go to the user's public repo unconditionally, for interop: this is what makes a popfeed.social profile — or any future lexicon-speaking app — light up with the user's watch history, with zero effort on either side. "Watched" status is expressed by *which* media-type-specific list an item sits in (`watched_movies`, `currently_watching_tv_shows`, `watched_tv_shows`), not a status field.

**Diary — the user's own space on spaces-capable accounts, public repo otherwise.** `at.stim.tv.log` carries the per-play commentary the shelf can't hold: `watchedAt`, `tags`, `note`, `rewatch`, and TV `season`/`episode`. On a spaces-capable account these records live in the single-writer **diary space** (owner writes, friends are members/readers); on bsky.social they fall back to the public repo. Crucially the **record shape is identical either way** — only the location changes. (See the [discrepancy note](#5-accuracy-notes-code-vs-docs) on "mood," which the diary space *description* advertises but the record has no field for.)

**Shared watchlist — the shared watchlist space when it exists.** Here the split is sharper: the *concept* of "a show I mean to watch" has **two different record types depending on route**, not one shape in two places:

- In a **shared watchlist space**, an add is a `at.stim.tv.watchlistItem` — a lightweight per-show record written into the adding member's own space-repo, keyed `tmdb-<id>` so adds are idempotent. Any member can add; every member sees the union (a cross-member read sweeps each member's repo and dedupes by `tmdbId`, keeping the earliest add). Removing an entry removes only *your own* — another member's entry keeps the show on the shared list.
- In **public mode** (no watchlist space), a watchlist add is instead a `social.popfeed.feed.listItem` in the `tv_show_watchlist` list. This is the same shelf machinery, and logging the show's first episode migrates that same record in place from `tv_show_watchlist` into `currently_watching_tv_shows`.

So `at.stim.tv.watchlistItem` is **never** written to the public repo, and the public watchlist is **never** a `watchlistItem` record. This asymmetry (watch = one shape, two locations; watchlist = two shapes, two locations) is worth keeping in mind when reasoning about a given account's repo.

### The cross-boundary strongRef

Every `at.stim.tv.log` record carries `subject`, a `com.atproto.repo.strongRef` (URI + CID) pointing at the `social.popfeed.feed.listItem` for that work. On a spaces-capable account the watch record lives in the **private diary space** while its subject listItem lives in the **public repo** — so the strongRef crosses the privacy boundary, pointing *out* of the space into public data.

What this reveals to a public observer: only that the shelf item exists (which was already public — the whole point of the shelf). It does **not** reveal the diary commentary. The reference runs private→public, not the reverse; there is no pointer from the public listItem back to the diary entry, and a non-member cannot read the diary space at all. The `tmdbId`/`mediaType` denormalized onto the watch record exist so the diary layer survives even if the subject listItem can't be resolved — resilience, not a second disclosure.

```mermaid
flowchart LR
  subgraph pub ["Public repo (anyone can read)"]
    LIST["social.popfeed.feed.list"]
    ITEM["social.popfeed.feed.listItem<br/>+ poster/backdrop blobs"]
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

`at.stim.tv.permissions` is a `permission-set` with two `space` permissions, one per shipped space type. Each grants, on its space type: `action: [read, create, update, delete]` on the type's one collection, and `manage: [create, update, delete]` for space/membership lifecycle.

- **Why skey-specific (`skey: "diary"` / `"watchlist"`).** The grant is scoped to the exact fixed skey each space uses, matching `spaces.ts`. A wildcard `skey: "*"` would also work (there is one space per type per owner), so this is a tightening choice, not a requirement.
- **Why `authority: "*"`.** `authority` is the *owner DID whose spaces the token may act on*. tvlog is social: a user reads a friend's diary and co-writes a shared watchlist **owned by another member**, and every such cross-owner operation asserts against the owner's DID. `authority: "self"` resolves to the caller's own DID and would never match another owner, breaking friend-reads and shared writes — so both entries need `"*"`. The owner's PDS still enforces membership independently, and `manage` operations additionally call `assertSpaceOwner`, so holding the grant never lets a member manage someone else's space.

`transition:generic` (the scope bsky.social sessions carry) grants **no** space access at all — it is explicitly overridden to grant nothing for spaces. That is why the capability probe fails on a legacy OAuth token, and why reaching spaces requires an OAuth token minted through a client that declares `include:at.stim.tv.permissions`.

### The resolution chain

When a spaces PDS sees `include:at.stim.tv.permissions` in a scope, it resolves the set like this:

1. **DNS authority.** TXT lookup on `_lexicon.tv.stim.at` (the NSID authority is the DNS-ordered domain: `at.stim.tv.permissions` → `tv.stim.at`). The single `did=` line names the **authority DID** — the dedicated lexicon account `lexicons.pds.sims.computer`, `did:plc:ah4kfdx2x66p6acwoxm7s4ok` on `https://pds.sims.computer` (it also publishes `at.stim.reading.*`). Any account works; the resolver only needs a signed, sync-fetchable repo.
2. **Signed fetch.** Fetch `at://<did>/com.atproto.lexicon.schema/at.stim.tv.permissions` via `com.atproto.sync.getRecord`, then verify the commit signature and walk the MST to the record. Resolution is authenticated, not a plain HTTP GET.
3. **Type check.** Require `defs.main.type === "permission-set"`.
4. **Consent-screen space types.** The authorize page *also* resolves each `space` **type** lexicon (`at.stim.tv.diary`, `.watchlist`) to render the consent unit — so those two space-type schemas must be published too, not just the permission set.

## 4. How to change a lexicon

1. **Edit** the JSON under `lexicons/`.
2. **Republish** with `scripts/publish-lexicons.mjs`, signed in as the authority account (`lexicons.pds.sims.computer` — the handle prompt defaults to it; the password is read from stdin only). It writes each `at.stim.tv.*` lexicon as a `com.atproto.lexicon.schema` record (rkey = the NSID) to the authority repo. The `social.popfeed.*` files are skipped — they belong to a different authority. Publishing is **idempotent**: the script digests the existing record and prints `unchanged` when the doc matches, `published` when it writes. `--dry-run` prints the plan and the DNS TXT record the authority owner must create, with no network calls.
3. **Decide whether users must re-consent:**
   - **Re-consent required** for changes to the **permission set that affect granted scope** — new/changed space permissions, collections, actions, or `manage` ops. A token carries the permissions *resolved at issuance*, so existing sessions keep the old grants until the user re-authorizes through the spaces client. Republish the set (and any new space-type lexicon) **before** the next spaces login: an unresolvable permission set hard-fails the authorization request.
   - **No re-consent** for changes that are documentation only — edits to the **record-shape lexicons** (`at.stim.tv.log`, `.watchlistItem`). Spaces don't validate lexicons, so these files never gate a runtime write; they exist for humans and codegen. Editing them changes nothing users have consented to.

> Note: the script publishes **all** `at.stim.tv.*` files it finds — currently five, including the two record-shape lexicons — but OAuth resolution only *consumes* three (`permissions`, and the `diary`/`watchlist` space types). Publishing the record-shape schemas is harmless (extra, unreferenced schema records), just broader than the resolver needs.

## 5. Accuracy notes (code vs docs)

Where a plan or a description disagrees with the code, the code is authoritative. The discrepancies found while writing this:

- **"mood" is advertised but not modeled.** The `at.stim.tv.diary` space description ("tags, notes, and mood") and `spaces-v1.md` both list *mood* as a diary field, but `at.stim.tv.log` has no `mood` property — the per-play fields are `tags`, `note`, `rewatch`, `season`, `episode`, `watchedAt`. Treat "mood" as aspirational copy, not a field.
- **The "ships without a lexicon file" comment is stale.** `records.ts` says `at.stim.tv.watchlistItem` "ships without a lexicon file" (because spaces don't validate). A `lexicons/at.stim.tv.watchlistItem.json` file *does* exist now (as does one for `watch`), and `publish-lexicons.mjs` publishes it. The claim that spaces don't validate is still true; the "no file" half is outdated.
- **URI scheme is `at://` today, not `ats://`.** `space-uri.ts` currently emits `at://<did>/space/<type>/<skey>[/<writer-did>/<collection>/<rkey>]` (parsing accepts both schemes). `watch-parties-v1.md` sketches use `ats://…`; `spaces-v1.md` notes the choice is unsettled upstream. The one-line switch lives in `SPACE_URI_SCHEME`; as written, the scheme is `at://`.
- **`movie_watchlist` is defined but unused.** The `ListType` union and `LIST_NAMES` include `movie_watchlist`, but no code path writes it — the only watchlist list type actually created is `tv_show_watchlist`. (`tv_show_watchlist` itself remains our own coinage, not a value seen in live Popfeed repos; adopt Popfeed's value verbatim if a TV watchlist type ever appears there.)

### Determinable only from plans, not code

- The **party** space type, its collections, and its permission-set entry exist only in `watch-parties-v1.md` — no lexicon file, permission entry, or implementation is in the repo yet.
- Whether spike accounts also write the **public shelf** (which would require adding granular `repo:`/`blob:` scopes to the spaces OAuth client) is an unresolved product decision, per `spaces-oauth-scopes.md`. The write seam supports either.

## 6. Renamed from `computer.sims.log.*` on 2026-12-01

The app's own lexicons moved from `computer.sims.log.*` (authority `log.sims.computer`) to `at.stim.tv.*` (authority `tv.stim.at`, published by `lexicons.pds.sims.computer`). The diary record `computer.sims.log.watch` became **`at.stim.tv.log`**; the other names after the last dot are unchanged: `watchlistItem`, `diary`, `watchlist`, `permissions` (and the planned `party`, `watchParty`, `partyComment`). The first cut of the rename (commit `acefd3b`, deployed briefly) named the record `at.stim.tv.watch`; records written under that short-lived name are migrated too. It was a clean cut: the app reads and writes only the new names, and the OAuth spaces scope is now `include:at.stim.tv.permissions`.

**Left in place, on purpose:** the old `computer.sims.log.*` schema records in the old authority repo (`did:plc:gqorgf2irpe5vy6osekgc3be`) and the `_lexicon.log.sims.computer` TXT record. Nothing in the app needs them any more; they just keep old references resolvable.

**Moving existing records** (`src/lib/atproto/lexiconMigration.ts`, run by the appview in `src/lib/appview/service.ts`). Once per account, in the background, the first time a signed-in request resolves its routing:

- **Public-repo diary** (bsky.social and other non-spaces accounts): every `computer.sims.log.watch` **and** `at.stim.tv.watch` record is re-written as `at.stim.tv.log` with the same value (only `$type` changes) under the **same rkey**, and the old record deleted. Each create and its delete(s) go in the same `applyWrites` call (≤200 ops), i.e. one atomic repo commit, so an old record is only ever removed together with its replacement. An rkey under both old names gets one create (from the `at.stim.tv.watch` copy, the more recent) and both deletes. Rate limits are waited out (the importer's backoff). An rkey already present in the new collection just has its old copy deleted. Re-running is safe: with no old records left there is nothing to do.
- **Diary space** (spaces accounts): routing now looks for, and sign-in creates, a diary space of the **new** type (`at.stim.tv.diary`/`diary`). The migration copies every record from the old-typed space (`computer.sims.log.diary`/`diary`) into it as `at.stim.tv.log`, skipping rkeys already there. **Non-destructive**: the old space, its records and its members are left alone. Records the first cut left in the new space as `at.stim.tv.watch` are moved to `at.stim.tv.log` within it: all creates first, then the `at.stim.tv.watch` copies are deleted in a separate call (atomicity of mixed space batches isn't relied on). Not copied: the old diary space's **members** (re-add them on Settings) and the **shared watchlist space** — the app now looks for an `at.stim.tv.watchlist` space, so an old shared watchlist is simply no longer used (create a new one; its members' entries live in their own repos and are not moved). An OAuth token minted after the rename carries only the `at.stim.tv` grants and may not be allowed to read the old space; the migration is then *deferred* (logged, retried later) — an app-password session can still read it. Not tested against a real spaces PDS.
- **Index**: on completion the account's indexed rows for the old collections are dropped and the account re-read, so the index holds only new-collection records. Old rows purged: `computer.sims.log.watch`, `at.stim.tv.watch`, `computer.sims.log.watchlistItem`. Completion is recorded in the appview DB (`account_migrations`, schema v2) under a migration name that changed with the `at.stim.tv.log` rename, so accounts that completed the first cut run again; it is not repeated after that; when the appview is disabled it is remembered in memory for the process.
- **Failure**: logged as `[appview] lexicon migration failed; will retry`; sign-in and pages are unaffected. It is retried on a later request (at most every 15 minutes). Until it has completed, pages don't answer that account from the index (readiness reason `migrating`) but read the PDS directly, so the account just shows the diary entries already moved.
