/**
 * The home's Discover row, composed per viewer (wired in
 * ./discoverServer.ts). Posters only, no captions; each poster carries the
 * small avatars of the people the viewer follows on tvlog who watched it.
 * Sources, in row order:
 *
 *  1. "friends": shows people the viewer follows on tvlog logged in the
 *     last 30 days, by scoreFriendShows (how many of them, whether it is
 *     one of their favorites; not how recently). First, at most
 *     SOCIAL_MAX. Shows on the home's Activity row are left out of the
 *     whole row (the caller's exclusions).
 *  2. "favorite": one or two shows from those people's favorites, rotating
 *     day by day so a given favorite is not back for a while
 *     (pickSprinkle; deterministic from the date, no storage), set into
 *     the row at SPRINKLE_AT.
 *  3. Fill, after the social picks: "season" (new seasons of shows the
 *     viewer watches, newSeasonSignal), then "similar" (TMDB's
 *     recommendations for a few seed shows, mergeRecommendations) and
 *     "trending" (TMDB's weekly trending TV) interleaved by a shuffle that
 *     is stable for a viewer within a UTC day (dailySeed). So someone who
 *     follows nobody still gets a full row.
 *
 * composeDiscover dedupes, applies the exclusions (logged, watchlist,
 * other lists) and dismissals, and caps the row. Guests and viewers with
 * no history get pickDiscover (trending minus what they have).
 *
 * Pure, erasable TS with no imports, so scripts/discover-check.ts loads it
 * under Node's strip-types.
 */

export interface TrendingShow {
  tmdbId: number;
  title: string;
  year: string | null;
  posterUrl: string;
}

// Discover posters are 82 CSS px wide (246 device px on a 3x phone): w342.
const POSTER_BASE = "https://image.tmdb.org/t/p/w342";

/** A TMDB poster path at the row's size. */
export function posterUrlFor(path: string): string {
  return `${POSTER_BASE}${path}`;
}

/** At most this many posters in the row, after filtering. */
export const DISCOVER_MAX = 20;

/** The trending-only row (guests, no history): as long as it always was. */
export const TRENDING_ONLY_MAX = 12;

/**
 * Leave out shows on any of the viewer's lists (shelves and custom lists),
 * not only the watchlist. Logged shows and the watchlist are always left out.
 */
export const DISCOVER_EXCLUDE_LISTS = true;

/**
 * How long the home waits for the trending list (from the start of the
 * request, alongside its other reads) before rendering without the row. A
 * cached list answers at once; a cold fetch that misses this keeps going in
 * the background and fills the cache for the next visit.
 */
export const DISCOVER_WAIT_MS = 1500;

interface TrendingRaw {
  id?: unknown;
  media_type?: unknown;
  name?: unknown;
  first_air_date?: unknown;
  poster_path?: unknown;
  adult?: unknown;
}

/**
 * TMDB's trending response → shows. TV only (tvlog never surfaces movies; the
 * tv endpoint should return nothing else, but a media_type other than "tv"
 * is dropped), and only entries with a poster and a name.
 */
