/**
 * The resource-metrics counters: plain in-memory numbers that the app's hot
 * paths bump (Jetstream, the appview store, TMDB, PDS calls, imports, HTTP).
 * Cheap enough to leave on always: one property increment per call.
 *
 * Privacy by construction: a counter's NAME comes from the fixed list below
 * (the type allows nothing else, and an unknown name is dropped at runtime)
 * and its value is a number. Nothing here can hold a DID, handle, title, URL
 * or note text; callers pass classes ("bsky" / "other", a route group, a TMDB
 * request kind), never the thing itself.
 *
 * Its one import (../singleton.ts) has none of its own, and the numbers live
 * on globalThis: this file is loaded by the
 * importer CLI and the scripts/*-check files under Node's strip-types, and in
 * the server it can be bundled more than once (instrumentation vs route
 * chunks), but there must be one set of counters per process.
 *
 * Sampling, storage and reading: ./server.ts, ./store.ts, ./core.ts.
 */
import { singleton } from "../singleton.ts";
import { RESTORE_FAILURE_KINDS } from "../atproto/restoreErrors.ts";

export const HTTP_GROUPS = ["pages", "api_log", "api_import", "api_auth", "api_other", "static"] as const;
export type HttpGroup = (typeof HTTP_GROUPS)[number];

export const TMDB_KINDS = ["show", "season", "episode", "credits", "person", "movie", "search", "trending", "recommendations", "import", "other"] as const;
export type TmdbKind = (typeof TMDB_KINDS)[number];

export type HostClass = "bsky" | "other";

