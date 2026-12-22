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

/** A favorite card as mergeRowCards reads it: `shows`, every subject's show. */
export interface RowFavoriteCard {
  kind: "favorite";
  did: string;
  createdMs: number;
  count: number;
  shows: number[];
}

/** The one show a card is about, or null (a favorite card of several shows). */
function cardShow(c: RowLogCard | RowFavoriteCard): number | null {
  if (c.kind === "log") return c.tmdbId;
  return c.shows.length > 0 && c.shows.every((s) => s === c.shows[0]) ? c.shows[0] : null;
}

/**
 * The home row, newest first → no two neighbouring cards by the same person
 * about the same show: they become one. Two logs: one run (the newer card's
 * episode and art, the distinct episodes of both counted, a note / rewatch /
 * heart mark kept if either had it). A log and a favorite: the log card, with
 * its heart. Two favorites: one, the counts added. The merged card keeps the
 * newer time (it stays where the pair was).
 */
export function mergeRowCards<C extends RowLogCard | RowFavoriteCard>(cards: C[]): C[] {
  type L = Extract<C, RowLogCard>;
  type F = Extract<C, RowFavoriteCard>;
  const out: C[] = [];
  for (const c of cards) {
    const prev = out[out.length - 1];
    const show = cardShow(c);
    if (!prev || prev.did !== c.did || show === null || cardShow(prev) !== show) {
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
 * "S2E3", "3 eps" for a collapsed item, or the run's whole-show / whole-season
 * label ("Finished", "Season 2", "Seasons 1–3"; runLabel) when it has one
 * (the prefix before the title).
 */
export function friendsWhat(item: Pick<FriendsItem, "season" | "episode" | "episodes"> & { runLabel?: string | null }): string {
  if (item.episodes > 1 && item.runLabel) return item.runLabel;
  return item.episodes > 1 ? `${item.episodes} eps` : `S${item.season}E${item.episode}`;
}

// --- whole seasons and shows ------------------------------------------------------

/** Fewest aired episodes for one season (or a whole show) to stand as one row / label. */
const SEASON_MIN_EPISODES = 2;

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
  if (!episodes.every((e) => e.airDate !== null && e.airDate <= today)) return null;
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
 * Which of `done`'s finished seasons `logs` cover completely (every episode
 * 1..n logged; order and repeats don't matter), and whether they cover the
 * whole ended show (every regular season, at least two episodes in all).
 * Specials are ignored either way.
 */
export function wholeSpans(
  logs: readonly { season?: number; episode?: number }[],
  done: ShowDone | null | undefined,
): { finished: boolean; seasons: number[] } {
  if (!done) return { finished: false, seasons: [] };
  const have = new Map<number, Set<number>>();
  for (const l of logs) {
    if (l.season === undefined || l.episode === undefined || l.season < 1) continue;
    const s = have.get(l.season) ?? new Set<number>();
    s.add(l.episode);
    have.set(l.season, s);
  }
  const seasons: number[] = [];
  for (const [n, count] of done.seasons) {
    const got = have.get(n);
    let all = !!got;
    for (let e = 1; all && e <= count; e++) all = got!.has(e);
    if (all) seasons.push(n);
  }
  const total = done.seasons.reduce((a, [, c]) => a + c, 0);
  const finished = done.ended && seasons.length === done.seasons.length && total >= SEASON_MIN_EPISODES;
  return { finished, seasons };
}

/**
 * Whole seasons → the spans that stand as rows / labels: consecutive season
 * numbers merge ([1, 2, 3, 5] → [1, 3], [5, 5]); a lone season needs at
 * least two episodes.
 */
export function seasonSpans(seasons: readonly number[], done: ShowDone | null | undefined): [number, number][] {
  const count = new Map(done?.seasons ?? []);
  const out: [number, number][] = [];
  for (const s of [...new Set(seasons)].sort((a, b) => a - b)) {
    const last = out[out.length - 1];
    if (last && s === last[1] + 1) last[1] = s;
    else out.push([s, s]);
  }
  return out.filter(([a, b]) => a !== b || (count.get(a) ?? 0) >= SEASON_MIN_EPISODES);
}

/** "Season 2", or "Seasons 1–3" (en dash). */
export function seasonsLabel(from: number, to: number): string {
  return from === to ? `Season ${from}` : `Seasons ${from}–${to}`;
}

/**
 * A home card's label for its run (members), when it has one: "Finished"
 * (the whole ended show), else "Season N" / "Seasons a–b" when its regular
 * episodes are exactly one span of whole finished seasons; null otherwise
 * ("N eps"). Specials among the members neither count nor block.
 */
export function runLabel(card: {
  episodes: number;
  members?: { season: number; episode: number }[];
  showDone?: ShowDone | null;
}): string | null {
  const members = card.members ?? [];
  if (card.episodes < 2 || members.length === 0) return null;
  const w = wholeSpans(members, card.showDone);
  if (w.finished) return "Finished";
  const spans = seasonSpans(w.seasons, card.showDone);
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
  notes?: readonly unknown[];
}

/** One card of a run's strip. */
export type StripCard<T> =
  /** One logged episode (its still). */
  | { type: "episode"; log: T }
  /** Whole finished seasons from..to (one when from = to; a poster): their logs. */
  | { type: "seasons"; logs: T[]; from: number; to: number }
  /** The whole ended show ("Finished"; a poster): every log of the run, specials too. */
  | { type: "show"; logs: T[] };

/** /activity's units for one person's stretch of items. */
export type ActivityUnit<T> =
  /** A run: one person's consecutive logs of one show; `key` is its first (newest) log's. */
  | { type: "run"; key: string; logs: T[]; cards: StripCard<T>[]; coverage: string }
  /** Anything else (a favorite, a Watchlist add) as its own row. */
  | { type: "item"; key: string; item: T };

/** "1–3" or "5"; several as "1–3 and 5" / "1, 3 and 5". */
function spanList(spans: readonly [number, number][]): string {
  const parts = spans.map(([a, b]) => (a === b ? `${a}` : `${a}–${b}`));
  return parts.length <= 1 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/**
 * A run's coverage in the fewest words: "Finished"; "Season 2", "Seasons
 * 1–3", "Seasons 1 and 3"; "5 episodes" (or "1 episode"); or both, "Season 2
 * and 4 episodes".
 */
export function runCoverage<T>(cards: readonly StripCard<T>[]): string {
  if (cards.some((c) => c.type === "show")) return "Finished";
  const spans = cards
    .filter((c): c is Extract<StripCard<T>, { type: "seasons" }> => c.type === "seasons")
    .map((c) => [c.from, c.to] as [number, number])
    .sort((a, b) => a[0] - b[0]);
  const eps = cards.filter((c) => c.type === "episode").length;
  const seasons = spans.length === 0 ? "" : spans.length === 1 && spans[0][0] === spans[0][1] ? `Season ${spans[0][0]}` : `Seasons ${spanList(spans)}`;
  const episodes = eps === 0 ? "" : `${eps} episode${eps === 1 ? "" : "s"}`;
  return [seasons, episodes].filter(Boolean).join(" and ");
}

const newest = (logs: readonly FoldItem[]) => Math.max(...logs.map((l) => l.createdMs ?? 0));

/**
 * One run's strip cards (as sets: the order the logs come in doesn't
 * matter): every aired regular episode of an ended show logged → one
 * "Finished" card; else each span of whole finished seasons (consecutive
 * ones merged, "Seasons 1–3"; a lone season needs two episodes) is one
 * poster card, and every other log (partial seasons, specials) is an
 * episode card. Newest first (a card's time is its newest log's; at the
 * same time, as in a bulk mark, the later season / episode first, a poster
 * counting as its last season).
 */
export function stripCards<T extends FoldItem>(run: readonly T[]): StripCard<T>[] {
  const done = run.find((l) => l.showDone)?.showDone ?? null;
  const whole = wholeSpans(run, done);
  if (whole.finished) return [{ type: "show", logs: [...run] }];
  const spans = seasonSpans(whole.seasons, done);
  const spanOf = (s: number | undefined) => (s === undefined ? -1 : spans.findIndex(([a, b]) => s >= a && s <= b));
  const cards: StripCard<T>[] = spans.map(([from, to], k) => ({ type: "seasons", logs: run.filter((x) => spanOf(x.season) === k), from, to }));
  for (const l of run) if (spanOf(l.season) < 0) cards.push({ type: "episode", log: l });
  const sortKey = (c: StripCard<T>): [number, number, number] =>
    c.type === "episode"
      ? [c.log.createdMs ?? 0, c.log.season ?? -1, c.log.episode ?? -1]
      : [newest(c.logs), c.type === "seasons" ? c.to : Infinity, Infinity];
  return cards.sort((a, b) => {
    const [x, y] = [sortKey(a), sortKey(b)];
    return y[0] - x[0] || y[1] - x[1] || y[2] - x[2] || (a.type === "episode" && b.type === "episode" ? (a.log.key < b.log.key ? -1 : 1) : 0);
  });
}

/**
 * One person's consecutive /activity items (newest first) → the units the
 * page shows. A run is consecutive logs of one show (any other item, or a
 * log of another show, ends it): one unit, its strip cards (stripCards) and
 * coverage (runCoverage). Favorites and Watchlist adds are units of their
 * own. Nothing is ever hidden.
 */
export function activityUnits<T extends FoldItem>(items: readonly T[]): ActivityUnit<T>[] {
  const out: ActivityUnit<T>[] = [];
  let i = 0;
  while (i < items.length) {
    const first = items[i];
    if (first.kind !== "log") {
      out.push({ type: "item", key: first.key, item: first });
      i++;
      continue;
    }
    let j = i + 1;
    while (j < items.length && items[j].kind === "log" && items[j].tmdbId === first.tmdbId) j++;
    const logs = items.slice(i, j);
    i = j;
    const cards = stripCards(logs);
    out.push({ type: "run", key: first.key, logs, cards, coverage: runCoverage(cards) });
  }
  return out;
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
/** The public Watchlist shelf's listType (never custom or friends/private lists). */
export const WATCHLIST_LIST_TYPE = "tv_show_watchlist";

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