export function deriveTrendingTv(raw: unknown): TrendingShow[] {
  const results = (raw as { results?: unknown })?.results;
  if (!Array.isArray(results)) return [];
  const out: TrendingShow[] = [];
  const seen = new Set<number>();
  for (const r of results as TrendingRaw[]) {
    if (!r || typeof r !== "object") continue;
    if (r.media_type !== undefined && r.media_type !== "tv") continue;
    if (r.adult === true) continue;
    const id = r.id;
    if (typeof id !== "number" || !Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
    const title = typeof r.name === "string" ? r.name.trim() : "";
    const poster = typeof r.poster_path === "string" && r.poster_path.startsWith("/") ? r.poster_path : null;
    if (!title || !poster) continue;
    const date = typeof r.first_air_date === "string" ? r.first_air_date.slice(0, 4) : "";
    seen.add(id);
    out.push({
      tmdbId: id,
      title,
      year: /^\d{4}$/.test(date) ? date : null,
      posterUrl: `${POSTER_BASE}${poster}`,
    });
  }
  return out;
}

/**
 * This viewer's row: trending shows not on any of their shelves and never
 * logged (`known`), in trending order, at most `max`. However few remain,
 * they are shown; none means no row.
 */
export function pickDiscover(
  trending: TrendingShow[],
  known: Iterable<number>,
  max: number = TRENDING_ONLY_MAX,
): TrendingShow[] {
  const skip = new Set(known);
  const out: TrendingShow[] = [];
  for (const s of trending) {
    if (out.length >= max) break;
    if (!skip.has(s.tmdbId)) out.push(s);
  }
  return out;
}

/**
 * The trending list, or [] if it fails or isn't there within `ms`. Never
 * rejects: the row is optional and must not break or hold up the page. The
 * underlying fetch is left running (its result lands in the cache).
 */
export function trendingWithin(
  list: Promise<TrendingShow[]>,
  ms: number = DISCOVER_WAIT_MS,
  onError?: (err: unknown) => void,
): Promise<TrendingShow[]> {
  const settled = list.catch((err: unknown) => {
    onError?.(err);
    return [] as TrendingShow[];
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<TrendingShow[]>((resolve) => {
    timer = setTimeout(() => resolve([]), ms);
  });
  return Promise.race([settled, timeout]).finally(() => clearTimeout(timer));
}

// ---------------------------------------------------------------------------
// The personal row

export type DiscoverSource = "friends" | "favorite" | "season" | "similar" | "trending";

/** A followed person on a poster: their avatar only (a plain circle when they have none). */
export interface DiscoverPerson {
  avatar: string | null;
  // The accessible name only ("watched by …"); never drawn.
  name: string | null;
}

/** At most this many avatars on a poster (no "+N"). */
export const MAX_AVATARS = 3;

/** One poster in the row, where it came from, and who of the people followed watched it. */
export interface DiscoverItem extends TrendingShow {
  source: DiscoverSource;
  people: DiscoverPerson[];
  // A "season" item: the season newSeasonSignal found, its premiere, and
  // whether it gets the wide card (wideSeasonCard).
  season?: DiscoverSeason;
  // Set when the row is served (discoverServer), for the wide card's
  // button: the show is on the watchlist (then the button is "Bump next").
  onWatchlist?: boolean;
}

/** What a "season" item carries to the client. */
export interface DiscoverSeason {
  number: number;
  kind: SeasonSignal["kind"];
  // Its episode 1's air date ("YYYY-MM-DD"), when TMDB has it, and that
  // date as the wide card says it on the row's day (premiereLabel).
  premiere: string | null;
  dateLabel: string;
  // The wide "your show is back" card, first in the row (wideSeasonCard).
  wide: boolean;
}

/** A TMDB recommendation (GET /tv/{id}/recommendations). */
export interface RecommendedShow extends TrendingShow {
  popularity: number;
  vote: number;
  votes: number;
}

/**
 * A recommendation with fewer TMDB votes than this is left out: the lists
 * carry obscure titles nobody has rated, which read as noise in a row of
 * eight-ish suggestions.
 */
export const MIN_RECOMMENDATION_VOTES = 20;

/** TMDB's recommendations response → shows (TV, poster, not adult, rated enough). */
export function deriveRecommendations(raw: unknown): RecommendedShow[] {
  const results = (raw as { results?: unknown })?.results;
  if (!Array.isArray(results)) return [];
  const base = deriveTrendingTv(raw);
  const byId = new Map<number, Record<string, unknown>>();
  for (const r of results as Record<string, unknown>[]) {
    if (r && typeof r === "object" && typeof r.id === "number") byId.set(r.id, r);
  }
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  return base
    .map((s) => {
      const r = byId.get(s.tmdbId) ?? {};
      return { ...s, popularity: num(r.popularity), vote: num(r.vote_average), votes: num(r.vote_count) };
    })
    .filter((s) => s.votes >= MIN_RECOMMENDATION_VOTES);
}

const DAY_MS = 86_400_000;

/** How far around today a season counts as new or about to return. */
export const NEW_SEASON_WINDOW_DAYS = 30;
/**
 * A season the viewer hasn't started counts as "New season" only if it
 * premiered within this many days (a talk show's year-long season airing
 * tonight is not news).
 */
export const NEW_SEASON_PREMIERE_DAYS = 60;

/** What newSeasonSignal reads off a show's (cached) TMDB detail. */
export interface AiringFacts {
  seasons: { seasonNumber: number; episodeCount: number; airDate?: string | null }[];
  lastAired: { season: number; episode: number } | null;
  lastAiredDate: string | null;
  nextToAir: { season: number; episode: number; airDate: string | null } | null;
}

export interface SeasonSignal {
  // new: a season the viewer hasn't started, airing or just premiered;
  // returns: one premiering within the window; episodes: the season airing
  // now, which the viewer started but isn't caught up on.
  kind: "new" | "returns" | "episodes";
  season: number;
  // The premiere ("returns") or the latest air date.
  date: string | null;
}

function daysFrom(today: string, date: string): number {
  return Math.round((Date.parse(date) - Date.parse(today)) / DAY_MS);
}

/**
 * Is there a season of this show the viewer should hear about? `watched`:
 * distinct episodes the viewer has logged per season. `today`: "YYYY-MM-DD".
 * The season in question is the one with an episode airing within the
 * window ahead, else the one whose latest episode aired within the window
 * behind; nothing when neither (ended, on a break, or only announced with
 * no date). Then: not started → "new" (or "returns" before its premiere);
 * started but behind the aired episodes → "episodes"; caught up → nothing.
 */
export function newSeasonSignal(
  f: AiringFacts,
  watched: ReadonlyMap<number, number>,
  today: string,
  windowDays: number = NEW_SEASON_WINDOW_DAYS,
): SeasonSignal | null {
  let season = 0;
  let upcoming = false;
  let date: string | null = null;
  const next = f.nextToAir;
  if (next && next.airDate && next.season > 0 && daysFrom(today, next.airDate) <= windowDays) {
    season = next.season;
    upcoming = next.episode === 1 && daysFrom(today, next.airDate) > 0;
    date = upcoming ? next.airDate : f.lastAired?.season === season ? f.lastAiredDate : next.airDate;
  } else if (
    f.lastAired &&
    f.lastAired.season > 0 &&
    f.lastAiredDate &&
    daysFrom(today, f.lastAiredDate) >= -windowDays &&
    daysFrom(today, f.lastAiredDate) <= 0
  ) {
    season = f.lastAired.season;
    date = f.lastAiredDate;
  } else {
    return null;
  }
  // Episodes of that season out so far.
  let aired = 0;
  if (!upcoming && f.lastAired) {
    if (f.lastAired.season === season) aired = f.lastAired.episode;
    else if (f.lastAired.season > season) aired = f.seasons.find((s) => s.seasonNumber === season)?.episodeCount ?? 0;
  }
  const seen = watched.get(season) ?? 0;
  if (seen === 0) {
    if (upcoming) return { kind: "returns", season, date };
    if (aired === 0) return null;
    const premiere = f.seasons.find((s) => s.seasonNumber === season)?.airDate ?? null;
    if (premiere && daysFrom(today, premiere) < -NEW_SEASON_PREMIERE_DAYS) return null;
    return { kind: "new", season, date };
  }
  if (aired > 0 && seen < aired) return { kind: "episodes", season, date };
  return null;
}

/**
 * After its premiere, a new season keeps the wide card this many days (the
 * card would otherwise turn back into a plain poster on the very day it
 * airs, when "Bump next" is most use).
 */
export const WIDE_AFTER_PREMIERE_DAYS = 7;

/**
 * Has the viewer watched every aired regular episode of the seasons before
 * `season`? `aired`: aired episodes per season from the show detail alone
 * (src/lib/showLog.ts airedEpisodeCounts, the show page's "N of M" rule;
 * no season read); `watched`: distinct episodes logged per season. Seasons
 * with nothing aired don't count; at least one earlier season must have.
 */
export function previousSeasonsWatched(
  season: number,
  aired: Readonly<Record<number, number>>,
  watched: ReadonlyMap<number, number>,
): boolean {
  let any = false;
  for (const [k, n] of Object.entries(aired)) {
    const s = Number(k);
    if (!Number.isInteger(s) || s < 1 || s >= season || !(n > 0)) continue;
    any = true;
    if ((watched.get(s) ?? 0) < n) return false;
  }
  return any;
}

/**
 * The wide card: the next season of a show the viewer finished so far
 * (previousSeasonsWatched), premiering within the window ahead
 * ("returns"), or premiered at most WIDE_AFTER_PREMIERE_DAYS ago and not
 * started ("new"). A season they are partway through ("episodes") stays a
 * poster, as does any season of a show they haven't caught up on.
 */
export function wideSeasonCard(
  signal: SeasonSignal,
  premiere: string | null,
  aired: Readonly<Record<number, number>>,
  watched: ReadonlyMap<number, number>,
  today: string,
): boolean {
  if (signal.kind === "episodes") return false;
  if (!previousSeasonsWatched(signal.season, aired, watched)) return false;
  if (signal.kind === "returns") return true;
  if (!premiere) return false;
  const d = daysFrom(today, premiere);
  return d <= 0 && d >= -WIDE_AFTER_PREMIERE_DAYS;
}

/**
 * The wide card's date, after "Season N · ": "Jan 12" ahead (the app's
 * short date, UTC like the episode rows), "Out today" on the day, "Out
 * now" in the days after. "" when unknown.
 */
export function premiereLabel(premiere: string | null, today: string): string {
  if (!premiere || !/^\d{4}-\d{2}-\d{2}$/.test(premiere)) return "";
  if (premiere === today) return "Out today";
  if (premiere < today) return "Out now";
  const d = new Date(`${premiere}T00:00:00Z`);
  const sameYear = premiere.slice(0, 4) === today.slice(0, 4) || daysFrom(today, premiere) <= 60;
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }), timeZone: "UTC" });
}