export const COUNTERS = [
  // Jetstream (src/lib/appview/jetstream.ts, service.ts)
  "jetstream.messages",
  "jetstream.bytes",
  "jetstream.handleMs",
  "jetstream.unparseable",
  "jetstream.handlerErrors",
  "jetstream.applied", // inserted, updated or deleted a row
  "jetstream.duplicate", // same cid already indexed (at-least-once delivery)
  "jetstream.ignored", // not a tracked account/collection, or not a commit
  "jetstream.resyncs", // #sync for a tracked account
  "jetstream.connects",
  "jetstream.reconnects",
  "jetstream.gapRepairs",
  // The Friends row's network feed: a second, collection-only Jetstream
  // socket (src/lib/friends/server.ts, core.ts)
  "network.messages",
  "network.bytes",
  "network.handleMs",
  "network.unparseable",
  "network.handlerErrors",
  "network.applied", // a followed account's log stored, changed or removed
  "network.ignored", // not followed, unchanged, or not something the row shows
  "network.invalid", // malformed record / DID / rkey
  "network.connects",
  "network.reconnects",
  "network.gaps", // started from now (no cursor, or older than the replay window)
  // The Activity row and its suggestion tiles (src/lib/friends/core.ts)
  "friends.catchups",
  "friends.catchupFailures",
  "friends.catchupRecords",
  "friends.catchupMs",
  "friends.discoveries",
  "friends.discoveryFailures",
  "friends.followsFetches",
  "friends.followsFailures",
  "friends.profileFetches",
  "friends.profileFailures",
  "friends.queries",
  "friends.queryMs",
  "friends.suggestionQueries",
  "friends.activityQueries", // /activity pages
  "friends.bskyOptIns", // opted in to Bluesky suggestions (Find friends, Follow all)
  "friends.bskyOptOuts", // Not now / Stop suggesting from Bluesky
  // Friends-only notes (src/lib/friendsNotes/server.ts): counts and durations only
  "friendsNotes.reconciles",
  "friendsNotes.reconcileFailures",
  "friendsNotes.reconcilePending", // the author's session was unusable; retried on their next visit
  "friendsNotes.membersAdded",
  "friendsNotes.membersRemoved",
  "friendsNotes.reconcileMs",
  "friendsNotes.renders",
  // The Notes section / "Watched by" of show, season and episode pages (src/lib/notesHere.ts).
  "notesHere.publicRows",
  "notesHere.publicReadFailures",
  "notesHere.watchers",
  "notesHere.watchersReadFailures",
  // Someone's notes on their profile (src/lib/authorNotes.ts): rows shown, failed counts.
  "authorNotes.rows",
  "authorNotes.countFailures",
  "friendsNotes.renderTimeouts",
  "friendsNotes.renderMs",
  "friendsNotes.shown",
  "friendsNotes.credentialMints",
  "friendsNotes.fetches",
  "friendsNotes.fetchFailures",
  "friendsNotes.fetchMs",
  "friendsNotes.skippedAuthors", // over the per-render author cap, or a guest's allowance
  "friendsNotes.textCacheHits",
  // Friends / Private lists (src/lib/ownLists.ts, src/lib/friendsLists.ts):
  // the owner's space reads, and viewers' reads of a friend's lists. Counts
  // and durations only.
  "ownLists.reads",
  "ownLists.readFailures",
  "friendsLists.fetches",
  "friendsLists.fetchFailures",
  "friendsLists.renderTimeouts",
  "friendsLists.fetchMs",
  // The search's Members scope (src/app/api/members/search): searches,
  // suggestion lists (empty query), refusals (rate limit), rows returned;
  // the directory's tvlog-name reads (members' settings records) and their
  // failures. Counts only: never a query, a DID or a name.
  "members.searches",
  "members.suggestions",
  "members.refused",
  "members.results",
  "members.nameReads",
  "members.nameReadFailures",
  // Likes on notes (src/lib/likes): likes and unlikes made here, refusals,
  // likes seen on the network feed (applied / ignored / invalid). Counts only.
  "likes.likes",
  "likes.unlikes",
  "likes.refused",
  "likes.network",
  "likes.networkIgnored",
  "likes.networkInvalid",
  // Replies on notes (src/lib/replies): replies and deletes made here,
  // refusals and rate-limit refusals, thread reads (and their time), friends
  // space reads of reply text (and failures, time), rows whose text wasn't
  // there, replies seen on the network feed. Counts only: never text or a DID.
  "replies.replies",
  "replies.deletes",
  "replies.refused",
  "replies.rateLimited",
  "replies.threads",
  "replies.notePages",
  "replies.notePagesNotFound",
  "replies.threadMs",
  "replies.friendsFetches",
  "replies.friendsFetchFailures",
  "replies.friendsFetchMs",
  "replies.missing",
  "replies.network",
  "replies.networkIgnored",
  "replies.networkInvalid",
  // Notifications (src/lib/notifications): outcomes of each attempt to
  // record one, retractions, reads and failures. Counts only.
  "notifications.added",
  "notifications.revived",
  "notifications.exists",
  "notifications.notLocal",
  "notifications.self",
  "notifications.rateLimited",
  "notifications.collapsed",
  "notifications.retracted",
  "notifications.failures",
  "notifications.reads",
  // The home's Discover row (src/lib/discoverServer.ts): rows composed,
  // served from the per-viewer cache, composed past the time budget (some
  // lookups still warming), trending-only rows (guests, no history, index
  // not ready), dismissals, and composing time.
  "discover.composed",
  "discover.cached",
  "discover.partial",
  "discover.trendingOnly",
  "discover.dismissed",
  "discover.seasonDismissed",
  "discover.ms",
  // The home's Next up: shows taken out ("Remove from Next up") and put
  // back (its Undo), as counts (src/app/api/next-up/hidden).
  "nextUp.removed",
  "nextUp.restored",
  // "Bump next" on a watchlist show and its undo (src/app/api/next-up/bumped).
  "nextUp.bumped",
  "nextUp.unbumped",
  // Appview store (src/lib/appview/store.ts, service.ts)
  "appview.writeTx",
  "showMeta.fillRuns",
  "showMeta.filled",
  "appview.writeTxMs",
  "appview.writeTxFailed",
  "appview.writeThrough",
  "appview.backfills",
  "appview.backfillFailures",
  "appview.backfillPages",
  "appview.backfillRecords",
  "appview.backfillMs",
  "appview.reconciles", // backfills started by the reconcile timer
  // TMDB upstream (src/lib/tmdb.ts). Cache hits come from the cache's own
  // counters (src/lib/tmdbCache), folded in by ./server.ts.
  ...TMDB_KINDS.map((k) => `tmdb.upstream.${k}` as const),
  "tmdb.upstreamFailures",
  "tmdb.upstreamMs",
  "tmdb.guestRefused",
  "tmdb.posterFetches",
  // The show page's Wikipedia link (src/lib/showLinksServer.ts): one
  // Wikidata lookup per show per cache period. Counts only.
  "showLinks.cacheHits", // the link (or "no link") answered from memory/disk
  "showLinks.cacheMisses", // not cached or expired: a lookup follows for signed-in renders
  "showLinks.lookups", // outbound Wikidata requests
  "showLinks.lookupMs",
  "showLinks.found", // ... answered with an English article
  "showLinks.none", // ... no item or no English article (cached like a hit)
  "showLinks.lookupFailures", // ... timeout, network, non-200, unreadable (cached 1 day)
  // The show page's backdrop pick (src/lib/showBackdrop.ts)
  "backdrop.measured", // an answer measured and stored
  "backdrop.failed", // a measurement failed (fetch, decode); not stored, tried again on a later view
  "backdrop.late", // a show's first view rendered the default: no answer within the wait (or a failure)
  "backdrop.staleServed", // an older version's answer served while the new one is measured
  "backdrop.skipped", // a measurement not queued: MAX_WAITING already waiting (src/lib/pickQueue.ts)
  "backdrop.backoff", // a view inside a failed measurement's backoff: no new attempt
  "backdrop.settleRefused", // /api/backdrop over its per-account rate limit (429)
  // Link previews (src/lib/preview): signed-out shells and card images
  "preview.shells", // a signed-out GET of a shareable page answered with its preview shell
  "preview.cardHits", // a card served from the on-disk cache
  "preview.cardRenders", // a card drawn (cold)
  "preview.renderMs",
  "preview.cardFallbacks", // the static default card instead (rate, queue, no data, render failure)
  "preview.lookupsRefused", // a preview's TMDB / profile lookup refused by its budget
  "preview.profileBackdropFavorites", // a profile card drawn over its favorites' posters
  "preview.profileBackdropRecent", // ... over recent watches' posters only (no favorites)
  "preview.profileCardsPlain", // ... with no posters (not in the index, nothing public, all failed)
  "preview.noteLookups", // a public note's preview read (index + caches only)
  "preview.noteTmdbMisses", // ... drawn without its show: not in the TMDB cache
  // Signed-out pages (src/lib/signedOut.ts, src/app/preview): full renders
  // by kind, the generic shell instead (unknown, not indexed, not public),
  // shows left out because the TMDB cache didn't hold them, and requests
  // refused by the per-address limit. Counts only.
  "signedOut.notes",
  "signedOut.profiles",
  "signedOut.generic",
  "signedOut.tmdbMisses",
  "signedOut.limited",
  // PDS record traffic (src/lib/atproto/write.ts, writeBudget.ts)
  "pds.read.bsky",
  "pds.read.other",
  "pds.write.bsky",
  "pds.write.other",
  "pds.readFailures",
  "pds.writeFailures",
  "pds.rateLimited",
  "pds.writePoints",
  "pds.bulkPausedMs", // importer + lexicon migration waiting out the write budget
  // Imports (src/lib/import/job.ts)
  "import.started",
  "import.finished",
  "import.failed",
  "import.recordsWritten",
  // Durable imports (src/lib/import/resume.ts): picked up again after a
  // restart, and stopped by a SIGTERM for the next process to continue.
  "import.resumed",
  "import.stopped",
  // Retry passes of imports that ended a pass with transient write failures.
  "import.retryPasses",
  // Ratings the import created, and ratings it left out because the
  // account's sign-in can't write ratings yet (counts only).
  "import.ratingsWritten",
  "import.ratingsNeedSignIn",
  // Reading the signed-in account's Popfeed records where they live
  // (src/lib/sources/read.ts, background refreshes only): listRecords pages
  // read, snapshots refreshed, refreshes failed (counts only).
  "sources.popfeedPages",
  "sources.popfeedRefreshes",
  "sources.popfeedFailures",
  // Popfeed TV notes and dated logs from every account (src/lib/sources/
  // popfeedIngest.ts): commits seen on the network socket for those
  // collections, rows stored / updated, records dropped by the filter (not
  // TV, no text, no day), rows removed (a delete, or an update the filter
  // drops), records of a hidden account, failures; the operator's backfill:
  // repos read, listRecords pages, failures (counts only).
  "popfeed.events",
  "popfeed.stored",
  "popfeed.dropped",
  "popfeed.removed",
  "popfeed.hidden",
  "popfeed.failures",
  "popfeed.backfillRepos",
  "popfeed.backfillPages",
  "popfeed.backfillFailures",
  // Sign-in sessions (src/lib/atproto/agent.ts, /api/auth/expired): every
  // failed restore of an OAuth session by class, every cookie cleared
  // because of one, and every "try again" page shown instead of signing
  // out. Class names only (src/lib/atproto/restoreErrors.ts).
  ...RESTORE_FAILURE_KINDS.map((k) => `auth.restoreFailed.${k}` as const),
  ...RESTORE_FAILURE_KINDS.map((k) => `auth.cookieCleared.${k}` as const),
  "auth.retryShown",
  // HTTP (./server.ts, node:diagnostics_channel)
  ...HTTP_GROUPS.map((g) => `http.${g}.requests` as const),
  ...HTTP_GROUPS.map((g) => `http.${g}.errors` as const),
  ...HTTP_GROUPS.map((g) => `http.${g}.ms` as const),
  // The sampler itself (./server.ts)
  "metrics.samples",
  "metrics.sampleMs",
  "metrics.sampleFailures",
] as const;
export type CounterName = (typeof COUNTERS)[number];

