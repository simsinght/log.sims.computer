# Decisions and invariants

Rules that are easy to break by accident. Each one says what the rule is, where the code enforces it, and why. If a change needs to break one, change this page in the same commit.

## The PDS is the source of truth

Every record tvlog writes goes to the user's own account (their public repo, or one of their spaces). Everything the server keeps is derived or operational: the [appview index](./appview.md) can be deleted and rebuilt from the PDSes, the TMDB and image caches can be deleted, and nothing a user wrote exists only on the server. Records store TMDB ids and a few display fields, never other resolved metadata.

## Every write goes through one seam

Every record write goes through `src/lib/atproto/write.ts`: it counts the write's points against the account's [write budget](./operations.md#pds-rate-limits), records metrics, and reports the write to the appview (`writeObserver.ts`) synchronously before returning, so the route's answer and the `router.refresh()` after it see the write (read-your-writes). Interactive writes check the budget first (`assertWriteBudget`); bulk jobs (import, list copy) wait for the budget and never take an account below a reserve of 1,000 points of the hour and 3,000 of the day.

## Every client mutation calls `router.refresh()`

The browser keeps each visited page's server payload for 5 minutes (`experimental.staleTimes`, `next.config.ts`). A write path that doesn't call `router.refresh()` on success shows stale pages for up to 5 minutes. See [client reuse](./client.md#client-reuse-and-routerrefresh).

## Counts only in logs, metrics and health

Server logs, `/api/metrics` and `/api/healthz` carry counts, durations, sizes, kinds and error names, never a DID, handle, title, URL with identifiers, IP or note text. Errors are logged by name or code (`errName`, `src/lib/errors.ts`); OAuth failures as a fixed reason (`src/lib/atproto/oauthErrorReason.ts`), never the error's message. Metric names come from a fixed list and every sample is scanned before it is stored (`findIdentifiers`, `src/lib/metrics/core.ts`); `scripts/metrics-check.ts` feeds real code paths DIDs and note text and checks none come out.

## No polling, no new timers

Nothing in the browser polls for freshness. The home learns of new notifications on route changes and on return to the foreground (`GET /api/notifications/unread`, at most once a minute), and refreshes once when the stamp changed. The only client intervals are while something is plainly in progress: the offline indicator probes every 15 s while a saved copy is shown, and Settings polls an import's status. On the server, housekeeping (pruning, discovery, catch-up retries, the members directory) piggybacks on stream messages and page renders; the few intervals that exist are the appview's reconcile tick (30 min), the metrics sampler (5 min, unref'd), the TMDB cache sweep (6 h) and the import resume scan (15 s).

## TV only

tvlog is a TV diary. A diary record is the app's only if its `mediaType` is `"tv"`, a listItem only if its `creativeWorkType` is `"tv_show"` (`src/lib/mediaType.ts`). Nothing writes a movie record: `POST /api/log` answers 400 for any other `mediaType`, the import drops movies before looking them up, and the shelves know only the three TV list types. Readers skip other records silently; they are never shown, counted, rewritten or deleted. Movies can be browsed (a person page's Movies row opens the read-only `/movie/<id>`) but never logged. `mediaType` in the schema is vestigial, kept open for interoperability. Check: `scripts/tv-only-check.ts`.

## What counts as an aired regular episode

An episode has **aired** when TMDB gives it an air date and that date is on or before today (`aired` in `src/lib/showLog.ts`): an episode with no air date has not aired. **Regular** means season 1 and up: specials (season 0) never count toward progress or completion (`seasonCounts`). The Trakt import's shelf choice leaves specials out too: a show goes on Watched once its watched regular episodes reach TMDB's `number_of_episodes` ([imports](./imports.md)).

## Fully watched

A show (or season) is **fully watched** when it has at least one aired regular season and every aired regular episode of it has been logged (`fullyWatched` in `src/lib/showLog.ts`; server wrappers `showFullyWatched` and `seasonFullyWatched` in `src/lib/fullyWatched.ts`). Then the show page's year line shows the green eye (watched) whatever shelf the show is on, and the show and season control reads **Review** instead of **Log**, with no date rows. An unknown answer (a TMDB failure) is "not fully watched", so the sheet keeps its date rows.

## "Today" is the server's UTC date

Every server-side aired/unaired decision (show, season and episode pages, `POST /api/log/catch-up`, Next up, the Activity row's finished seasons) compares TMDB air dates with one value, `airedToday()` in `src/lib/airedToday.ts`: the server's UTC date as `YYYY-MM-DD`. Pages are server-rendered and reused for minutes, so the viewer's zone isn't known; near midnight this can be a day off the viewer's date. The client only guards the future in the viewer's own zone: a date picker's "Air date" is never after the local today (`airDateNoon`, `src/lib/watchDate.ts`), so no watch is dated in the future. Discover's daily rotation uses the same UTC day through its own `dayKey` (`src/lib/discover.ts`).

## Dates on a log

`watchedAt` absent means "watched, date unknown": counted as watched everywhere, placed on no timeline, earlier than any dated watch. `watchedAtPrecision` (`year`, `month`, `day`) means `watchedAt` is the start of that period in the logger's local time; a coarse log times nothing (no pace, binge or "recently"). Rules: [records](./records.md#rules), `src/lib/watchDate.ts`.

## Deterministic record keys

A show's shelf item is always at the key `<tmdbId>` whatever shelf it is on; a custom-list item at `<listRkey>-<tmdbId>`; a favorite, follow, like or rating at a key derived from its subject. So writes are a `putRecord` or `deleteRecord` at a known key, never a search, and can't create a duplicate. See [records](./records.md).

## A note never goes wider than chosen

A note lives in exactly one home (public log, friends space, diary space). Moving it writes the new home first and only then removes the old copy, and a write the session can't make in the chosen home is refused (409 with a sign-in hint), never sent to another home. The same holds for Friends and Private lists, likes and replies on friends-only notes. Friends-only note and reply text is never written to disk on the server: it is read live with the viewer's own credential and held in memory for minutes.

## The Activity index holds recent, live logs only

The network index behind the Activity row keeps only what the row can show (`deriveNetworkLog`, `src/lib/friends/feed.ts`):

- A log watched **more than 7 days before** its `createdAt`, or with month or year precision, is an import or a backfill and is dropped.
- A log whose `createdAt` is more than **30 days** old is dropped; a future `createdAt` is clamped to when it was seen.
- At most the newest **30 logs per account** are kept (trimmed when an account passes 50, exactly by the hourly prune), and only for accounts someone here follows on tvlog.
- Favorites and Watchlist adds count only when the record's own date is within **2 days** of when it is seen, and more than **5 of a kind from one account within a minute** is a bulk action: the whole burst is dropped.

## Strangers' hosts go through the SSRF guard

The server may sit on a private network next to other machines, and a DID document, PDS or authorization server is chosen by whoever signs in or is looked up. Every request to such a host goes through `src/lib/net/safeFetch.ts`: https on the default port, the name resolved once and every address checked to be public (no loopback, private, CGNAT, link-local or local names), the connection pinned to that address, no redirects, a timeout and a size cap. Fixed hosts (TMDB, `plc.directory`, `bsky.social`, `public.api.bsky.app`, the relay) use plain `fetch` with a timeout.

## Same origin only

TMDB data reaches the browser only through tvlog's API routes and posters through `/_next/image`, which keeps the TMDB key on the server and makes almost all of the app observable from one origin. Two deliberate exceptions call out from the browser: the poster lightbox loads TMDB's full-size poster straight from `image.tmdb.org` (`PosterLightbox.tsx`), and the handle field in Find friends and sign-in asks Bluesky's public, unauthenticated actor typeahead (`HandleTypeahead.tsx`).

## No 502 or 504 from API routes

tvlog is served through Cloudflare, which replaces an origin's 502 and 504 bodies with its own error page. Upstream failures answer 503 with a message instead (`upstreamError`, `src/lib/apiErrors.ts`).

## Hosts come from the allowlist

Any URL built from a request's host uses an origin from `TVLOG_HOSTS`, never a raw `Host` header: an unknown host is answered as the primary (`src/config/hosts.ts`). Nothing writes an origin into a record.

## One process

OAuth login state (one round trip), rate-limit buckets, the write budget, the in-memory TMDB tier and the appview's single SQLite connection and Jetstream sockets are per process. One instance per data directory; imports carry a lease so an old and a new process overlapping during a deploy never run one import twice.

## Lexicons only loosen

Once records are out there, a lexicon can only gain optional fields; a required field, a constraint or a closed enum can't be relaxed later without a new NSID. New fields are optional and additive ([lexicons §7](./lexicons.md#7-pre-launch-schema-relaxations-2026-12-05)).
