# Architecture

This page goes from the whole system to the details in three levels. Level 0 is one picture; Level 1 has a section per part with its own small diagram; Level 2 is a list of deep-dive pages. You can stop after any level.

## Level 0: the whole system

```mermaid
flowchart LR
  PH["Phone<br/>(installed web app)"] <-->|"pages, API calls<br/>same origin"| SV["tvlog server<br/>(Next.js + SQLite index)"]
  SV <-->|"OAuth; read and write<br/>at.stim.tv.* records"| PDS[("Your atproto account<br/>(PDS)")]
  SV -->|"titles, posters, air dates<br/>(cached)"| TM[("TMDB")]
  NET["atproto network<br/>(Jetstream, friends' PDSes,<br/>Bluesky AppView)"] -->|"live commits, profiles"| SV
```

tvlog is one Next.js server that is both the web app and its backend. Everything you log is written as `at.stim.tv.*` records to **your own atproto account** (your PDS, the server that hosts your account), which is the source of truth: if tvlog disappeared, the records would still be there. The server keeps only derived and operational data: a SQLite index of signed-in accounts' records (the **appview**) for fast pages, sign-in tokens, and caches. TV metadata comes from **TMDB** through a server-side cache, and what friends are watching arrives from the atproto network's **Jetstream** (a public stream of record changes).

## Level 1: the parts

### Opening a page

Every page is rendered on the server for the signed-in account. The middleware checks the session cookie; the page restores the account's OAuth session, reads its records from the index when the index is ready for that account (else straight from the PDS), and fills in TV data from the TMDB cache.

```mermaid
sequenceDiagram
  participant P as Phone
  participant M as middleware
  participant Pg as page (server component)
  participant I as appview index
  participant PDS as your PDS
  participant TC as TMDB cache
  P->>M: GET /show/1396
  M->>M: unseal the session cookie (signed out: preview or sign-in)
  M->>Pg: render, response stamped x-tvlog-acct
  Pg->>Pg: getAuthedAgent: restore the OAuth session
  Pg->>I: readers.ts: is the index ready for this account?
  alt ready
    I-->>Pg: shelf item, logs, favorites
  else not ready
    Pg->>PDS: getRecord / listRecords
  end
  Pg->>TC: getShowDetail (memory, disk, then TMDB)
  Pg-->>P: HTML / RSC payload
```

