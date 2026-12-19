/**
 * Offline checks for the profile link-preview card's posters
 * (src/lib/preview/profilePosters.ts): which posters a profile's card draws
 * (their Favorites row's kind and order, else Recently watched, else none),
 * that the selection is stable, bounded and deduplicated, that only
 * TMDB URLs survive (at the card's size), that an account the index doesn't
 * hold gets none, that recent watches need the index to serve the diary,
 * that a TMDB cache miss is just a missing poster, and the profile card's
 * own version in its URL and cache key. No network.
 * Run: node scripts/profile-preview-check.ts
 */
import { POSTER_MAX, cardPosterUrl, profilePosters, rowKind, type PosterFavorite, type PosterKind, type ProfilePosterSources } from "../src/lib/preview/profilePosters.ts";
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

console.log("favorites");
{
  const shows = [1, 2, 3, 4, 5, 6, 7].map((i) => fav(i, tmdb(`p${i}`, "w500")));
  const r = await profilePosters(DID, sources({ favs: { show: shows } }));
  check("the first five favorite shows, in the row's order", same(r, { posters: [1, 2, 3, 4, 5].map((i) => tmdb(`p${i}`)), source: "favorites" }), r);
  const again = await profilePosters(DID, sources({ favs: { show: shows } }));
  check("stable: the same favorites give the same card", same(r, again));
  check("POSTER_MAX is five", POSTER_MAX === 5);
}
{
  const log: string[] = [];
  const shows = [fav(1, null), fav(2, "https://elsewhere.example/x.jpg"), fav(3, tmdb("p3")), fav(4, null)];
  const r = await profilePosters(
    DID,
    sources({ favs: { show: shows }, shows: { 1: { posterPath: "/c1.jpg" }, 2: { posterPath: "/c2.jpg" } } }, log),
  );
  check(
    "no usable stored poster: the TMDB cache's; a cache miss is left out",
    same(r.posters, [tmdb("c1"), tmdb("c2"), tmdb("p3")]),
    r,
  );
  check("TMDB read only for favorites without a usable poster", same(log.filter((l) => l.startsWith("tmdb")), ["tmdb:1", "tmdb:2", "tmdb:4"]), log);
}
{
  const eps = [fav(9, tmdb("s9"), 1, 1), fav(9, tmdb("s9"), 1, 2), fav(8, tmdb("s8"), 2, 1)];
  const r = await profilePosters(DID, sources({ favs: { episode: eps } }));
  check("episodes (no shows or seasons): the episode row, one poster per distinct image", same(r, { posters: [tmdb("s9"), tmdb("s8")], source: "favorites" }), r);
}
{
  const seasons = [fav(5, null, 2)];
  const r = await profilePosters(
    DID,
    sources({ favs: { season: seasons }, shows: { 5: { posterPath: "/show5.jpg", seasons: [{ seasonNumber: 2, posterPath: "/s5s2.jpg" }] } } }),
  );
  check("a season favorite without a stored poster: that season's own poster", same(r.posters, [tmdb("s5s2")]), r);
}
{
  const log: string[] = [];
  const shows = Array.from({ length: 40 }, (_, i) => fav(i + 1, tmdb("same")));
  await profilePosters(DID, sources({ favs: { show: shows } }, log));
  check("bounded: at most twelve favorites read", log.includes("favorites:show:12") && !log.some((l) => l.startsWith("tmdb")), log);
}

console.log("fallbacks");
{
  const w: World = {
    favs: {},
    recent: [
      { tmdbId: 1, season: 2 },
      { tmdbId: 2, season: 1 },
      { tmdbId: 1, season: 1 },
      { tmdbId: 3, season: 1 },
    ],
    shows: { 1: { posterPath: "/r1.jpg", seasons: [{ seasonNumber: 2, posterPath: "/r1s2.jpg" }] }, 2: { posterPath: "/r2.jpg" } },
  };
  const r = await profilePosters(DID, sources(w));
  check("no favorites: recently watched, one per show (season poster, else show's; a cache miss left out)", same(r, { posters: [tmdb("r1s2"), tmdb("r2")], source: "recent" }), r);
  const notReady = await profilePosters(DID, sources({ ...w, ready: false }));
  check("recent only when the index serves their diary", same(notReady, { posters: [], source: "none" }), notReady);
  const space = await profilePosters(DID, sources({ ...w, account: { routing: "space", favoritesIndexedAt: 1 } }));
  check("a diary in a space: no recent posters", same(space, { posters: [], source: "none" }), space);
  const favsNoPoster = await profilePosters(DID, sources({ ...w, favs: { show: [fav(77, null)] } }));
  check("favorites with no poster at all: recently watched", favsNoPoster.source === "recent", favsNoPoster);
}
{
  const log: string[] = [];
  const r = await profilePosters(DID, sources({ account: null, favs: { show: [fav(1, tmdb("p1"))] }, recent: [{ tmdbId: 1, season: 1 }] }, log));
  check("an account the index doesn't hold: none, and nothing read", same(r, { posters: [], source: "none" }) && log.length === 0, { r, log });
}
{
  const r = await profilePosters(DID, sources({ account: { routing: "public", favoritesIndexedAt: null }, favs: { show: [fav(1, tmdb("p1"))] } }));
  check("favorites not yet indexed: not used", r.source !== "favorites", r);
}
{
  const r = await profilePosters(DID, sources({ favs: {}, recent: [] }));
  check("nothing at all: no posters", same(r, { posters: [], source: "none" }), r);
}

console.log("card URL and cache key");
check("profile cards carry their own version", ogImageUrl({ kind: "profile", did: DID }) === `/og/profile/${DID}.jpg?v=${PROFILE_CARD_VERSION}`);
check("profile cache key is versioned", imageCacheKey({ kind: "profile", did: DID }) === `v${PROFILE_CARD_VERSION}:/og/profile/${DID}.jpg`);
check("the poster card is a new version (old cached cards not served)", PROFILE_CARD_VERSION > 1);
check("other cards unchanged", ogImageUrl({ kind: "show", showId: 1 }) === `/og/show/1.jpg?v=${CARD_VERSION}`);

if (failures) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall profile preview checks passed");
