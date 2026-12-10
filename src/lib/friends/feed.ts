/**
 * The home's Friends row, the pure parts: which strangers' records the
 * network log index keeps (deriveNetworkLog), and how the newest logs of the
 * accounts a viewer follows become at most ten row items (collapseFriendsItems).
 *
 * These are other people's records, read off the public firehose: every field
 * is checked, strings are capped, and nothing but identifiers, numbers,
 * dates and the public note (capped, plain text; /activity shows it) is
 * kept — never tags or any other free text.
 *
 * Erasable TS with no imports, so scripts/friends-check.ts loads it under
 * Node's strip-types.
 */

export const NETWORK_COLLECTION = "at.stim.tv.log";

const DAY = 24 * 3600 * 1000;

/** At most this many items in the row. */
export const FRIENDS_MAX = 10;

/**
 * A log is an import or backfill, not "what they're watching", when the watch
 * is this much older than the log itself (a Trakt import, a catch-up of last
 * season), or when it is only known to the month or year. Such records are
 * never stored in the network index: they can't appear in the row anyway, and
 * an import is thousands of them.
 */
export const BACKFILL_GAP_MS = 7 * DAY;

/**
 * Rows older than this (by createdAt) are never stored, and pruned: an
 * activity feed of the last month, not a mirror.
 */
export const RETENTION_MS = 30 * DAY;

/** Newest rows kept per account: enough for a binge to collapse into one item. */
export const PER_ACCOUNT_CAP = 30;

/** Logs of one show by one person within this span collapse into one item. */
export const COLLAPSE_SPAN_MS = DAY;

/** A createdAt this far past the time we saw the record is not believed. */
const FUTURE_SLACK_MS = 5 * 60 * 1000;

const MAX_RKEY = 64;
/** A stored public note's ceiling (characters; the lexicon allows 30,000 bytes). */
export const NOTE_MAX = 30_000;

/** A public note as the index keeps it (see NetworkLog.note). */
export function cleanNote(v: unknown): string | null {
  if (typeof v !== "string") return null;
  // eslint-disable-next-line no-control-regex
  const t = v.replace(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "").trim();
  if (!t) return null;
  return t.length > NOTE_MAX ? t.slice(0, NOTE_MAX) : t;
}
const MAX_TMDB_ID = 12;
const MAX_DATE = 40;

export interface NetworkLog {
  rkey: string;
  /**
   * The log's public note (followed accounts only; the lexicon caps it at
   * 3,000 graphemes / 30,000 bytes): control characters stripped, trimmed,
   * cut at NOTE_MAX characters; null when there is none. Plain text only:
   * rendered as text, never logged or counted.
   */
  note: string | null;
  tmdbId: number;
  season: number;
  episode: number;
  watchedMs: number;
  watchedAtPrecision: "day" | null;
  createdMs: number;
}

export type NetworkVerdict =
  | { ok: true; row: NetworkLog }
  // Well-formed, but not something the row would show (a movie, an import,
  // a coarse date, too old): a delete of any earlier copy, nothing stored.
  | { ok: false; reason: "not-tv" | "backfill" | "too-old" }
  // Not a usable record at all.
  | { ok: false; reason: "invalid" };

// rkeys are record keys (TIDs here, but any valid record key is allowed).
const RKEY_RE = /^[A-Za-z0-9._:~-]{1,64}$/;
const ISO_RE = /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,9})?)?(?:Z|[+-]\d\d:\d\d)$/;
const DID_RE = /^did:(?:plc:[a-z2-7]{24}|web:[a-zA-Z0-9.:%-]{1,253})$/;

/** A DID we are willing to key rows by (did:plc, or a bounded did:web). */
export function isPlausibleDid(v: unknown): v is string {
  return typeof v === "string" && v.length <= 270 && DID_RE.test(v);
}

