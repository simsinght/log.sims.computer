/**
 * Every number behind the friend/guest tiers, in one place. Each has an env
 * override, but the NAS only passes the env vars its compose file lists (which
 * the owner controls), so the defaults here are the production values unless
 * someone adds a variable there on purpose.
 *
 * Friends: accounts the owner follows on Bluesky, plus friends.json `allow`,
 * minus `deny`; the owner always. Everyone else is a guest. See
 * docs/architecture.md → Friends and guests.
 *
 * Erasable TS, no imports: scripts/tiers-check.mjs loads it under Node's
 * native type-stripping.
 */

const MINUTE = 60_000;

function envInt(name: string, fallback: number, min: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= min ? Math.floor(n) : fallback;
}

function envStr(name: string, fallback: string): string {
  return process.env[name]?.trim() || fallback;
}

// --- who is a friend --------------------------------------------------------

/** The owner: always a friend; their Bluesky follows are the friend list. */
export const OWNER_DID = envStr("TVLOG_OWNER_DID", "did:plc:gqorgf2irpe5vy6osekgc3be");

/** Public, unauthenticated AppView the owner's follow list is read from. */
export const FOLLOWS_API = envStr("TVLOG_FOLLOWS_API", "https://public.api.bsky.app");

/** How often the cached follow list is refreshed in the background. */
export const FOLLOWS_REFRESH_MS = envInt("TVLOG_FOLLOWS_REFRESH_MIN", 60, 1) * MINUTE;

/**
 * An unknown account signing in triggers an early refresh (so someone the
 * owner just followed gets in as a friend), but at most this often, so a
 * stream of sign-ins can't hammer the API.
 */
export const FOLLOWS_SIGNIN_REFRESH_MIN_GAP_MS = 5 * MINUTE;

/** How long a sign-in waits for that refresh before deciding without it. */
export const FOLLOWS_SIGNIN_WAIT_MS = 4_000;

/** getFollows page size (the API maximum) and a ceiling on pages read. */
export const FOLLOWS_PAGE_SIZE = 100;
export const FOLLOWS_MAX_PAGES = 100;

/** Per-request timeout for one getFollows page. */
export const FOLLOWS_FETCH_TIMEOUT_MS = 8_000;

/** How often friends.json (manual allow/deny) is checked for changes. */
export const OVERRIDES_CHECK_MS = 15_000;

/** How long a handle in friends.json stays resolved before it is re-resolved. */
export const OVERRIDE_HANDLE_TTL_MS = 60 * MINUTE;

// --- what guests get --------------------------------------------------------

/** Guest accounts that may sign in at all; past it, new guests are refused. */
export const GUEST_CEILING = envInt("TVLOG_GUEST_CEILING", 25, 0);

/**
 * Test accounts: guests in every way (lookup limits, the import queue, what
 * they see), so guest behaviour can be tested with them, but they never take
 * one of the GUEST_CEILING places, and one is let in even when the places are
 * full. A comma-separated TVLOG_TEST_GUEST_DIDS replaces the list.
 */
export const TEST_GUEST_DIDS: readonly string[] = envStr(
  "TVLOG_TEST_GUEST_DIDS",
  [
    "did:plc:557ayvcmiuoh7atydfgnpkol", // simtest.bsky.social
    "did:plc:vgukuhhpsyf4d4kvhycxfomp", // probe account
    "did:plc:wwvjascsae2ceykkecsgnmeo", // probe account
  ].join(","),
)
  .split(",")
  .map((d) => d.trim())
  .filter(Boolean);

/**
 * Interactive TMDB lookups that miss the cache, per guest: a token bucket of
 * this many tokens, refilled at this many per minute. In memory; a restart
 * refills everyone.
 */
export const GUEST_TMDB_BURST = envInt("TVLOG_GUEST_TMDB_PER_MIN", 30, 1);
export const GUEST_TMDB_PER_MINUTE = GUEST_TMDB_BURST;

/**
 * Other people's profiles (/profile/<handle>) a guest may open per minute
 * that need reads of that person's PDS (a cache miss on an account the
 * index doesn't hold): a token bucket like the TMDB one. Index answers and
 * cached views are free.
 */
export const GUEST_PROFILE_READS_PER_MIN = envInt("TVLOG_GUEST_PROFILE_READS_PER_MIN", 10, 1);

/** Guest imports: one at a time across the server, the rest queue. */
export const GUEST_IMPORT_SLOTS = 1;

/** Guest imports: TMDB detail fetches in flight at once (friends get 4). */
export const GUEST_IMPORT_TMDB_CONCURRENCY = 1;

/** Guest imports: pause after each TMDB detail fetch. */
export const GUEST_IMPORT_TMDB_PAUSE_MS = 250;

/** Guest imports: pause between diary batches (friends: 250 ms). */
export const GUEST_IMPORT_BATCH_PAUSE_MS = 2_000;

/** Guest imports: pause after each show/watchlist write (friends: none). */
export const GUEST_IMPORT_WRITE_PAUSE_MS = 100;

/**
 * Largest export a guest may upload. The upload is buffered in memory and
 * unzipped synchronously, so an outsized file would stall every request.
 * Real Trakt exports are a few MB.
 */
export const GUEST_IMPORT_MAX_BYTES = envInt("TVLOG_GUEST_IMPORT_MAX_MB", 25, 1) * 1024 * 1024;
