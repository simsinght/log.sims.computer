/**
 * Offline checks that tvlog writes TV only and reads TV only
 * (src/lib/mediaType.ts), while the movie removal (src/lib/import/
 * movieRemoval.ts) still finds an account's leftover movie records:
 *  - POST /api/log refuses mediaType "movie" (400) before writing anything;
 *  - search asks TMDB for TV shows only (/search/tv);
 *  - the readers skip movie logs and movie shelf items: diary records
 *    (toWatchRecord / newestWatches), /history pages (PDS and index paths),
 *    the home's recency input, the watchlist, currently-watching and the
 *    show's listItem pick — while the removal snapshot of the same records
 *    still selects every movie record.
 *
 * App modules use the "@/" alias, so a resolve hook maps it to src/ and swaps
 * the few modules that need a server (session, auth, appview service, guest
 * tiers) for inert stubs. No network: fetch answers like TMDB, and the
 * "account" is an in-memory listRecords. Run: node scripts/tv-only-check.ts
 * (Node >= 22.18). Exits non-zero on any failure.
 */
import { register } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
process.env.TVLOG_TMDB_CACHE = "off";
process.env.TMDB_API_KEY = "test-key";
delete process.env.TVLOG_DATA_DIR;

const stub = (src: string) => `data:text/javascript,${encodeURIComponent(src)}`;
const STUBS: Record<string, string> = {
  "@/lib/session": stub(`export async function getSession() { return {}; }`),
  "@/lib/atproto/agent": stub(
    `export async function getAuthedAgent() { return globalThis.__tvlogFakeAgent ?? null; }`,
  ),
  "@/lib/requireAuth": stub(
    `export async function apiUnauthorized() { return null; }
     export async function requireAgent() { return globalThis.__tvlogFakeAgent; }`,
  ),
  "@/lib/tiers/server": stub(
    `export const SLOW_DOWN_MESSAGE = "slow down";
     export async function takeGuestLookup() { return true; }`,
  ),
  "@/lib/appview/service": stub(
    `export function readyStore() { return null; }
     export function getStore() { return null; }
     export function noteIndexReadFailure() {}
     export function indexReadiness() { return "off"; }
     export function noteSignIn() {}
     export function noteRouting() {}
     export function appviewRuntime() { return null; }`,
  ),
};
const hooks = `
import fs from "node:fs";
const ROOT = ${JSON.stringify(ROOT)};
const STUBS = ${JSON.stringify(STUBS)};
export async function resolve(specifier, context, next) {
  if (STUBS[specifier]) return { url: STUBS[specifier], shortCircuit: true };
  if (specifier.startsWith("@/")) {
    const base = ROOT + "/src/" + specifier.slice(2);
    for (const f of [base, base + ".ts", base + ".tsx", base + "/index.ts"]) {
      if (fs.existsSync(f) && fs.statSync(f).isFile()) {
        return { url: "file://" + f, shortCircuit: true };
      }
    }
  }
  // Next's subpath entry points are CommonJS files without an exports map.
  if (specifier.startsWith("next/") && !specifier.includes(".")) return next(specifier + ".js", context);
  return next(specifier, context);
}
// App modules aren't all strip-only TypeScript (tmdb.ts has a parameter
// property), so they are transformed rather than stripped.
import { stripTypeScriptTypes } from "node:module";
export async function load(url, context, next) {
  if (url.startsWith("file://" + ROOT + "/src/") && url.endsWith(".ts")) {
    const code = fs.readFileSync(new URL(url), "utf8");
    return { format: "module", source: stripTypeScriptTypes(code, { mode: "transform", sourceUrl: url }), shortCircuit: true };
  }
  return next(url, context);
}`;
register(stub(hooks), pathToFileURL(ROOT + "/"));

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