export function isPlausibleRkey(v: unknown): v is string {
  return typeof v === "string" && v.length <= MAX_RKEY && RKEY_RE.test(v) && v !== "." && v !== "..";
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function dateMs(v: unknown): number | null {
  if (typeof v !== "string" || v.length > MAX_DATE || !ISO_RE.test(v)) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
}

function smallInt(v: unknown, min: number, max: number): number | null {
  return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : null;
}

/**
 * One at.stim.tv.log record from a stranger → the lean row the Friends row
 * reads, or why not. `seenMs` is when we saw it (the Jetstream event time, or
 * now for a PDS read): createdAt may not be later than that (a little clock
 * skew allowed; past it, the record is dated `seenMs`).
 */
export function deriveNetworkLog(rkey: unknown, value: unknown, seenMs: number): NetworkVerdict {
  if (!isPlausibleRkey(rkey) || !isObj(value)) return { ok: false, reason: "invalid" };
  const mediaType = value.mediaType;
  if (typeof mediaType !== "string" || mediaType.length > 16) return { ok: false, reason: "invalid" };
  if (mediaType !== "tv") return { ok: false, reason: "not-tv" };
  const rawId = value.tmdbId;
  const idText = typeof rawId === "number" ? String(rawId) : typeof rawId === "string" ? rawId : "";
  if (idText.length === 0 || idText.length > MAX_TMDB_ID || !/^\d+$/.test(idText)) {
    return { ok: false, reason: "invalid" };
  }
  const tmdbId = Number(idText);
  if (!Number.isSafeInteger(tmdbId) || tmdbId <= 0) return { ok: false, reason: "invalid" };
  // An episode log: a show-level record (no season/episode) has nothing to say.
  const season = smallInt(value.season, 0, 1000);
  const episode = smallInt(value.episode, 0, 100000);
  if (season === null || episode === null) return { ok: false, reason: "invalid" };
  const watchedMs = dateMs(value.watchedAt);
  let createdMs = dateMs(value.createdAt);
  if (watchedMs === null || createdMs === null) return { ok: false, reason: "invalid" };
  const precision = value.watchedAtPrecision;
  if (precision !== undefined && precision !== null && typeof precision !== "string") {
    return { ok: false, reason: "invalid" };
  }
  if (precision === "month" || precision === "year") return { ok: false, reason: "backfill" };
  if (createdMs > seenMs + FUTURE_SLACK_MS) createdMs = seenMs;
  if (createdMs - watchedMs > BACKFILL_GAP_MS) return { ok: false, reason: "backfill" };
  if (seenMs - createdMs > RETENTION_MS) return { ok: false, reason: "too-old" };
  return {
    ok: true,
    row: {
      rkey,
      tmdbId,
      season,
      episode,
      watchedMs,
      watchedAtPrecision: precision === "day" ? "day" : null,
      createdMs,
      note: cleanNote(value.note),
    },
  };
}

// --- the row ------------------------------------------------------------------

/** A candidate log as the friends query returns it (newest createdAt first). */
export interface FriendLog {
  did: string;
  rkey: string;
  tmdbId: number;
  season: number;
  episode: number;
  createdMs: number;
}

export interface FriendsItem {
  did: string;
  tmdbId: number;
  /** The newest episode of the item. */
  season: number;
  episode: number;
  /** Distinct episodes in the item (1 for a single log). */
  episodes: number;
  /** createdAt of the newest log in the item. */
  createdMs: number;
  /** Stable key for React. */
  key: string;
  /** The logs the item stands for, newest first (/activity's notes). */
  members?: { rkey: string; season: number; episode: number }[];
}

/**
 * Newest-first candidate logs → at most `max` items. A person's consecutive
 * logs of the same show (consecutive in THEIR timeline: another friend's logs
 * in between don't split it, their own log of another show does) whose span
 * stays within COLLAPSE_SPAN_MS become one item: the newest episode, the
 * number of distinct episodes, the newest time. So one binge is one item, and
 * two friends still fill the row with up to ten.
 */
export function collapseFriendsItems(
  logs: FriendLog[],
  max: number = FRIENDS_MAX,
  span: number = COLLAPSE_SPAN_MS,
): FriendsItem[] {
  const items: FriendsItem[] = [];
  // Per person: their open item (the one their next-older log may join).
  const open = new Map<string, { item: FriendsItem; eps: Set<string>; closed: boolean }>();
  for (const l of logs) {
    const cur = open.get(l.did);
    if (cur && !cur.closed && cur.item.tmdbId === l.tmdbId && cur.item.createdMs - l.createdMs <= span) {
      cur.eps.add(`${l.season}:${l.episode}`);
      cur.item.episodes = cur.eps.size;
      cur.item.members?.push({ rkey: l.rkey, season: l.season, episode: l.episode });
      continue;
    }
    if (items.length >= max) {
      // Full: older logs can still join an open item, but start none.
      if (cur) cur.closed = true;
      continue;
    }
    const item: FriendsItem = {
      did: l.did,
      tmdbId: l.tmdbId,
      season: l.season,
      episode: l.episode,
      episodes: 1,
      createdMs: l.createdMs,
      key: `${l.did}/${l.rkey}`,
      members: [{ rkey: l.rkey, season: l.season, episode: l.episode }],
    };
    items.push(item);
    open.set(l.did, { item, eps: new Set([`${l.season}:${l.episode}`]), closed: false });
  }
  return items;
}

/**
 * The DOM id of a row/feed item on /activity (home cards link to
 * /activity#<it>): from the item's key (its author's DID and the rkey of the
 * run's newest log), the same in the home row and on the page.
 */
export function activityAnchor(key: string): string {
  return `a-${key.replace(/[^A-Za-z0-9_-]/g, "_")}`;
}

/** "S2E3", or "3 eps" for a collapsed item (the prefix before the title). */
export function friendsWhat(item: Pick<FriendsItem, "season" | "episode" | "episodes">): string {
  return item.episodes > 1 ? `${item.episodes} eps` : `S${item.season}E${item.episode}`;
}

// --- profiles -------------------------------------------------------------------

export interface FriendProfile {
  did: string;
  handle: string | null;
  displayName: string | null;
  avatar: string | null;
  /** The account's tvlog display name (at.stim.tv.settings), already cleaned; absent/null: none. */
  tvDisplayName?: string | null;
}

const HANDLE_RE = /^(?=.{3,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * One app.bsky.actor.getProfiles entry → what the row shows. The handle must
 * be a valid handle (Bluesky's "handle.invalid" counts as none), the display
 * name is trimmed, stripped of control characters and capped, and the avatar
 * must be a cdn.bsky.app image (the only host next/image may load here).
 */
export function deriveProfile(raw: unknown): FriendProfile | null {
  if (!isObj(raw) || !isPlausibleDid(raw.did)) return null;
  const h = typeof raw.handle === "string" ? raw.handle.toLowerCase() : "";
  const handle = h && h !== "handle.invalid" && HANDLE_RE.test(h) ? h : null;
  let displayName: string | null = null;
  if (typeof raw.displayName === "string") {
    // eslint-disable-next-line no-control-regex
    const clean = raw.displayName.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "").trim();
    displayName = clean ? [...clean].slice(0, 64).join("") : null;
  }
  let avatar: string | null = null;
  if (typeof raw.avatar === "string" && raw.avatar.length <= 512) {
    try {
      const u = new URL(raw.avatar);
      if (u.protocol === "https:" && u.hostname === "cdn.bsky.app" && u.pathname.startsWith("/img/") && !u.search) {
        avatar = u.toString();
      }
    } catch {
      avatar = null;
    }
  }
  return { did: raw.did, handle, displayName, avatar };
}

/**
 * The name tvlog shows for a person: their tvlog display name, else their
 * Bluesky display name, else the handle, else nothing (a row item is
 * skipped). The same order as src/lib/displayName.ts personName.
 */
export function friendName(p: FriendProfile | null | undefined): string | null {
  return p?.tvDisplayName || p?.displayName || p?.handle || null;
}