/**
 * A show already on the watchlist gets the season card only this close to
 * its premiere, either way (and only when it has no Next up card: a recent
 * add has one, upcoming or not).
 */
export const WATCHLIST_CARD_DAYS = 7;

/** Is `premiere` within WATCHLIST_CARD_DAYS of `today`, before or after? */
export function watchlistCardDue(premiere: string | null, today: string): boolean {
  if (!premiere) return false;
  return Math.abs(daysFrom(today, premiere)) <= WATCHLIST_CARD_DAYS;
}

/** The key of a season-scoped dismissal ("<tmdbId>:<season>"). */
export function seasonKey(tmdbId: number, season: number): string {
  return `${tmdbId}:${season}`;
}

/**
 * The season source's order: what is out now (latest first), then what returns
 * soon (soonest first).
 */
export function bySeasonUrgency<T extends { signal: SeasonSignal }>(a: T, b: T): number {
  const ra = a.signal.kind === "returns" ? 1 : 0;
  const rb = b.signal.kind === "returns" ? 1 : 0;
  if (ra !== rb) return ra - rb;
  const da = a.signal.date ?? "";
  const db = b.signal.date ?? "";
  if (da === db) return 0;
  return ra ? (da < db ? -1 : 1) : da < db ? 1 : -1;
}

