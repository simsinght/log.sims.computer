/**
 * Offline checks for the profile link-preview card's backdrop posters
 * (src/lib/preview/profilePosters.ts): which posters sit behind a profile's
 * card (their Favorites row's kind and order only; Recently watched only
 * without favorites; else none), where they go (./scatter.ts: each once,
 * spread), that the selection is
 * stable, bounded and deduplicated, that only TMDB URLs survive, that an
 * account the index doesn't hold gets none, that recent watches need the
 * index to serve the diary, that a TMDB cache miss is just a missing
 * poster, the backdrop colours (src/lib/preview/tint.ts), and the profile
 * card's own version in its URL and cache key. No network.
 * Run: node scripts/profile-preview-check.ts
 */
import { backdropColors, backdropTone, tileColor, type Rgb } from "../src/lib/preview/tint.ts";
import { SLOTS, SPOTS_FOR, spreadSlots } from "../src/lib/preview/scatter.ts";
import { BACKDROP_MAX, cardPosterUrl, profilePosters, rowKind, type PosterFavorite, type PosterKind, type ProfilePosterSources } from "../src/lib/preview/profilePosters.ts";
import { CARD_VERSION, PROFILE_CARD_VERSION, imageCacheKey, ogImageUrl } from "../src/lib/preview/targets.ts";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const tmdb = (f: string, size = "w342") => `https://image.tmdb.org/t/p/${size}/${f}.jpg`;
const fav = (tmdbId: number, posterUrl: string | null, season: number | null = null, episode: number | null = null): PosterFavorite => ({
  tmdbId,
  season,
  episode,
  posterUrl,
});

interface World {
  account?: { routing: string; favoritesIndexedAt: number | null } | null;
  favs?: Partial<Record<PosterKind, PosterFavorite[]>>;
  ready?: boolean;
  recent?: { tmdbId: number; season: number }[];
  // TMDB cache: show id → poster path and season posters. Missing: a miss.
  shows?: Record<number, { posterPath: string | null; seasons?: { seasonNumber: number; posterPath?: string | null }[] }>;
}

function sources(w: World, log: string[] = []): ProfilePosterSources {
  return {
    store: {
      getAccount: () => (w.account === undefined ? { routing: "public", favoritesIndexedAt: 1 } : w.account),
      favoriteCounts: () => ({
        show: w.favs?.show?.length ?? 0,
        season: w.favs?.season?.length ?? 0,
        episode: w.favs?.episode?.length ?? 0,
      }),
      favorites: (_did, { kind, limit }) => {
        log.push(`favorites:${kind}:${limit}`);
        return (w.favs?.[kind] ?? []).slice(0, limit);
      },
    },
    diaryReady: () => w.ready ?? true,
    recentSeasons: (_did, limit) => {
      log.push(`recent:${limit}`);
      return (w.recent ?? []).slice(0, limit);
    },
    showDetail: async (id) => {
      log.push(`tmdb:${id}`);
      const s = w.shows?.[id];
      if (!s) throw new Error("cache miss");
      return { posterPath: s.posterPath, seasons: s.seasons ?? [] };
    },
    imageUrl: (p, size) => (p ? `https://image.tmdb.org/t/p/${size}${p}` : null),
  };
}

console.log("poster URLs");
check("a stored TMDB poster is asked for at w342", cardPosterUrl(tmdb("abc", "w500")) === tmdb("abc"));
check("original size too", cardPosterUrl("https://image.tmdb.org/t/p/original/abc.png") === "https://image.tmdb.org/t/p/w342/abc.png");
for (const bad of [
  null,
  "",
  "http://image.tmdb.org/t/p/w342/abc.jpg",
  "https://evil.example/t/p/w342/abc.jpg",
  "https://image.tmdb.org/t/p/w342/abc.jpg?x=1",
  "https://image.tmdb.org/t/p/w342/../abc.jpg",
  "https://cdn.bsky.app/img/avatar/plain/did:plc:x/abc",
]) {
  check(`refused: ${bad}`, cardPosterUrl(bad) === null);
}

console.log("the row's kind (favoriteRowKind)");
check("shows first", rowKind({ show: 1, season: 3, episode: 3 }) === "show");
check("else seasons", rowKind({ show: 0, season: 1, episode: 3 }) === "season");
check("else episodes", rowKind({ show: 0, season: 0, episode: 2 }) === "episode");
check("none", rowKind({ show: 0, season: 0, episode: 0 }) === null);

const small = (f: string) => tmdb(f, "w185");
const NONE = { backdrop: [], favorites: 0, recent: 0 };
const ids = (n: number, from = 1) => Array.from({ length: n }, (_, i) => i + from);

