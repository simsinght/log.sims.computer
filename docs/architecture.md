# Architecture

## What this is

A thin wrapper around the data in **your own atproto PDS**: it writes your watch history there as interoperable records, reads it back to show your diary, and garnishes it with metadata fetched from TMDB. The app holds no data of its own — if it vanished tomorrow, your history is intact in your PDS and readable by any app that speaks the lexicons.

```mermaid
flowchart LR
  YOU([You]) --> APP["log.sims.computer<br/>the app"]
  APP -->|"writes + reads your watch records:<br/>what · when · tags · notes<br/>(shapes: see Record model)"| PDS[("Your PDS")]
  APP -->|"fetches display metadata:<br/>titles · posters · genres"| TMDB[("TMDB")]
  PDS -.->|"records hold TMDB ids only —<br/>no calls ever happen here"| TMDB
```

## How it's shaped

One Next.js app acting as UI + backend-for-frontend: the browser only ever talks to the app's own origin, and the app talks to the world. There is no database — the diary is read straight back out of the PDS. A CLI importer writes history in bulk through the same record library.

```mermaid
flowchart TB
  subgraph browser [Browser]
    UI["Diary (/) · Search (/search) · Login (/login)"]
  end

  subgraph app ["Next.js app — log.sims.computer"]
    direction LR
    subgraph api ["API routes (BFF — everything same-origin)"]
      AUTH["/api/auth/*<br/>OAuth + app-password sessions"]
      LOGAPI["/api/log · /api/diary"]
      TPROXY["/api/tmdb/*<br/>search + title proxy<br/>(key stays server-side)"]
      NIMG["/_next/image<br/>poster proxy"]
    end
    subgraph libs [Server libs]
      SESS["iron-session<br/>sealed httpOnly cookie"]
      RECLIB["records lib<br/>(lexicon shapes, upserts)"]
      TMDBLIB["TMDB client + cache"]
    end
  end

  IMP["scripts/import-trakt.ts<br/>(CLI, Trakt export zip)"]

  subgraph atnet [atproto network]
    IDR["handle → DID → PDS<br/>(plc.directory)"]
    PDS[("User's PDS<br/>(source of truth)")]
  end

  subgraph meta [metadata]
    TMDB[("TMDB API")]
  end

  UI -->|"fetch (same-origin only)"| api
  AUTH --> SESS
  AUTH --> IDR
  AUTH -->|"OAuth (DPoP) or<br/>com.atproto.server.createSession"| PDS
  LOGAPI --> RECLIB
  RECLIB -->|"putRecord / listRecords"| PDS
  TPROXY --> TMDBLIB
  TMDBLIB -->|"titles · posters · genres"| TMDB
  NIMG --> TMDB
  IMP -->|"app password,<br/>applyWrites batches"| PDS
  IMP --> TMDB
```

Invariants worth knowing without reading code:

- **Same-origin rule**: no browser request ever leaves the app's origin — TMDB data comes through the proxy routes, posters through `/_next/image`. Keeps the TMDB key server-side and the whole app observable to Aviator verify's collector (which drops cross-origin traffic).
- **Two auth paths**: OAuth (confidential client, DPoP) for humans; app-password sessions for the importer and automation. `/api/auth/test-login` is env-gated — active only where `ATP_TEST_*` secrets exist (preview), absent in production.
- **Sign-in state**: the iron-session cookie (400 days) names the DID; the tokens behind it live server-side — OAuth sessions and the client signing key, plus the latest rotated app-password tokens — in JSON files under `TVLOG_DATA_DIR` (`src/lib/durableStore.ts`), so a restart doesn't sign anyone out. Unset (dev), they are in memory. The device remembers accounts in `localStorage` (`tvlog.rememberedAccounts`) for one-tap "Continue as" on `/login`.
- **Client reuse**: `experimental.staleTimes` (`next.config.ts`) keeps each visited page's RSC payload in the browser for 5 minutes, so going back to a page, or tapping into one again, within that window paints it instantly with no server render. The price is that every client mutation must call `router.refresh()` on success, which drops that cache: the log sheet's callers (Watching card, episode row, episode page — catch-up included), note save/delete, watchlist add/remove (show page and `/watchlist` grid), spaces changes in Settings, and the end of an import. Sign-in and sign-out are full page loads, which start with an empty cache. A new write path that skips `router.refresh()` shows stale pages for up to 5 minutes. The service worker still caches no pages.
- **Single-process assumptions**: OAuth login state (one round trip) and the TMDB cache are in-memory. Fine for one instance; these move to the appview's store when it exists.

## Deeper dives

- [Lexicons — what we speak, and to whom](./lexicons.md)
- [Record model & Popfeed interop](./records.md)
- Appview (Jetstream → SQLite: tag pages, feeds, stats) — *not built yet; gets its own doc with its slice*
- Deploy topology (nimbus, Cloudflare) — *not built yet; same*