/** A followed person's latest public log of a show (network_logs). */
export interface FriendLogRow {
  tmdbId: number;
  did: string;
  atMs: number;
}

/** A followed person's public favorite of a show (`show`) or of one of its seasons or episodes. */
export interface FriendFavoriteRow {
  tmdbId: number;
  did: string;
  show: boolean;
}

export interface FriendShow {
  tmdbId: number;
  // Distinct people who logged it, most recent first.
  people: string[];
  // How many of them have it among their favorites.
  favorited: number;
  score: number;
}

/** Each person who logged the show within the window counts this much, however recently. */
export const PERSON_WEIGHT = 1;
/** Added for each of those people who has the show (or a season or episode of it) in their favorites. */
export const FAVORITE_BONUS = 0.5;
/** At most this many social picks ("friends") in the row; the rest is fill. */
export const SOCIAL_MAX = 12;

/**
 * Shows people the viewer follows logged within the window (the caller's
 * query bounds it: 30 days), best first. Not by freshness: the newest logs
 * are the home's Activity row's, just below, and what is on it is left out
 * of Discover anyway. Each person who logged the show adds PERSON_WEIGHT
 * (1), plus FAVORITE_BONUS (0.5) when it is one of their favorites; a
 * show's score is the sum over those people. Ties: more people, then more
 * of them favoriting it, then an order shuffled by `seed` (dailySeed: the
 * viewer and the day), so equal shows trade places day to day. A favorite
 * alone (no log in the window) is not a pick here: it is the sprinkle's
 * pool (pickSprinkle).
 */