console.log("favorites");
{
  const shows = ids(18).map((i) => fav(i, tmdb(`p${i}`, "w500")));
  const r = await profilePosters(DID, sources({ favs: { show: shows } }));
  check(
    "up to six favorites (one per spot), in the row's order, at the backdrop size",
    same(r, { backdrop: ids(6).map((i) => small(`p${i}`)), favorites: 6, recent: 0 }),
    r,
  );
  const again = await profilePosters(DID, sources({ favs: { show: shows } }));
  check("stable: the same favorites give the same card", same(r, again));
  check("BACKDROP_MAX is the card's spot count (six)", BACKDROP_MAX === SLOTS.length && BACKDROP_MAX === 6);
}
{
  const log: string[] = [];
  const shows = [fav(1, null), fav(2, "https://elsewhere.example/x.jpg"), fav(3, tmdb("p3")), fav(4, null)];
  const r = await profilePosters(
    DID,
    sources({ favs: { show: shows }, shows: { 1: { posterPath: "/c1.jpg" }, 2: { posterPath: "/c2.jpg" } }, ready: false }, log),
  );
  check("no usable stored poster: the TMDB cache's; a cache miss is left out", same(r.backdrop, [small("c1"), small("c2"), small("p3")]), r);
  check("TMDB read only for favorites without a usable poster", same(log.filter((l) => l.startsWith("tmdb")), ["tmdb:1", "tmdb:2", "tmdb:4"]), log);
}
{
  const eps = [fav(9, tmdb("s9"), 1, 1), fav(9, tmdb("s9"), 1, 2), fav(8, tmdb("s8"), 2, 1)];
  const r = await profilePosters(DID, sources({ favs: { episode: eps }, ready: false }));
  check("episodes (no shows or seasons): the episode row, one poster per distinct image", same(r.backdrop, [small("s9"), small("s8")]), r);
}
{
  const r = await profilePosters(
    DID,
    sources({ favs: { season: [fav(5, null, 2)] }, shows: { 5: { posterPath: "/show5.jpg", seasons: [{ seasonNumber: 2, posterPath: "/s5s2.jpg" }] } }, ready: false }),
  );
  check("a season favorite without a stored poster: that season's own poster", same(r.backdrop, [small("s5s2")]), r);
}
{
  const log: string[] = [];
  await profilePosters(DID, sources({ favs: { show: Array.from({ length: 40 }, (_, i) => fav(i + 1, tmdb("same"))) }, ready: false }, log));
  check("bounded: at most eight favorites read", log.includes("favorites:show:8") && !log.some((l) => l.startsWith("tmdb")), log);
}

console.log("recent watches only without favorites");
const RECENT: World = {
  recent: [
    { tmdbId: 101, season: 2 },
    { tmdbId: 102, season: 1 },
    { tmdbId: 101, season: 1 },
    { tmdbId: 103, season: 1 },
  ],
  shows: { 101: { posterPath: "/r1.jpg", seasons: [{ seasonNumber: 2, posterPath: "/r1s2.jpg" }] }, 102: { posterPath: "/r2.jpg" } },
};
{
  const r = await profilePosters(DID, sources({ ...RECENT, favs: {} }));
  check(
    "no favorites: recently watched, one per show (season poster, else show's; a cache miss left out)",
    same(r, { backdrop: [small("r1s2"), small("r2")], favorites: 0, recent: 2 }),
    r,
  );
  const log: string[] = [];
  const few = await profilePosters(DID, sources({ ...RECENT, favs: { show: [fav(9, tmdb("f9")), fav(8, tmdb("f8"))] } }, log));
  check("any favorites: favorites only, never topped up", same(few, { backdrop: [small("f9"), small("f8")], favorites: 2, recent: 0 }), few);
  check("... and recent watches aren't even read", !log.some((l) => l.startsWith("recent")), log);
  const noPoster = await profilePosters(DID, sources({ ...RECENT, favs: { show: [fav(77, null)] } }));
  check("favorites without any poster count as none: recently watched", noPoster.recent === 2 && noPoster.favorites === 0, noPoster);
  const many = await profilePosters(
    DID,
    sources({ favs: {}, recent: ids(20).map((i) => ({ tmdbId: i, season: 1 })), shows: Object.fromEntries(ids(20).map((i) => [i, { posterPath: `/x${i}.jpg` }])) }),
  );
  check("at most six", many.backdrop.length === 6, many);
}
{
  const notReady = await profilePosters(DID, sources({ ...RECENT, favs: {}, ready: false }));
  check("recent only when the index serves their diary", same(notReady, NONE), notReady);
  const space = await profilePosters(DID, sources({ ...RECENT, favs: {}, account: { routing: "space", favoritesIndexedAt: 1 } }));
  check("a diary in a space: no recent", same(space, NONE), space);
  const spaceFavs = await profilePosters(DID, sources({ ...RECENT, favs: { show: [fav(9, tmdb("f9"))] }, account: { routing: "space", favoritesIndexedAt: 1 } }));
  check("a diary in a space with favorites: the favorites", same(spaceFavs, { backdrop: [small("f9")], favorites: 1, recent: 0 }), spaceFavs);
}
{
  const log: string[] = [];
  const r = await profilePosters(DID, sources({ ...RECENT, account: null, favs: { show: [fav(1, tmdb("p1"))] } }, log));
  check("an account the index doesn't hold: none, and nothing read", same(r, NONE) && log.length === 0, { r, log });
}
{
  const r = await profilePosters(DID, sources({ account: { routing: "public", favoritesIndexedAt: null }, favs: { show: [fav(1, tmdb("p1"))] }, recent: [] }));
  check("favorites not yet indexed: not used", same(r, NONE), r);
}
{
  const r = await profilePosters(DID, sources({ favs: {}, recent: [] }));
  check("nothing at all: no backdrop (the dark card)", same(r, NONE), r);
}

