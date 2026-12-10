/**
 * The home's Discover row, composed per viewer (wired in
 * ./discoverServer.ts) from four sources, in priority order:
 *
 *  1. "season": new seasons of shows the viewer watches (newSeasonSignal),
 *     always first: they are time-sensitive.
 *  2. "friends": shows people the viewer follows on tvlog logged or
 *     favorited lately, that the viewer doesn't have (rankFriendShows).
 *  3. "similar": TMDB's recommendations for a few seed shows, merged by how
 *     many seeds recommend each (mergeRecommendations).
 *  4. "trending": TMDB's weekly trending TV (GET /trending/tv/week, one
 *     cached list for everyone; getTrendingTv in ./tmdb.ts), the filler.
 *
 * composeDiscover dedupes, applies the exclusions and dismissals, caps the
 * row and interleaves sources 2-4 with a shuffle that is stable for a viewer
 * within a UTC day (dailySeed). Guests and viewers with no history get
 * pickDiscover (trending minus what they have), as before.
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
 * The reason line under each poster: "A" posters only (as before), "B" one
 * quiet caption line ("New season", "Returns Dec 18", a followed person's
 * name or "2 friends", "Like Severance"; none for trending). The owner
 * picks from screenshots; this is the one switch.
 */
export const DISCOVER_CAPTIONS: "A" | "B" = "B";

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

export type DiscoverSource = "season" | "friends" | "similar" | "trending";

/** One poster in the row and why it is there (reason: null for trending). */
export interface DiscoverItem extends TrendingShow {
  source: DiscoverSource;
  reason: string | null;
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

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The caption for a season signal: "New season", "New episodes", "Returns Dec 18". */
export function seasonReason(s: SeasonSignal): string {
  if (s.kind === "new") return "New season";
  if (s.kind === "episodes") return "New episodes";
  const m = s.date ? /^\d{4}-(\d{2})-(\d{2})$/.exec(s.date) : null;
  return m ? `Returns ${MONTHS[Number(m[1]) - 1]} ${Number(m[2])}` : "Returning soon";
}

/**
 * Source 1's order: what is out now (latest first), then what returns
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

/** One followed account's log or favorite of a show (the network index). */
export interface FriendShowRow {
  tmdbId: number;
  did: string;
  atMs: number;
}

export interface FriendShow {
  tmdbId: number;
  // Distinct accounts, most recent first.
  people: string[];
  lastMs: number;
}

/** Shows by how many followed people had them, then how recently. */
export function rankFriendShows(rows: FriendShowRow[]): FriendShow[] {
  const by = new Map<number, { people: Map<string, number>; lastMs: number }>();
  for (const r of rows) {
    let e = by.get(r.tmdbId);
    if (!e) by.set(r.tmdbId, (e = { people: new Map(), lastMs: 0 }));
    e.people.set(r.did, Math.max(e.people.get(r.did) ?? 0, r.atMs));
    e.lastMs = Math.max(e.lastMs, r.atMs);
  }
  return [...by.entries()]
    .map(([tmdbId, e]) => ({
      tmdbId,
      people: [...e.people.entries()].sort((a, b) => b[1] - a[1]).map(([did]) => did),
      lastMs: e.lastMs,
    }))
    .sort((a, b) => b.people.length - a.people.length || b.lastMs - a.lastMs || a.tmdbId - b.tmdbId);
}

/** "Sam" for one person (their name when known), "2 friends" for more. */
export function friendsReason(people: string[], nameOf: (did: string) => string | null): string {
  if (people.length >= 2) return `${people.length} friends`;
  return (people[0] && nameOf(people[0])) || "1 friend";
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

/** How many of the row each non-trending source may fill before trending does. */
export const SOURCE_CAPS = { friends: 8, similar: 10 } as const;

/** How strongly each source leans to the front of the interleave (per item left). */
export const SOURCE_WEIGHTS = { friends: 4, similar: 1.5, trending: 1 } as const;

export interface ComposeInput {
  // Each in its own rank order.
  season: DiscoverItem[];
  friends: DiscoverItem[];
  similar: DiscoverItem[];
  trending: TrendingShow[];
  // What the viewer already has (logged, watchlist, lists): left out of
  // every source but "season" (by definition shows they watch).
  exclude: Iterable<number>;
  // Dismissed with the card's x: left out of every source.
  dismissed: Iterable<number>;
  seed: number;
  max?: number;
}

/**
 * The row: source-1 items first (in their order), then friends, similar
 * and trending interleaved (a seeded merge that keeps each source's own
 * order, loosened a little by the same seed), deduped by show, at most
 * `max`. Trending only fills what the others leave.
 */
export function composeDiscover(input: ComposeInput): DiscoverItem[] {
  const max = input.max ?? DISCOVER_MAX;
  const rand = seededRandom(input.seed);
  const dismissed = new Set(input.dismissed);
  const exclude = new Set(input.exclude);
  const taken = new Set<number>();
  const ok = (id: number, excluded: boolean) => !taken.has(id) && !dismissed.has(id) && !excluded;

  const head: DiscoverItem[] = [];
  for (const s of input.season) {
    if (head.length >= max) break;
    if (!ok(s.tmdbId, false)) continue;
    taken.add(s.tmdbId);
    head.push(s);
  }
  let room = max - head.length;
  const pick = (xs: DiscoverItem[], cap: number): DiscoverItem[] => {
    const out: DiscoverItem[] = [];
    for (const s of xs) {
      if (out.length >= Math.min(cap, room)) break;
      if (!ok(s.tmdbId, exclude.has(s.tmdbId))) continue;
      taken.add(s.tmdbId);
      out.push(s);
    }
    room -= out.length;
    return out;
  };
  const friends = pick(jitter(input.friends, rand, 3), SOURCE_CAPS.friends);
  const similar = pick(jitter(input.similar, rand, 4), SOURCE_CAPS.similar);
  const trendingItems: DiscoverItem[] = input.trending.map((t) => ({ ...t, source: "trending", reason: null }));
  const trending = pick(jitter(trendingItems, rand, 4), Infinity);
  // Trending ran out: the capped sources may fill the rest.
  const more = [...pick(input.friends, Infinity), ...pick(input.similar, Infinity)];

  // Seeded merge: each next item from a source chosen with probability
  // proportional to what it has left times its weight (SOURCE_WEIGHTS), so
  // every source is spread along the row and the higher-priority ones lean
  // to the front.
  const queues = [
    { q: friends, w: SOURCE_WEIGHTS.friends },
    { q: similar, w: SOURCE_WEIGHTS.similar },
    { q: trending, w: SOURCE_WEIGHTS.trending },
    { q: more, w: SOURCE_WEIGHTS.trending },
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
  return [...head, ...tail];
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