export function scoreFriendShows(logs: FriendLogRow[], favorites: FriendFavoriteRow[], seed: number): FriendShow[] {
  const faved = new Set(favorites.map((f) => `${f.tmdbId}|${f.did}`));
  const by = new Map<number, Map<string, number>>();
  for (const r of logs) {
    let m = by.get(r.tmdbId);
    if (!m) by.set(r.tmdbId, (m = new Map()));
    m.set(r.did, Math.max(m.get(r.did) ?? 0, r.atMs));
  }
  const shuffle = (id: number) => dailySeed(String(seed), String(id));
  return [...by.entries()]
    .map(([tmdbId, m]) => {
      const people = [...m.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([did]) => did);
      const favorited = people.filter((did) => faved.has(`${tmdbId}|${did}`)).length;
      return { tmdbId, people, favorited, score: people.length * PERSON_WEIGHT + favorited * FAVORITE_BONUS };
    })
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.people.length - a.people.length ||
        b.favorited - a.favorited ||
        shuffle(a.tmdbId) - shuffle(b.tmdbId) ||
        a.tmdbId - b.tmdbId,
    );
}

/** What activityRowShows reads off a home Activity card (src/lib/friends/server.ts HomeRowItem). */
export type ActivityCard = { kind: "log"; tmdbId: number } | { kind: "favorite" | "watchlist"; subject: { tmdbId: number } };

/**
 * The shows on the home Activity row's cards (friendsRowFor's result, the
 * very cards the page renders): a log card's show, a favorite / Watchlist
 * card's shown subject. Discover leaves them all out: the row is right below it.
 */
export function activityRowShows(cards: ActivityCard[]): number[] {
  return [...new Set(cards.map((c) => (c.kind === "log" ? c.tmdbId : c.subject.tmdbId)))];
}

/**
 * Who of the people followed watched each show, for the avatars: those who
 * logged it (most recent first), then those who have it in their
 * favorites (a favorite is a show they watched).
 */
export function watchersByShow(logs: FriendLogRow[], favorites: FriendFavoriteRow[]): Map<number, string[]> {
  const out = new Map<number, string[]>();
  const add = (id: number, did: string) => {
    const xs = out.get(id);
    if (!xs) out.set(id, [did]);
    else if (!xs.includes(did)) xs.push(did);
  };
  for (const r of [...logs].sort((a, b) => b.atMs - a.atMs || (a.did < b.did ? -1 : 1))) add(r.tmdbId, r.did);
  for (const f of favorites) add(f.tmdbId, f.did);
  return out;
}

/** Favorites sprinkled into the row each day (at most). */
export const SPRINKLE_SLOTS = 2;
/** Where they go in the row (0-based), or straight after the social picks when there are fewer. */
export const SPRINKLE_AT = [3, 8] as const;
/** A favorite comes back no sooner than this many days after it was shown. */
export const SPRINKLE_MIN_CYCLE_DAYS = 5;

/** The day number of a UTC day ("YYYY-MM-DD"): days since 1970-01-01. */
export function dayNumber(day: string): number {
  return Math.floor(Date.parse(`${day}T00:00:00Z`) / DAY_MS);
}