// --- TMDB stand-in: records every path asked for -----------------------------
const tmdbPaths: string[] = [];
globalThis.fetch = (async (input: string | URL) => {
  const url = new URL(String(input));
  const p = url.pathname.replace(/^\/3/, "");
  tmdbPaths.push(p);
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  if (p === "/search/tv") {
    return json({ results: [{ id: 1396, name: "Breaking Bad", first_air_date: "2008-01-20", poster_path: null, overview: "" }] });
  }
  const season = p.match(/^\/tv\/(\d+)\/season\/(\d+)$/);
  if (season) {
    return json({
      id: 1,
      season_number: Number(season[2]),
      episodes: [1, 2, 3].map((n) => ({ id: 1000 + n, episode_number: n, season_number: Number(season[2]), name: `Ep ${n}` })),
    });
  }
  const tv = p.match(/^\/tv\/(\d+)$/);
  if (tv) return json({ id: Number(tv[1]), name: `Show ${tv[1]}`, first_air_date: "2008-01-20", genres: [], networks: [] });
  return new Response("not found", { status: 404 });
}) as typeof fetch;

const DID = "did:plc:tvonly";
const LOG = "at.stim.tv.log";
const LIST = "social.popfeed.feed.list";
const ITEM = "social.popfeed.feed.listItem";

// An account an earlier (movie) import touched: movie logs among TV logs,
// movie lists and movie shelf/watchlist items, one movie item sharing a
// show's TMDB id.
const logs: Record<string, Record<string, unknown>> = {
  "3m1": { $type: LOG, tmdbId: "603", mediaType: "movie", watchedAt: "2026-03-01T20:00:00.000Z", tags: ["trakt-import"] },
  "3m2": { $type: LOG, tmdbId: "1396", mediaType: "movie", watchedAt: "2026-03-02T20:00:00.000Z" },
  "3m3": { $type: LOG, tmdbId: "550", mediaType: "movie" },
  "3t1": { $type: LOG, tmdbId: "1396", mediaType: "tv", season: 1, episode: 1, watchedAt: "2026-02-01T20:00:00.000Z" },
  "3t2": { $type: LOG, tmdbId: "1396", mediaType: "tv", season: 1, episode: 2, watchedAt: "2026-02-02T20:00:00.000Z" },
  "3x1": { $type: LOG, tmdbId: "1396", mediaType: "podcast", season: 1, episode: 3, watchedAt: "2026-02-03T20:00:00.000Z" },
};
const lists: Record<string, Record<string, unknown>> = {
  Lwm: { $type: LIST, listType: "watched_movies", name: "Watched Movies" },
  Lmw: { $type: LIST, listType: "movie_watchlist", name: "Movie Watchlist" },
  Lcw: { $type: LIST, listType: "currently_watching_tv_shows", name: "Currently Watching" },
  Ltw: { $type: LIST, listType: "tv_show_watchlist", name: "TV Watchlist" },
};
const listUri = (rkey: string) => `at://${DID}/${LIST}/${rkey}`;
const items: Record<string, Record<string, unknown>> = {
  // A movie item that shares show 1396's id, on the movie shelf.
  i1: { $type: ITEM, creativeWorkType: "movie", identifiers: { tmdbId: "1396" }, listType: "watched_movies", listUri: listUri("Lwm"), title: "A Film" },
  i2: { $type: ITEM, creativeWorkType: "movie", identifiers: { tmdbId: "680" }, listType: "movie_watchlist", listUri: listUri("Lmw"), title: "Pulp Fiction" },
  // A movie item mis-shelved on the TV lists: still not shown.
  i3: { $type: ITEM, creativeWorkType: "movie", identifiers: { tmdbId: "13" }, listType: "tv_show_watchlist", listUri: listUri("Ltw"), title: "Forrest Gump" },
  i4: { $type: ITEM, creativeWorkType: "movie", identifiers: { tmdbId: "14" }, listType: "currently_watching_tv_shows", listUri: listUri("Lcw"), title: "American Beauty" },
  i5: {
    $type: ITEM,
    creativeWorkType: "tv_show",
    identifiers: { tmdbId: "1396" },
    listType: "currently_watching_tv_shows",
    listUri: listUri("Lcw"),
    title: "Breaking Bad",
    watchedEpisodes: [{ seasonNumber: 1, episodeNumber: 1 }, { seasonNumber: 1, episodeNumber: 2 }],
  },
  i6: { $type: ITEM, creativeWorkType: "tv_show", identifiers: { tmdbId: "1399" }, listType: "tv_show_watchlist", listUri: listUri("Ltw"), title: "Game of Thrones" },
};
const rows = (c: Record<string, Record<string, unknown>>, coll: string) =>
  Object.entries(c)
    .sort(([a], [b]) => (a < b ? 1 : -1)) // newest rkey first, like listRecords
    .map(([rkey, value]) => ({ uri: `at://${DID}/${coll}/${rkey}`, cid: `c-${rkey}`, value }));

