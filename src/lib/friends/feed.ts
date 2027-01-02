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
 * Erasable TS whose only import (../displayName.ts) is relative and pure,
 * so scripts/friends-check.ts loads it under Node's strip-types.
 */
import { handleAsName } from "../displayName.ts";
import { BINGE_MIN_EPISODES, BINGE_STANDARD_EPISODE_MINUTES, bingeLevel, plausibleSpan, type BingeLevel } from "../showStats.ts";
import { aired } from "../showLog.ts";
import { WATCHLIST_LIST_TYPE } from "../lists.ts";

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
  /** The log is a rewatch (the rewatch glyph). */
  rewatch?: boolean;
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
      rewatch: value.rewatch === true,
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
  /** When it was watched (the record's watchedAt), when the query has it. */
  watchedMs?: number;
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
  /** watchedAt of the newest log in the item, when known. */
  watchedMs?: number;
  /** The logs the item stands for, newest first (/activity's notes). */
  members?: { rkey: string; season: number; episode: number; watchedMs?: number; runtime?: number | null }[];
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
      cur.item.members?.push({ rkey: l.rkey, season: l.season, episode: l.episode, watchedMs: l.watchedMs });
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
      watchedMs: l.watchedMs,
      key: `${l.did}/${l.rkey}`,
      members: [{ rkey: l.rkey, season: l.season, episode: l.episode, watchedMs: l.watchedMs }],
    };
    items.push(item);
    open.set(l.did, { item, eps: new Set([`${l.season}:${l.episode}`]), closed: false });
  }
  return items;
}

// --- the row's cards, side by side ------------------------------------------------

/** A log card as mergeRowCards reads it (server.ts HomeRowItem "log", before members are dropped). */
export interface RowLogCard {
  kind: "log";
  did: string;
  tmdbId: number;
  episodes: number;
  createdMs: number;
  members?: { rkey: string; season: number; episode: number }[];
  flags: { note: boolean; rewatch: boolean; heart: boolean };
}

/** A favorite or Watchlist-add card as mergeRowCards reads it: `shows`, every subject's show. */
export interface RowFavoriteCard {
  kind: "favorite" | "watchlist";
  did: string;
  createdMs: number;
  count: number;
  shows: number[];
}

/** The one show a card is about, or null (a favorite / Watchlist card of several shows). */
function cardShow(c: RowLogCard | RowFavoriteCard): number | null {
  if (c.kind === "log") return c.tmdbId;
  return c.shows.length > 0 && c.shows.every((s) => s === c.shows[0]) ? c.shows[0] : null;
}

/**
 * The home row, newest first → no two neighbouring cards by the same person
 * about the same show: they become one. Two logs: one run (the newer card's
 * episode and art, the distinct episodes of both counted, a note / rewatch /
 * heart mark kept if either had it). A log and a favorite: the log card, with
 * its heart. Two favorites (or two Watchlist adds): one, the counts added. A
 * Watchlist add never merges with a log or a favorite (it is not a watch and
 * not a heart). The merged card keeps the newer time (it stays where the pair
 * was).
 */
export function mergeRowCards<C extends RowLogCard | RowFavoriteCard>(cards: C[]): C[] {
  type L = Extract<C, RowLogCard>;
  type F = Extract<C, RowFavoriteCard>;
  const out: C[] = [];
  for (const c of cards) {
    const prev = out[out.length - 1];
    const show = cardShow(c);
    const watchlist = (x: C) => x.kind === "watchlist";
    if (!prev || prev.did !== c.did || show === null || cardShow(prev) !== show || watchlist(prev) !== watchlist(c)) {
      out.push(c);
      continue;
    }
    const createdMs = Math.max(prev.createdMs, c.createdMs);
    let merged: C;
    if (prev.kind === "log" && c.kind === "log") {
      const members = [...(prev.members ?? []), ...(c.members ?? [])];
      const eps = new Set(members.map((m) => `${m.season}:${m.episode}`));
      merged = {
        ...(prev as L),
        createdMs,
        members,
        episodes: Math.max(eps.size, prev.episodes, c.episodes),
        flags: {
          note: prev.flags.note || c.flags.note,
          rewatch: prev.flags.rewatch || c.flags.rewatch,
          heart: prev.flags.heart || c.flags.heart,
        },
      };
    } else if (prev.kind === "log" || c.kind === "log") {
      const log = (prev.kind === "log" ? prev : c) as L;
      merged = { ...log, createdMs, flags: { ...log.flags, heart: true } } as C;
    } else {
      merged = { ...(prev as F), createdMs, count: (prev as F).count + (c as F).count } as C;
    }
    out[out.length - 1] = merged;
  }
  return out;
}