/**
 * Today's favorites for the sprinkle, from `pool` (shows in followed
 * people's favorites the viewer doesn't have, any order). Deterministic,
 * no storage: the pool is put in a fixed per-viewer order (a hash of the
 * viewer and the show, so it doesn't depend on how the pool was read),
 * then walked SPRINKLE_SLOTS a day. The walk takes
 * max(ceil(n / SPRINKLE_SLOTS), SPRINKLE_MIN_CYCLE_DAYS) days, so every
 * favorite gets its turn and none is back sooner than that; with a small
 * pool, some days have none.
 */
export function pickSprinkle(pool: number[], viewer: string, day: string, slots: number = SPRINKLE_SLOTS): number[] {
  const ids = [...new Set(pool)].sort((a, b) => dailySeed(viewer, String(a)) - dailySeed(viewer, String(b)) || a - b);
  if (ids.length === 0 || slots <= 0) return [];
  const cycle = Math.max(Math.ceil(ids.length / slots), SPRINKLE_MIN_CYCLE_DAYS);
  const turn = ((dayNumber(day) % cycle) + cycle) % cycle;
  return ids.slice(turn * slots, turn * slots + slots);
}

export interface MergedRecommendation extends RecommendedShow {
  // Seed titles recommending it, in seed priority order.
  because: string[];
}

/**
 * Seeds' recommendation lists (in seed priority order) → one list, by how
 * many seeds recommend each title, then TMDB popularity, then rating.
 */
export function mergeRecommendations(
  lists: { seedTitle: string; seedId: number; shows: RecommendedShow[] }[],
): MergedRecommendation[] {
  const by = new Map<number, MergedRecommendation>();
  const seeds = new Set(lists.map((l) => l.seedId));
  for (const l of lists) {
    for (const s of l.shows) {
      if (seeds.has(s.tmdbId)) continue;
      const e = by.get(s.tmdbId);
      if (e) {
        if (!e.because.includes(l.seedTitle)) e.because.push(l.seedTitle);
      } else by.set(s.tmdbId, { ...s, because: [l.seedTitle] });
    }
  }
  return [...by.values()].sort(
    (a, b) => b.because.length - a.because.length || b.popularity - a.popularity || b.vote - a.vote || a.tmdbId - b.tmdbId,
  );
}