const writes: string[] = [];
const fakeAgent = {
  did: DID,
  com: {
    atproto: {
      repo: {
        listRecords: async (p: { collection: string }) => ({
          data: {
            records: p.collection === LOG ? rows(logs, LOG) : p.collection === ITEM ? rows(items, ITEM) : p.collection === LIST ? rows(lists, LIST) : [],
          },
        }),
        createRecord: async (p: { collection: string }) => {
          writes.push(`create ${p.collection}`);
          throw new Error("no writes in this check");
        },
        putRecord: async (p: { collection: string }) => {
          writes.push(`put ${p.collection}`);
          throw new Error("no writes in this check");
        },
        applyWrites: async () => {
          writes.push("applyWrites");
          throw new Error("no writes in this check");
        },
        deleteRecord: async () => {
          writes.push("delete");
          throw new Error("no writes in this check");
        },
      },
    },
  },
};
(globalThis as { __tvlogFakeAgent?: unknown }).__tvlogFakeAgent = fakeAgent;

const records = await import("../src/lib/atproto/records.ts");
const { getHistoryPage } = await import("../src/lib/history.ts");
const { lastDatedTvWatches } = await import("../src/lib/watchingRank.ts");
const { toEpisodeWatch } = await import("../src/lib/watchIndex.ts");
const { selectMovieRecords, countSelection } = await import("../src/lib/import/movieRemoval.ts");
const { openStore } = await import("../src/lib/appview/store.ts");
const { WATCH } = await import("../src/lib/appview/derive.ts");
const { PUBLIC_REPO } = await import("../src/lib/atproto/write.ts");

console.log("POST /api/log: movies are refused");
{
  const { POST } = await import("../src/app/api/log/route.ts");
  const post = (body: unknown) =>
    POST(new Request("http://x/api/log", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }) as never);
  const res = await post({ tmdbId: 603, mediaType: "movie", title: "The Matrix", watchedAt: "2026-01-01T00:00:00.000Z" });
  const body = (await res.json()) as { error?: string };
  check("mediaType movie -> 400", res.status === 400 && /TV/.test(body.error ?? ""), { status: res.status, body });
  const missing = await post({ tmdbId: 603, title: "The Matrix" });
  check("mediaType missing -> 400", missing.status === 400, missing.status);
  const other = await post({ tmdbId: 603, mediaType: "podcast", title: "x" });
  check("any other mediaType -> 400", other.status === 400, other.status);
  check("nothing was written", writes.length === 0, writes);
}

console.log("search: TV shows only");
{
  const { GET } = await import("../src/app/api/tmdb/search/route.ts");
  tmdbPaths.length = 0;
  const res = await GET(new Request("http://x/api/tmdb/search?q=matrix") as never);
  const body = (await res.json()) as { results: { mediaType: string }[] };
  check("asks TMDB /search/tv only", tmdbPaths.length === 1 && tmdbPaths[0] === "/search/tv", tmdbPaths);
  check("every result is a show", body.results.length > 0 && body.results.every((r) => r.mediaType === "tv"), body);
}