/**
 * Picture per card so that no two neighbours show the same image when either
 * has another: `choices[i]` is card i's images in order of preference
 * (non-null; may be empty: the card shows no picture this rule picks).
 * `pinned[i]`: the card should keep its first choice if it can (a single
 * episode keeps its own still; a run or a favorite gives way). Left to
 * right; a card changes its picture only when it repeats its left
 * neighbour's. Returns the chosen image per card (null for an empty list).
 */
export function spreadImages(choices: string[][], pinned: boolean[] = []): (string | null)[] {
  const chosen: (string | null)[] = choices.map((c) => c[0] ?? null);
  const pick = (i: number, avoid: (string | null)[]): string | null =>
    choices[i].find((u) => !avoid.includes(u)) ?? null;
  for (let i = 1; i < choices.length; i++) {
    if (chosen[i] === null || chosen[i] !== chosen[i - 1]) continue;
    const left = i >= 2 ? chosen[i - 2] : null;
    const right = i + 1 < choices.length ? chosen[i + 1] : null;
    // The left neighbour gives way first when this card is pinned and it isn't.
    const leftAlt = pick(i - 1, [chosen[i], left]);
    if (pinned[i] && !pinned[i - 1] && leftAlt) {
      chosen[i - 1] = leftAlt;
      continue;
    }
    const own = pick(i, [chosen[i - 1], right]) ?? pick(i, [chosen[i - 1]]);
    if (own) chosen[i] = own;
    else if (leftAlt) chosen[i - 1] = leftAlt;
  }
  return chosen;
}

/** A card's art with `chosen` (one of its still / alternative stills / backdrop / poster) shown first. */
export function withImage<A extends { stillUrl: string | null; backdropUrl: string | null; posterUrl: string | null }>(
  art: A,
  chosen: string | null,
): A {
  if (chosen === null || chosen === art.stillUrl) return art;
  if (chosen === art.backdropUrl) return { ...art, stillUrl: null };
  if (chosen === art.posterUrl) return { ...art, stillUrl: null, backdropUrl: null };
  return { ...art, stillUrl: chosen };
}

/** A card's images in order: its still, other stills (a run's other episodes), the backdrop, the poster. */
export function imageChoices(art: { stillUrl: string | null; backdropUrl: string | null; posterUrl: string | null }, alt: string[] = []): string[] {
  return [...new Set([art.stillUrl, ...alt, art.backdropUrl, art.posterUrl].filter((u): u is string => !!u))];
}

/**
 * The DOM id of a row/feed item on /activity (home cards link to
 * /activity#<it>): from the item's key (its author's DID and the rkey of the
 * run's newest log), the same in the home row and on the page.
 */
export function activityAnchor(key: string): string {
  return `a-${key.replace(/[^A-Za-z0-9_-]/g, "_")}`;
}

/**
 * "S2E3", "3 eps" for a collapsed item, or what the card finished
 * ("Finished", "Season 2", "Seasons 1–3"; runLabel) when it did (the prefix
 * before the title).
 */
export function friendsWhat(
  item: Pick<FriendsItem, "season" | "episode" | "episodes"> & { runLabel?: string | null },
): string {
  if (item.runLabel) return item.runLabel;
  if (item.episodes > 1) return `${item.episodes} eps`;
  return `S${item.season}E${item.episode}`;
}

// --- binges -------------------------------------------------------------------------

/** A binge on Activity carries History's drawn binge word (BingeBadge); false: the plain word "binged". */
export const BINGE_DRAWN = true;

/**
 * The binge word a home Activity card shows (0: none): the card's level,
 * whatever its label. (Until December 2026 a label hid it on home.)
 */
export function cardBinge(card: { binge?: BingeLevel | null; runLabel?: string | null }): BingeLevel {
  return card.binge && card.binge > 0 ? card.binge : 0;
}

/**
 * What a home Activity card says it did ("5 eps", "Season 2", "Seasons 1–3",
 * "S2E4", "Finished": friendsWhat), or null for a binged show completion: the
 * card then says just "binged" (/activity keeps "Finished · 6 episodes · binged").
 */
export function cardWhat(
  card: Pick<FriendsItem, "season" | "episode" | "episodes"> & { binge?: BingeLevel | null; runLabel?: string | null },
): string | null {
  return cardBinge(card) > 0 && card.runLabel === "Finished" ? null : friendsWhat(card);
}