/** The day a row is stable for: the UTC date, "YYYY-MM-DD". */
export function dayKey(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

/** A 32-bit seed from the day and the viewer (FNV-1a). */
export function dailySeed(did: string, day: string): number {
  let h = 0x811c9dc5;
  const s = `${day}|${did}`;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** mulberry32: a small seeded PRNG in [0, 1). */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Within a source, rank order loosened by up to `spread` places (seeded). */
function jitter<T>(xs: T[], rand: () => number, spread: number): T[] {
  return xs
    .map((x, i) => ({ x, k: i + rand() * spread }))
    .sort((a, b) => a.k - b.k)
    .map((e) => e.x);
}

/** How many of the row "similar" may fill before trending does. */
export const SIMILAR_CAP = 10;

/** How strongly each fill source leans to the front of the interleave (per item left). */
export const FILL_WEIGHTS = { similar: 1.5, trending: 1 } as const;

export interface ComposeInput {
  // Each in its own rank order.
  friends: DiscoverItem[];
  // Today's favorites (pickSprinkle), in order.
  sprinkle: DiscoverItem[];
  season: DiscoverItem[];
  similar: DiscoverItem[];
  trending: (TrendingShow & { people?: DiscoverPerson[] })[];
  // What the viewer already has (logged, watchlist, lists): left out of
  // every source but "season" (by definition shows they watch).
  exclude: Iterable<number>;
  // Dismissed ("Not interested"): left out of every source.
  dismissed: Iterable<number>;
  // The wide card's Dismiss: that season only ("<tmdbId>:<season>", seasonKey);
  // the show's later seasons, and its other sources, still come.
  dismissedSeasons?: Iterable<string>;
  seed: number;
  max?: number;
}

/**
 * The row: the wide season cards first (soonest premiere first:
 * wideSeasonCard), then the social picks (their order, at most
 * SOCIAL_MAX), the sprinkled favorites set in at SPRINKLE_AT (or right
 * after the picks when there are fewer), then the fill: the other new
 * seasons, then similar and trending interleaved by a seeded merge that
 * keeps each one's own order, loosened a little by the same seed. Deduped
 * by show, at most `max`. A season dismissed with the wide card's Dismiss is
 * left out (that season only).
 */
export function composeDiscover(input: ComposeInput): DiscoverItem[] {
  const max = input.max ?? DISCOVER_MAX;
  const rand = seededRandom(input.seed);
  const dismissed = new Set(input.dismissed);
  const exclude = new Set(input.exclude);
  const taken = new Set<number>();
  const ok = (s: DiscoverItem, own = false) =>
    !taken.has(s.tmdbId) && !dismissed.has(s.tmdbId) && (own || !exclude.has(s.tmdbId));
  let room = max;
  const pick = (xs: DiscoverItem[], cap: number, own = false): DiscoverItem[] => {
    const out: DiscoverItem[] = [];
    for (const s of xs) {
      if (out.length >= Math.min(cap, room)) break;
      if (!ok(s, own)) continue;
      taken.add(s.tmdbId);
      out.push(s);
    }
    room -= out.length;
    return out;
  };

  const goneSeasons = new Set(input.dismissedSeasons ?? []);
  const seasons = input.season.filter((s) => !s.season || !goneSeasons.has(seasonKey(s.tmdbId, s.season.number)));
  const wide = pick(
    seasons
      .filter((s) => s.season?.wide)
      .sort((a, b) => (a.season?.premiere ?? "9999").localeCompare(b.season?.premiere ?? "9999") || a.tmdbId - b.tmdbId),
    Infinity,
    true,
  );
  const head = pick(input.friends, SOCIAL_MAX);
  const sprinkle = pick(input.sprinkle, SPRINKLE_SLOTS);
  sprinkle.forEach((s, i) => {
    head.splice(Math.min(SPRINKLE_AT[i] ?? head.length, head.length), 0, s);
  });
  const season = pick(seasons, Infinity, true);
  const similar = pick(jitter(input.similar, rand, 4), SIMILAR_CAP);
  const trendingItems: DiscoverItem[] = input.trending.map((t) => ({ ...t, source: "trending", people: t.people ?? [] }));
  const trending = pick(jitter(trendingItems, rand, 4), Infinity);
  // Trending ran out: the capped sources may fill the rest.
  const more = [...pick(input.friends, Infinity), ...pick(input.similar, Infinity)];

  // Seeded merge: each next item from a source chosen with probability
  // proportional to what it has left times its weight (FILL_WEIGHTS), so
  // both are spread along the rest of the row, similar leaning forward.
  const queues = [
    { q: similar, w: FILL_WEIGHTS.similar },
    { q: trending, w: FILL_WEIGHTS.trending },
    { q: more, w: FILL_WEIGHTS.trending },
  ].filter((e) => e.q.length > 0);
  const tail: DiscoverItem[] = [];
  while (queues.length > 0) {
    const total = queues.reduce((n, e) => n + e.q.length * e.w, 0);
    let r = rand() * total;
    let i = 0;
    while (i < queues.length - 1 && r >= queues[i].q.length * queues[i].w) {
      r -= queues[i].q.length * queues[i].w;
      i++;
    }
    tail.push(queues[i].q.shift() as DiscoverItem);
    if (queues[i].q.length === 0) queues.splice(i, 1);
  }
  return [...wide, ...head, ...season, ...tail];
}

/**
 * `p`'s value if it settles by `deadline` (a Date.now() time), else
 * `fallback`; never rejects (a failure is the fallback too). The work
 * behind `p` keeps running (a TMDB fetch lands in the cache for next time).
 */
export function by<T>(p: Promise<T>, deadline: number, fallback: T): Promise<T> {
  const ms = Math.max(0, deadline - Date.now());
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  return Promise.race([p.catch(() => fallback), timeout]).finally(() => clearTimeout(timer));
}