console.log("backdrop colours");
{
  const grey: Rgb = [43, 43, 44];
  const red: Rgb = [137, 45, 31];
  const teal: Rgb = [44, 120, 130];
  check("greys dropped when anything has colour, order kept", same(backdropColors([grey, red, grey, teal]), [red, teal]));
  check("all grey: kept (a quiet grey gradient)", same(backdropColors([grey, grey]), [grey, grey]));
  const tone = (s: string) => s.match(/\d+/g)!.map(Number);
  const [r, g, b] = tone(backdropTone(red));
  check("a tone keeps the hue (red stays red)", r > g && r > b, [r, g, b]);
  check("a tone is quiet: brightest channel at half", Math.max(r, g, b) <= 128, [r, g, b]);
  check("a tone is never garish: saturation capped", (Math.max(r, g, b) - Math.min(r, g, b)) / Math.max(r, g, b) <= 0.72, [r, g, b]); // 0.7, plus rounding
  check("deterministic", backdropTone(teal) === backdropTone(teal));
  // A 2x1 tile: one saturated red pixel, one black: the red wins.
  const px = new Uint8Array([200, 20, 20, 255, 0, 0, 0, 255]);
  const c = tileColor(px, 2, 0, 2, 1);
  check("a tile's colour leans to its saturated pixels over black", c[0] > 150 && c[1] < 30, c);
  check("an empty tile is black, not NaN", same(tileColor(new Uint8Array(0), 0, 0, 0, 0), [0, 0, 0]));
}

console.log("spots");
{
  check("six spots", SLOTS.length === 6 && BACKDROP_MAX === SLOTS.length);
  check("a spot list for every count 0..6", SPOTS_FOR.length === 7 && SPOTS_FOR.every((xs, n) => xs.length === n && new Set(xs).size === n));
  check("six posters take the spots in order (the approved card)", same(SPOTS_FOR[6], ids(6, 0)));
  check("the first poster is always behind the name", SPOTS_FOR.slice(1).every((xs) => xs[0] === 0));
  for (const n of [0, 1, 2, 3, 4, 5, 6]) {
    const got = spreadSlots(n);
    check(`${n} posters: ${n} distinct spots (each poster once)`, got.length === n && new Set(got).size === n);
  }
  check("more posters than spots: every spot once", spreadSlots(20).length === 6);
  check("deterministic", same(spreadSlots(6), spreadSlots(6)));
  const box = (s: { x: number; y: number; w: number }) => ({ l: s.x, t: s.y, r: s.x + s.w, b: s.y + s.w * 1.5 });
  // Fully on the card (a few px of tilt aside).
  check("every spot on the card", SLOTS.every((s) => { const b = box(s); return b.l >= 0 && b.t >= 0 && b.r <= 1200 && b.b <= 630; }), SLOTS);
  // Six: spread round the name, not clustered on one side: some left and
  // some right of the name's middle, some above and some below the handle.
  const six = spreadSlots(6).map(box);
  const cx = (b: { l: number; r: number }) => (b.l + b.r) / 2;
  const cy = (b: { t: number; b: number }) => (b.t + b.b) / 2;
  check("six posters spread left and right", six.some((b) => cx(b) < 600) && six.some((b) => cx(b) > 800), six);
  check("... and up and down", six.some((b) => cy(b) < 250) && six.some((b) => cy(b) > 420), six);
  // Two: one each side of the name's middle, not both left.
  const two = spreadSlots(2).map(box);
  check("two posters: one left, one right", cx(two[0]) < 700 && cx(two[1]) > 900, two);
  check("the first poster sits behind the name", six[0].l < 600 && six[0].r > 600 && six[0].t < 290 && six[0].b > 330, six[0]);
  check("no spot reaches the mark", SLOTS.every((s) => { const b = box(s); return !(b.l < 200 && b.t < 100); }));
}

console.log("card URL and cache key");
check("profile cards carry their own version", ogImageUrl({ kind: "profile", did: DID }) === `/og/profile/${DID}.jpg?v=${PROFILE_CARD_VERSION}`);
check("profile cache key is versioned", imageCacheKey({ kind: "profile", did: DID }) === `v${PROFILE_CARD_VERSION}:/og/profile/${DID}.jpg`);
check("the poster-backdrop card is a new version (old cached cards not served)", PROFILE_CARD_VERSION >= 3);
check("other cards unchanged", ogImageUrl({ kind: "show", showId: 1 }) === `/og/show/1.jpg?v=${CARD_VERSION}`);

if (failures) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall profile preview checks passed");