console.log("readers skip movie logs");
{
  const all = rows(logs, LOG);
  const watches = all.flatMap((r) => records.toWatchRecord(r) ?? []);
  check("toWatchRecord: only the TV logs", watches.map((w) => w.uri.split("/").pop()).sort().join() === "3t1,3t2", watches);
  const newest = records.newestWatches(all, 10);
  check("newestWatches (profile/diary): no movies", newest.length === 2, newest.map((w) => w.uri));
  const eps = all.flatMap((r) => toEpisodeWatch(r.uri.split("/").pop()!, r.value) ?? []);
  check("watch index (show notes, stats): no movies", eps.length === 2 && eps.every((e) => e.tmdbId === "1396"), eps);
  const recent = lastDatedTvWatches(all.map((r) => r.value));
  check(
    "home recency: a movie log with a show's id never makes it recent",
    recent.get(1396) === Date.parse("2026-02-02T20:00:00.000Z") && recent.size === 1,
    [...recent],
  );
  const page = await getHistoryPage(fakeAgent as never, DID, PUBLIC_REPO);
  check(
    "History (PDS path): episode rows only",
    page.entries.length === 2 && page.entries.every((e) => e.tmdbId === 1396 && e.season === 1),
    page.entries,
  );
}

console.log("History (index path): pages hold no movie logs");
{
  const s = openStore(":memory:");
  for (const [rkey, value] of Object.entries(logs)) s.applyUpsert(DID, WATCH, rkey, `c-${rkey}`, "repo", value);
  const p1 = s.watchRecordsPage(DID, { limit: 1 });
  const p2 = s.watchRecordsPage(DID, { limit: 1, cursor: p1.cursor });
  const p3 = p2.cursor ? s.watchRecordsPage(DID, { limit: 1, cursor: p2.cursor }) : null;
  const seen = [...p1.records, ...p2.records, ...(p3?.records ?? [])].map((r) => r.rkey);
  check("pages: the two TV logs, newest first, then the end", seen.join() === "3t2,3t1" && (p3 === null || p3.records.length === 0), seen);
  check("the raw movie records stay in the index (removal counts them)", s.watchRecordsByRkey(DID, 100).length === 6);
}

console.log("readers skip movie shelf items");
{
  const all = rows(items, ITEM);
  const cw = records.toCurrentlyWatching(all);
  check("currently watching (home): the show only", cw.map((c) => c.tmdbId).join() === "1396", cw);
  const wl = records.toWatchlistShows(all);
  check("watchlist page/profile row: the show only", wl.map((w) => w.tmdbId).join() === "1399", wl);
  const pick = records.pickShowItem(all, 1396);
  check("show page: the movie item sharing the id is not the show's item", pick?.value.creativeWorkType === "tv_show", pick?.value);
  const state = await records.getShowListItem(fakeAgent as never, DID, 1396);
  check("getShowListItem: the show's own item and ticks", state?.uri.endsWith("/i5") === true && state.watchedEpisodes.length === 2, state);
  const none = await records.getShowListItem(fakeAgent as never, DID, 680);
  check("a movie-only id has no show item", none === null, none);
}

console.log("the movie removal still finds them all");
{
  const snap = {
    logs: Object.entries(logs).map(([rkey, value]) => ({ rkey, value })),
    lists: Object.entries(lists).map(([rkey, value]) => ({ rkey, value })),
    items: Object.entries(items).map(([rkey, value]) => ({ rkey, value })),
    notes: null,
  };
  const sel = selectMovieRecords(DID, snap);
  check(
    "selects the 3 movie logs, 1 shelf item, 1 watchlist item, 2 lists",
    JSON.stringify(countSelection(sel)) === JSON.stringify({ logs: 3, shelfItems: 1, watchlistItems: 1, lists: 2, notes: 0 }),
    countSelection(sel),
  );
  check("never a TV log or show item", !sel.logs.some((r) => r.startsWith("3t")) && !sel.shelfItems.includes("i5"), sel);
}

console.log(failures ? `\n${failures} FAILED` : "\nall ok");
process.exit(failures ? 1 : 0);