/**
 * A unit's binge level, by History's rule (src/lib/showStats.ts, the
 * BingeBadge levels) applied to the unit's logs: per season with at least
 * BINGE_MIN_EPISODES distinct episodes whose watch times are plausible (not
 * a bulk mark: plausibleSpan), the minutes watched (each episode's runtime,
 * 45 when unknown) over the days they span (at least one); levels at 1, 2,
 * 3 and 4 standard (45-minute) episodes a day (bingeLevel). An Activity
 * unit is at most a day, so this is the minutes watched in that sitting-day:
 * four hour-long episodes are a fire, four half-hours smoulder.
 */
export function unitBingeLevel(
  logs: readonly { season?: number; episode?: number; watchedMs?: number; runtime?: number | null }[],
): BingeLevel {
  const bySeason = new Map<number, Map<number, { t: number; runtime: number | null }>>();
  for (const l of logs) {
    if (l.season === undefined || l.episode === undefined || typeof l.watchedMs !== "number") continue;
    const eps = bySeason.get(l.season) ?? new Map();
    const prev = eps.get(l.episode);
    // An episode's first watch in the unit, as History counts first watches.
    if (!prev || l.watchedMs < prev.t) eps.set(l.episode, { t: l.watchedMs, runtime: l.runtime ?? null });
    bySeason.set(l.season, eps);
  }
  let minutes = 0;
  let days = 0;
  for (const eps of bySeason.values()) {
    if (eps.size < BINGE_MIN_EPISODES) continue;
    const known = [...eps.values()].map((e) => e.runtime).filter((r): r is number => typeof r === "number" && r > 0);
    const runtime = known.length ? Math.round(known.reduce((x, y) => x + y, 0) / known.length) : null;
    const span = plausibleSpan([...eps.values()].map((e) => e.t), runtime);
    if (span === null) continue;
    minutes += [...eps.values()].reduce((m, e) => m + (e.runtime && e.runtime > 0 ? e.runtime : runtime ?? BINGE_STANDARD_EPISODE_MINUTES), 0);
    days += Math.max(span / DAY, 1);
  }
  return bingeLevel(minutes, days);
}

// --- whole seasons and shows ------------------------------------------------------

/**
 * A season's aired episode numbers when it has finished airing, else null:
 * the season listing (cached TMDB, as the feed already reads it) has an
 * episode, every one has an air date on or before `today`, and the show's
 * next scheduled episode (if any) is not in this season. Specials (season 0)
 * never count: they are a grab bag, not a season one finishes.
 */
export function finishedSeasonEpisodes(
  season: number,
  episodes: readonly { episodeNumber: number; airDate: string | null }[] | null | undefined,
  nextToAir: { season: number } | null | undefined,
  today: string,
): number[] | null {
  if (season < 1 || !episodes || episodes.length === 0) return null;
  if (nextToAir && nextToAir.season === season) return null;
  if (!episodes.every((e) => aired(e.airDate, today))) return null;
  return [...new Set(episodes.map((e) => e.episodeNumber))].sort((a, b) => a - b);
}

/**
 * What a show's cached TMDB data says is finished: each regular season that
 * has finished airing as [season, episodes] (its episodes are 1..episodes),
 * and whether the whole show has ended (status Ended / Canceled, nothing
 * scheduled, every regular season finished). Null when nothing is.
 */
export interface ShowDone {
  ended: boolean;
  seasons: [number, number][];
}

const ENDED = new Set(["ended", "canceled", "cancelled"]);

/**
 * ShowDone from the show detail and whichever season listings the feed
 * already read (`listings`: season → episodes). A season with a listing is
 * judged by it (finishedSeasonEpisodes; its episodes must be numbered
 * 1..n); one without, by the show's summary (its episode count, TMDB's last
 * aired episode and the next scheduled one). No other reads.
 */
export function showDone(
  show: {
    status: string | null;
    nextToAir: { season: number } | null;
    lastAired: { season: number; episode: number } | null;
    seasons: readonly { seasonNumber: number; episodeCount: number }[];
  },
  listings: ReadonlyMap<number, readonly { episodeNumber: number; airDate: string | null }[] | null>,
  today: string,
): ShowDone | null {
  const regular = show.seasons.filter((s) => s.seasonNumber >= 1 && s.episodeCount >= 1);
  const seasons: [number, number][] = [];
  for (const s of regular) {
    const n = s.seasonNumber;
    const listing = listings.get(n);
    if (listing) {
      const aired = finishedSeasonEpisodes(n, listing, show.nextToAir, today);
      if (aired && aired.every((e, i) => e === i + 1)) seasons.push([n, aired.length]);
      continue;
    }
    const next = show.nextToAir;
    const last = show.lastAired;
    if (next && next.season <= n) continue;
    if (!last || last.season < n || (last.season === n && last.episode < s.episodeCount)) continue;
    seasons.push([n, s.episodeCount]);
  }
  const ended =
    ENDED.has((show.status ?? "").toLowerCase()) && !show.nextToAir && regular.length > 0 && seasons.length === regular.length;
  if (!ended && seasons.length === 0) return null;
  return { ended, seasons: seasons.sort((a, b) => a[0] - b[0]) };
}