type Bag = Record<string, number>;
function bag(): Bag {
  return singleton("__tvlogMetricCounters", () => {
    const b: Bag = {};
    for (const n of COUNTERS) b[n] = 0;
    return b;
  });
}

/** Adds `n` (default 1) to a counter. Never throws. */
export function count(name: CounterName, n = 1): void {
  const b = bag();
  const v = b[name];
  if (v === undefined || !Number.isFinite(n)) return;
  b[name] = v + n;
}

/** Adds the milliseconds since `startMs` (a performance.now() value). */
export function addMsSince(name: CounterName, startMs: number): void {
  count(name, performance.now() - startMs);
}

/** A copy of every counter's total since the process started. */
export function counterTotals(): Record<string, number> {
  return { ...bag() };
}

/** Tests only: back to zero. */
export function resetCounters(): void {
  const b = bag();
  for (const k of Object.keys(b)) b[k] = 0;
}

// --- classifiers: turn an identifying value into a fixed class -------------

/** Bluesky's own PDS hosts (the documented write limits apply) vs the rest. */
export function hostClass(host: string | null | undefined): HostClass {
  if (!host) return "other";
  const h = host.toLowerCase();
  return h === "bsky.social" || h.endsWith(".bsky.network") ? "bsky" : "other";
}

/** A TMDB API path ("/tv/1396/season/2") as a broad request kind. */
export function tmdbKind(path: string): TmdbKind {
  const p = path.replace(/\?.*$/, "");
  if (p.startsWith("/search/")) return "search";
  if (p.startsWith("/trending/")) return "trending";
  if (/^\/tv\/\d+\/recommendations$/.test(p)) return "recommendations";
  if (p.includes("/credits") || p.startsWith("/credit/") || p.endsWith("/aggregate_credits")) return "credits";
  if (/^\/tv\/\d+\/season\/\d+\/episode\//.test(p)) return "episode";
  if (/^\/tv\/\d+\/season\//.test(p)) return "season";
  if (/^\/tv\/\d+/.test(p)) return "show";
  if (p.startsWith("/person/")) return "person";
  if (p.startsWith("/movie/")) return "movie";
  return "other";
}

/** A request path as one of the HTTP route groups. */
export function httpGroup(pathname: string): HttpGroup {
  if (
    pathname.startsWith("/_next/") ||
    pathname.startsWith("/icons/") ||
    pathname.startsWith("/install/") ||
    /\.(?:js|css|png|svg|ico|webmanifest|txt|jpg|jpeg|webp|woff2?|map|html)$/.test(pathname)
  ) {
    return "static";
  }
  if (pathname === "/api/log" || pathname.startsWith("/api/log/")) return "api_log";
  if (pathname === "/api/import" || pathname.startsWith("/api/import/")) return "api_import";
  if (pathname.startsWith("/api/auth/")) return "api_auth";
  if (pathname === "/api" || pathname.startsWith("/api/")) return "api_other";
  return "pages";
}