The middleware is `src/middleware.ts` (with `src/lib/authGate.ts`), the agent `src/lib/atproto/agent.ts`, the index seam `src/lib/appview/readers.ts`. Signed-out visitors get the sign-in screen at `/`, or a [link preview](./link-previews.md) for a public show, person, profile or note link. More: [appview](./appview.md#readers-and-readiness), [sign-in](./auth.md).

### Logging an episode

A log is two or three record writes to your PDS, all through one write seam that counts them against your account's write budget and copies them into the index before the request answers.

```mermaid
sequenceDiagram
  participant S as Log sheet
  participant R as POST /api/log
  participant W as write.ts
  participant PDS as your PDS
  participant I as appview index
  S->>R: tmdbId, season, episode, date, tags, note
  R->>R: TV only, budget check, routing
  opt Friends or Private note
    R->>W: put at.stim.tv.note in the space (first)
    W->>PDS: putRecord
  end
  R->>W: shelf item at key = tmdbId, episode appended
  W->>PDS: createRecord / putRecord
  R->>W: at.stim.tv.log
  W->>PDS: createRecord
  W->>I: write-through after each write
  R-->>S: ok
  S->>S: router.refresh()
```

The route is `src/app/api/log/route.ts`; the seam `src/lib/atproto/write.ts` reports each write to `src/lib/appview/writeObserver.ts`. Jetstream later delivers the same commit and it is a no-op. More: [records](./records.md), [notes](./notes.md), [rate limits](./operations.md#pds-rate-limits), [the log sheets](./client.md#the-two-log-sheets).

### What friends are watching

tvlog has its own follow graph (`at.stim.tv.follow`). A second Jetstream socket, with no account filter, takes tvlog's collections from the whole network; logs from accounts that someone here follows are kept for 30 days in a small network index, which the home's Activity row and `/activity` read with local queries.

```mermaid
flowchart LR
  J["Jetstream socket #2<br/>at.stim.tv.* commits"] -->|"followed accounts,<br/>live logs only"| N[("network index<br/>30 days, 30 per account")]
  C["catch-up: one page of 20<br/>from a newly followed PDS"] --> N
  N --> A["Activity row, /activity"]
```

A first socket, filtered to signed-in accounts, keeps the appview current. Imports and backdated logs are kept out of Activity (the [7-day rule](./decisions.md#the-activity-index-holds-recent-live-logs-only)). More: [friends and Activity](./activity.md).

### TV data from TMDB

Records hold TMDB ids only. Every TMDB call goes through one cache: per-call maps in memory, then a SQLite file of raw responses with a freshness window per request shape, then TMDB. Stale copies are served while refreshing, and served when TMDB fails.

```mermaid
flowchart LR
  CALL["getShowDetail, getSeasonEpisodes, ..."] --> MEM["memory"]
  MEM -->|"miss"| DISK[("tmdb-cache.sqlite")]
  DISK -->|"miss or expired"| TMDB[("TMDB API")]
```

Guests' lookups that would reach TMDB are limited to 30 a minute. More: [TMDB](./tmdb.md).

### Offline and saved pages

In the installed app a service worker (`public/sw.js`) answers navigations network-first and saves each signed-in page per account. When the server can't be reached it shows the saved copy, read-only, marked as such. The home opens from its saved copy at once and refreshes behind it.

```mermaid
flowchart LR
  PG["page or client navigation"] --> SW["service worker"]
  SW -->|"network first"| SRV["tvlog server"]
  SW -.->|"only if unreachable"| SAVED[("saved copies<br/>per account")]
```

Writes always need the server; offline they answer 503 "You're offline — not saved". More: [client: offline](./client.md#offline).

### What the server keeps

All of it under `TVLOG_DATA_DIR`, none of it the only copy of anything a user wrote:

- sign-ins: OAuth sessions and the client's signing key (JSON files);
- the appview index (`appview.sqlite`), private notes included, rebuildable from the PDSes;
- friends' notes as metadata only, never their text;
- running imports, so a deploy doesn't stop them;
- caches: TMDB responses, Wikipedia links, link-preview cards, optimized images, and metrics.

The whole list: [self-hosting: the data directory](./self-hosting.md#the-data-directory).

## Level 2: deep dives

| Page | What it covers |
| --- | --- |
| [records.md](./records.md) | The data model: every record type, how they reference each other, the rules for shelves, dates and notes |
| [lexicons.md](./lexicons.md) | The lexicon files, spaces and permission sets, OAuth scopes, and the history of each schema change with its deploy order |
| [appview.md](./appview.md) | The SQLite index: what is indexed, backfill, Jetstream, readiness, schema and migrations |
| [activity.md](./activity.md) | Follows, the network index, the Activity row and `/activity`, profiles, Find friends, Members search, Discover, notifications |
| [notes.md](./notes.md) | Public, friends-only and private notes, the Notes sections, your notes, likes and replies |
| [shelves-and-lists.md](./shelves-and-lists.md) | Shelves and Next up, favorites, ratings, custom lists and their visibility |
| [tmdb.md](./tmdb.md) | The TMDB cache, freshness, failures, Wikipedia links, images, attribution |
| [client.md](./client.md) | The log sheets, press feedback, navigation hold, page push, client reuse, hold menus, offline |
| [auth.md](./auth.md) | OAuth sign-in and scopes, sessions, creating an account, several hosts, friends and guests |
| [imports.md](./imports.md) | The Trakt import and how it survives restarts |
| [link-previews.md](./link-previews.md) | Preview shells and cards for signed-out link unfurls, icons, launch images |
| [operations.md](./operations.md) | The container, deploys, domains, health, PDS rate limits and the write budget, resource metrics |
| [config.md](./config.md) | Every environment variable |
| [self-hosting.md](./self-hosting.md) | Running your own instance, and what is not yet smooth |
| [testing.md](./testing.md) | What `npm test` runs, CI, browser and live checks, adding a check |
| [decisions.md](./decisions.md) | Invariants that are easy to break: TV only, aired episodes, the UTC "today", counts-only logging, and more |
| [access-patterns.md](./access-patterns.md) | Per page: what reaches the PDS and TMDB, with measurements |
| [badges.md](./badges.md) | What counts as "binged" and "as it aired" |
| [ideas.md](./ideas.md), [plans/](./plans/) | Ideas for later, and design notes from earlier rounds (historical) |

## Where the old sections went

Code comments refer to sections of an earlier, single architecture page. They now live here:

| Old section | Now |
| --- | --- |
| Invariants: same-origin, "Today", single process, SSRF guard | [decisions.md](./decisions.md) |
| Invariants: OAuth, scopes, sign-in state; Create an account; Hosts; Friends and guests | [auth.md](./auth.md) |
| Invariants: press feedback, page push, navigation hold, client reuse, back to /history; Offline | [client.md](./client.md) |
| Appview; Readers and readiness | [appview.md](./appview.md) |
| Private notes, Friends-only notes, Notes and "Watched by", Your notes, Likes, Replies | [notes.md](./notes.md) |
| Network log index (the Activity row), Profiles and follows, Search scopes, Notifications, Discover | [activity.md](./activity.md) |
| Favorites, Ratings, Custom lists | [shelves-and-lists.md](./shelves-and-lists.md) |
| Trakt import, Durable imports | [imports.md](./imports.md) |
| TMDB cache | [tmdb.md](./tmdb.md) |
| Link previews, icons, iOS launch images | [link-previews.md](./link-previews.md), [client.md](./client.md#ios-launch-images) |
| PDS rate limits, Resource metrics; deploy.md | [operations.md](./operations.md) |