/**
 * What a run finished: each finished-airing season whose FINAL episode is
 * in the run (`seasons`), and the whole show when it has ended and the run
 * holds the final episode of its last season (`show`). When the person's
 * own progress is known (`personDone`: the finished seasons every aired
 * episode of which they have watched, from their public shelf in the
 * index; null = unknown), a season or the show counts only if they have
 * watched all of it; unknown, the finale alone decides. Order and repeats
 * don't matter; specials never count.
 */
export function finishedInRun(
  logs: readonly { season?: number; episode?: number }[],
  done: ShowDone | null | undefined,
  personDone: readonly number[] | null | undefined,
): { show: boolean; seasons: number[] } {
  if (!done || done.seasons.length === 0) return { show: false, seasons: [] };
  const has = new Set(logs.map((l) => `${l.season}:${l.episode}`));
  const known = personDone ? new Set(personDone) : null;
  const seasons = done.seasons
    .filter(([n, count]) => n >= 1 && count >= 1 && has.has(`${n}:${count}`) && (!known || known.has(n)))
    .map(([n]) => n)
    .sort((x, y) => x - y);
  const [lastN, lastCount] = done.seasons.reduce((m, sc) => (sc[0] > m[0] ? sc : m), done.seasons[0]);
  const show =
    done.ended && has.has(`${lastN}:${lastCount}`) && (!known || done.seasons.every(([n]) => known.has(n)));
  return { show, seasons };
}

/** Season numbers → spans of consecutive ones ([1, 2, 3, 5] → [1, 3], [5, 5]). */
export function seasonSpans(seasons: readonly number[]): [number, number][] {
  const out: [number, number][] = [];
  for (const s of [...new Set(seasons)].sort((a, b) => a - b)) {
    const last = out[out.length - 1];
    if (last && s === last[1] + 1) last[1] = s;
    else out.push([s, s]);
  }
  return out;
}

/** "Season 2", or "Seasons 1–3" (en dash). */
export function seasonsLabel(from: number, to: number): string {
  return from === to ? `Season ${from}` : `Seasons ${from}–${to}`;
}

/** "2", "1–3", "1–3 and 5", "1, 3 and 5". */
function spanList(spans: readonly [number, number][]): string {
  const parts = spans.map(([a, b]) => (a === b ? `${a}` : `${a}–${b}`));
  return parts.length <= 1 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/** "Season 2", "Seasons 1–3", "Seasons 1 and 3". */
function seasonsPhrase(seasons: readonly number[]): string {
  const spans = seasonSpans(seasons);
  return spans.length === 1 && spans[0][0] === spans[0][1] ? `Season ${spans[0][0]}` : `Seasons ${spanList(spans)}`;
}

/**
 * How a unit says what was finished: "Finished" (the show); for seasons,
 * wording "a" "Finished Season 2" / "Finished Seasons 1–3", wording "b"
 * "Season 2 finished". Null when nothing was.
 */
export function finishedText(f: { show: boolean; seasons: readonly number[] }, wording: "a" | "b" = "a"): string | null {
  if (f.show) return "Finished";
  if (f.seasons.length === 0) return null;
  const what = seasonsPhrase(f.seasons);
  return wording === "a" ? `Finished ${what}` : `${what} finished`;
}

/**
 * A home card's label (members, after the row's merge): "Finished" when it
 * finished the show; "Season 2" / "Seasons 1–3" when it finished one span
 * of seasons and every regular episode on it is in that span; else null
 * ("N eps" / "S2E3"). Specials neither count nor block.
 */
export function runLabel(card: {
  members?: { season: number; episode: number }[];
  showDone?: ShowDone | null;
  personDone?: number[] | null;
}): string | null {
  const members = card.members ?? [];
  if (members.length === 0) return null;
  const f = finishedInRun(members, card.showDone, card.personDone);
  if (f.show) return "Finished";
  const spans = seasonSpans(f.seasons);
  if (spans.length !== 1) return null;
  const [from, to] = spans[0];
  if (members.some((m) => m.season >= 1 && (m.season < from || m.season > to))) return null;
  return seasonsLabel(from, to);
}

// --- /activity units -------------------------------------------------------------------

/** What activityUnits reads off an /activity item (server.ts ActivityItem). */
export interface FoldItem {
  kind: string;
  key: string;
  createdMs?: number;
  tmdbId?: number;
  season?: number;
  episode?: number;
  /** The show's finished seasons / end (showDone), the same on every log of a show. */
  showDone?: ShowDone | null;
  /** A favorite's / Watchlist add's subjects (events only). */
  subjects?: readonly { tmdbId: number; season: number | null; episode: number | null }[];
  /** The person's fully watched finished seasons of the show (their shelf), null = unknown. */
  personDone?: number[] | null;
  notes?: readonly unknown[];
  /** When the log was watched (watchedAt), when known (unitBingeLevel). */
  watchedMs?: number;
  /** The episode's runtime in minutes, when known (unitBingeLevel). */
  runtime?: number | null;
}

/** /activity's units for one person's stretch of items. */
export type ActivityUnit<T> =
  /**
   * A run: one person's consecutive logs of one show, each its own card
   * (`logs`, newest first). `finished`: what it finished (finishedInRun);
   * `text`: what the unit says ("Finished Season 2", "Finished", "5 episodes").
   */
  | {
      type: "run";
      key: string;
      logs: T[];
      finished: { show: boolean; seasons: number[] };
      text: string;
      /** The run's binge level (unitBingeLevel; 0 none): the line carries the BingeBadge. */
      binge: BingeLevel;
      /**
       * What the person favorited of this show right next to the run
       * (mergeFavorites): the show, seasons of it, episodes among the run's
       * ("S:E"); null when nothing. `absorbed`: keys of favorite items
       * drawn into this unit whole (their anchors land here).
       */
      favorite: { show: boolean; seasons: number[]; episodes: string[] } | null;
      absorbed: string[];
    }
  /**
   * Consecutive favorites (or consecutive Watchlist adds): one unit, `items`
   * in order (each may already hold several subjects: collapseEvents).
   */
  | { type: "events"; key: string; kind: string; items: T[] };

/**
 * A run unit's one descriptor line: always the number of episodes logged in
 * the run (the strip's cards, not the season's total), after what it
 * finished if anything: "Finished Season 4 \u00b7 6 episodes", "Finished \u00b7 5
 * episodes", "Finished Seasons 1\u20132 \u00b7 11 episodes", "5 episodes",
 * "Finished \u00b7 1 episode", "1 episode". Which episodes is said by the cards'
 * captions, so the line never repeats them.
 */
export function unitLine(
  finished: { show: boolean; seasons: readonly number[] },
  logs: readonly unknown[],
  wording: "a" | "b" = "a",
): string {
  const what = finishedText(finished, wording);
  const count = `${logs.length} episode${logs.length === 1 ? "" : "s"}`;
  return what ? `${what} \u00b7 ${count}` : count;
}

/**
 * A run's logs newest first, as a set (the order they come in doesn't
 * matter): by time, and at the same time (a bulk mark) the later season /
 * episode first.
 */
export function runOrder<T extends FoldItem>(run: readonly T[]): T[] {
  return [...run].sort(
    (a, b) =>
      (b.createdMs ?? 0) - (a.createdMs ?? 0) ||
      (b.season ?? -1) - (a.season ?? -1) ||
      (b.episode ?? -1) - (a.episode ?? -1) ||
      (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
  );
}

/**
 * One person's /activity items for one day (newest first) → the units the
 * page shows. Every show gets ONE unit, all its logs that day, each its own
 * card, with what it finished; a favorite, a Watchlist add or logs of
 * another show between its logs don't split it. Favorites in a row are one
 * unit, and so are Watchlist adds in a row (logs between them don't count;
 * the other kind does). A favorite of a show that has a unit joins it
 * (mergeFavorites). Units are ordered by their newest event. Nothing is
 * ever hidden. As more pages load the whole day is regrouped, so a show
 * split across pages becomes one unit again.
 */
export function activityUnits<T extends FoldItem>(items: readonly T[], wording: "a" | "b" = "a"): ActivityUnit<T>[] {
  type Slot = { at: number; order: number; unit: ActivityUnit<T> };
  const slots: Slot[] = [];
  // Logs by show, in the order each show first appears.
  const byShow = new Map<number | undefined, T[]>();
  const showOrder: (number | undefined)[] = [];
  // Events: runs of one kind, logs between them ignored.
  let open: { kind: string; items: T[] } | null = null;
  const events: { kind: string; items: T[]; order: number }[] = [];
  items.forEach((it, idx) => {
    if (it.kind === "log") {
      if (!byShow.has(it.tmdbId)) {
        byShow.set(it.tmdbId, []);
        showOrder.push(it.tmdbId);
      }
      byShow.get(it.tmdbId)!.push(it);
      return;
    }
    if (open && open.kind === it.kind) {
      open.items.push(it);
      return;
    }
    open = { kind: it.kind, items: [it] };
    events.push({ ...open, order: idx });
    events[events.length - 1].items = open.items;
  });
  const newestOf = (xs: readonly T[]) => Math.max(...xs.map((x) => x.createdMs ?? 0));
  showOrder.forEach((show, k) => {
    const logs = runOrder(byShow.get(show)!);
    const done = logs.find((l) => l.showDone)?.showDone ?? null;
    const person = logs.find((l) => l.personDone !== undefined)?.personDone ?? null;
    const finished = finishedInRun(logs, done, person);
    const binge = unitBingeLevel(logs);
    slots.push({
      at: newestOf(logs),
      order: items.indexOf(byShow.get(show)![0]),
      unit: {
        type: "run",
        key: byShow.get(show)![0].key,
        logs,
        finished,
        binge,
        text: unitLine(finished, logs, wording),
        favorite: null,
        absorbed: [],
      },
    });
    void k;
  });
  for (const e of events) {
    slots.push({ at: newestOf(e.items), order: e.order, unit: { type: "events", key: e.items[0].key, kind: e.kind, items: e.items } });
  }
  // Newest event first; ties keep the order the items came in.
  slots.sort((x, y) => y.at - x.at || x.order - y.order);
  return mergeFavorites(slots.map((x) => x.unit));
}

/**
 * Favorites of a show that has a unit in the same stretch (one person, one
 * day) join that unit: each favorite of the run's show (the show, a season
 * the run has logs of, or one of the run's episodes) moves onto the run
 * (`favorite`), wherever it sits in the day, and the favorites unit keeps
 * the rest (gone when nothing is left). Favorites of other shows and
 * Watchlist adds are left alone.
 */
export function mergeFavorites<T extends FoldItem>(units: ActivityUnit<T>[]): ActivityUnit<T>[] {
  const out = units.map((u) => (u.type === "events" ? { ...u, items: [...u.items] } : { ...u }));
  for (const u of out) {
    if (u.type !== "run") continue;
    const show = u.logs[0].tmdbId;
    const seasons = new Set(u.logs.map((l) => l.season));
    const episodes = new Set(u.logs.map((l) => `${l.season}:${l.episode}`));
    for (const n of out) {
      if (n.type !== "events" || n.kind !== "favorite") continue;
      const kept: T[] = [];
      for (const item of n.items) {
        const subs = item.subjects ?? [];
        const take = subs.filter(
          (sj) =>
            sj.tmdbId === show &&
            (sj.season === null ||
              (sj.episode === null ? seasons.has(sj.season) : episodes.has(`${sj.season}:${sj.episode}`))),
        );
        if (take.length === 0) {
          kept.push(item);
          continue;
        }
        const f = u.favorite ?? { show: false, seasons: [], episodes: [] };
        for (const sj of take) {
          if (sj.season === null) f.show = true;
          else if (sj.episode === null) f.seasons = [...new Set([...f.seasons, sj.season])].sort((a, b) => a - b);
          else f.episodes = [...new Set([...f.episodes, `${sj.season}:${sj.episode}`])];
        }
        u.favorite = f;
        const rest = subs.filter((sj) => !take.includes(sj));
        if (rest.length === 0) u.absorbed = [...u.absorbed, item.key];
        else kept.push({ ...item, subjects: rest });
      }
      n.items = kept;
      if (kept.length > 0) n.key = kept[0].key;
    }
  }
  return out.filter((u) => u.type !== "events" || u.items.length > 0);
}

/**
 * What a run's heading says, next to the show's title, for a show or season
 * favorite right next to it: "favorited" (the show, or seasons that are all
 * the run covers), "favorited Season 2" when the run covers more than the
 * favorited seasons; null when only episodes were favorited (favoriteCount).
 */
export function favoriteLabel(
  fav: { show: boolean; seasons: readonly number[]; episodes: readonly string[] } | null,
  logs: readonly { season?: number }[],
): string | null {
  if (!fav) return null;
  if (fav.show) return "favorited";
  if (fav.seasons.length === 0) return null;
  const runSeasons = new Set(logs.map((l) => l.season).filter((x): x is number => x !== undefined && x >= 1));
  const covered = [...runSeasons].every((x) => fav.seasons.includes(x));
  return covered ? "favorited" : `favorited ${seasonsPhrase(fav.seasons)}`;
}

/** A run's line's favorite count, for episodes of the run favorited right next to it: "1 favorite", "2 favorites"; null for none. */
export function favoriteCount(fav: { episodes: readonly string[] } | null): string | null {
  const n = fav?.episodes.length ?? 0;
  return n === 0 ? null : `${n} favorite${n === 1 ? "" : "s"}`;
}

/**
 * Whether an /activity episode card carries the heart: only for a favorite
 * of that very episode (the index's, or one right next to the run). A show
 * or season favorite lights no card: the heading says it.
 */
export function cardHeart(
  flags: { heartEpisode?: boolean },
  fav: { episodes: readonly string[] } | null,
  season: number,
  episode: number,
): boolean {
  return !!flags.heartEpisode || (fav?.episodes.includes(`${season}:${episode}`) ?? false);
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
  return p?.tvDisplayName || p?.displayName || handleAsName(p?.handle) || null;
}

// --- favorites and Watchlist adds (Activity kinds) ------------------------------

export const FAVORITE_COLLECTION_NSID = "at.stim.tv.favorite";
// Seasons and episodes have their own collections since December 2026
// (src/lib/favorites.ts); at.stim.tv.favorite still carries legacy ones.
export const FAVORITE_SEASON_COLLECTION_NSID = "at.stim.tv.favoriteSeason";
export const FAVORITE_EPISODE_COLLECTION_NSID = "at.stim.tv.favoriteEpisode";
export const FAVORITE_COLLECTION_NSIDS = [
  FAVORITE_COLLECTION_NSID,
  FAVORITE_SEASON_COLLECTION_NSID,
  FAVORITE_EPISODE_COLLECTION_NSID,
] as const;
/** Every collection that makes Activity events. */
export const EVENT_COLLECTION_NSIDS: readonly string[] = [...FAVORITE_COLLECTION_NSIDS, "at.stim.tv.listItem"];
export const LIST_ITEM_COLLECTION_NSID = "at.stim.tv.listItem";
/** The public Watchlist shelf's listType (never custom or friends/private lists): ../lists.ts. */
export { WATCHLIST_LIST_TYPE };

/**
 * An event is kept only when its own date (createdAt / addedAt) is this
 * close to when it was seen: imports and the one-time list copy carry old
 * dates (the original add), so they never reach the feed.
 */
export const EVENT_RECENT_MS = 2 * DAY;

/** More than this many events of one kind from one account within EVENT_BURST_WINDOW_MS: an import / bulk action, dropped. */
export const EVENT_BURST_MAX = 5;
export const EVENT_BURST_WINDOW_MS = 60_000;

export interface NetworkEvent {
  rkey: string;
  kind: "favorite" | "watchlist";
  tmdbId: number;
  season: number | null;
  episode: number | null;
  createdMs: number;
}

function smallId(v: unknown): number | null {
  const t = typeof v === "number" ? String(v) : typeof v === "string" ? v : "";
  if (t.length === 0 || t.length > MAX_TMDB_ID || !/^\d+$/.test(t)) return null;
  const n = Number(t);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/**
 * A favorite or listItem record from a stranger → the event the feed shows,
 * or why not. Favorites: the favorites lexicon's rules (tv only; the key IS
 * the subject; season/episode optional). List items: only the public
 * Watchlist shelf (tv_show_watchlist, a TV show), never custom lists. Both:
 * the record's own date must be recent (`seenMs` - EVENT_RECENT_MS); nothing
 * but identifiers and the date is kept.
 */
export function deriveNetworkEvent(
  collection: string,
  rkey: unknown,
  value: unknown,
  seenMs: number,
): { ok: true; row: NetworkEvent } | { ok: false; reason: "invalid" | "not-shown" | "not-recent" } {
  if (!isPlausibleRkey(rkey) || !isObj(value)) return { ok: false, reason: "invalid" };
  let row: NetworkEvent;
  if ((FAVORITE_COLLECTION_NSIDS as readonly string[]).includes(collection)) {
    if (value.mediaType !== undefined && value.mediaType !== "tv") return { ok: false, reason: "not-shown" };
    const tmdbId = smallId(value.tmdbId);
    if (tmdbId === null) return { ok: false, reason: "invalid" };
    const season = value.season === undefined ? null : smallInt(value.season, 0, 1000);
    const episode = value.episode === undefined ? null : smallInt(value.episode, 0, 100000);
    if ((value.season !== undefined && season === null) || (value.episode !== undefined && episode === null)) {
      return { ok: false, reason: "invalid" };
    }
    if (episode !== null && season === null) return { ok: false, reason: "invalid" };
    // A season / episode collection holds only its own kind (the legacy
    // collection takes any).
    if (collection === FAVORITE_SEASON_COLLECTION_NSID && (season === null || episode !== null)) {
      return { ok: false, reason: "invalid" };
    }
    if (collection === FAVORITE_EPISODE_COLLECTION_NSID && episode === null) return { ok: false, reason: "invalid" };
    const createdMs = dateMs(value.createdAt);
    if (createdMs === null) return { ok: false, reason: "invalid" };
    row = { rkey, kind: "favorite", tmdbId, season, episode, createdMs };
  } else if (collection === LIST_ITEM_COLLECTION_NSID) {
    if (value.listType !== WATCHLIST_LIST_TYPE) return { ok: false, reason: "not-shown" };
    if (value.creativeWorkType !== undefined && value.creativeWorkType !== "tv_show") return { ok: false, reason: "not-shown" };
    const ids = isObj(value.identifiers) ? value.identifiers : {};
    const tmdbId = smallId(ids.tmdbId ?? ids.tmdbTvSeriesId);
    if (tmdbId === null) return { ok: false, reason: "invalid" };
    const createdMs = dateMs(value.addedAt);
    if (createdMs === null) return { ok: false, reason: "invalid" };
    row = { rkey, kind: "watchlist", tmdbId, season: null, episode: null, createdMs };
  } else {
    return { ok: false, reason: "invalid" };
  }
  if (row.createdMs > seenMs + FUTURE_SLACK_MS) row.createdMs = seenMs;
  if (seenMs - row.createdMs > EVENT_RECENT_MS) return { ok: false, reason: "not-recent" };
  return { ok: true, row };
}

/**
 * Burst detection for the live feed: note(did, kind, t) counts an event at
 * `t`; true when this account has sent more than `max` of that kind within
 * `windowMs` (an import or a bulk action): the caller drops it, and the
 * first time also the ones that got in during the window. Bounded memory.
 */
export function createBurstGate(max: number = EVENT_BURST_MAX, windowMs: number = EVENT_BURST_WINDOW_MS, cap = 5_000) {
  const seen = new Map<string, { t: number; ref: string }[]>();
  return {
    /** `ref` identifies the event (collection/rkey); `earlier`: the refs in the window before this one, to drop on the first burst. */
    note(did: string, kind: string, t: number, ref = ""): { burst: boolean; first: boolean; earlier: string[] } {
      const k = `${did} ${kind}`;
      const ts = (seen.get(k) ?? []).filter((x) => t - x.t < windowMs);
      const earlier = ts.map((x) => x.ref);
      ts.push({ t, ref });
      if (!seen.has(k) && seen.size >= cap) seen.delete(seen.keys().next().value as string);
      seen.set(k, ts.slice(-(max + 2)));
      return { burst: ts.length > max, first: ts.length === max + 1, earlier };
    },
  };
}

/** The same rule over a catch-up page (by the records' own dates): drop every event in a burst. */
export function dropBursts(rows: NetworkEvent[], max: number = EVENT_BURST_MAX, windowMs: number = EVENT_BURST_WINDOW_MS): NetworkEvent[] {
  const byKind = new Map<string, NetworkEvent[]>();
  for (const r of rows) byKind.set(r.kind, [...(byKind.get(r.kind) ?? []), r]);
  const out: NetworkEvent[] = [];
  for (const list of byKind.values()) {
    const sorted = [...list].sort((a, b) => a.createdMs - b.createdMs);
    for (const r of sorted) {
      const near = sorted.filter((x) => Math.abs(x.createdMs - r.createdMs) < windowMs).length;
      if (near <= max) out.push(r);
    }
  }
  return out;
}

/** Feed items for events: one person's consecutive events of one kind within a day collapse into one. */
export interface EventItem {
  kind: "favorite" | "watchlist";
  did: string;
  createdMs: number;
  key: string;
  subjects: { tmdbId: number; season: number | null; episode: number | null }[];
}

export function collapseEvents(events: (NetworkEvent & { did: string })[], span: number = COLLAPSE_SPAN_MS): EventItem[] {
  const out: EventItem[] = [];
  const open = new Map<string, EventItem>();
  for (const e of events) {
    const k = `${e.did} ${e.kind}`;
    const cur = open.get(k);
    if (cur && cur.createdMs - e.createdMs <= span) {
      if (!cur.subjects.some((s) => s.tmdbId === e.tmdbId && s.season === e.season && s.episode === e.episode)) {
        cur.subjects.push({ tmdbId: e.tmdbId, season: e.season, episode: e.episode });
      }
      continue;
    }
    const item: EventItem = {
      kind: e.kind,
      did: e.did,
      createdMs: e.createdMs,
      key: `${e.did}/e/${e.rkey}`,
      subjects: [{ tmdbId: e.tmdbId, season: e.season, episode: e.episode }],
    };
    out.push(item);
    open.set(k, item);
  }
  return out;
}
