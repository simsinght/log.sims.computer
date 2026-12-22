/**
 * Offline checks for History's genre filter:
 *  - the Anime rule (src/lib/showGenres.ts): Animation AND (Japanese original
 *    language OR origin country Japan), on hand-made show details shaped like
 *    TMDB's (Cyberpunk: Edgerunners, a Japanese anime, two Western animations);
 *  - URL parsing (?genre=16,anime, repeatable, junk dropped, bounded) and the
 *    canonical query string with the other filters;
 *  - the index (src/lib/appview/showMetaStore.ts, a temp SQLite): one query
 *    for "this account's shows carrying every chosen genre" (AND), the
 *    account's genre counts, the shows still missing metadata, a re-write
 *    replacing a show's genres;
 *  - matching: a genre filter narrows by show, with tags (any of them) and
 *    binge as before;
 *  - the bounded fill (src/lib/showMetaFill.ts): only missing shows, each
 *    once, through the process-wide queue (never more than MAX_IN_FLIGHT at
 *    once), joined by concurrent callers, a 404 kept so it isn't asked again;
 *  - the pills (src/lib/filterPills.ts): chosen first, then the most used,
 *    PILL_COUNT in all; a search narrows them.
 * No network, no accounts. Run: node scripts/genre-filter-check.ts
 */
import "./app-loader.ts";
import fs from "node:fs";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// TMDB stub: show details for the fill, with latency so requests overlap.
const SHOWS: Record<number, { genres: { id: number; name: string }[]; original_language: string; origin_country: string[] }> = {
  // As TMDB has it (checked 13 Dec 2026): original language English, made in Japan, Poland and the US.
  105248: { genres: [{ id: 16, name: "Animation" }, { id: 10759, name: "Action & Adventure" }, { id: 10765, name: "Sci-Fi & Fantasy" }, { id: 80, name: "Crime" }], original_language: "en", origin_country: ["JP", "PL", "US"] },
  94605: { genres: [{ id: 16, name: "Animation" }, { id: 18, name: "Drama" }, { id: 10765, name: "Sci-Fi & Fantasy" }], original_language: "en", origin_country: ["US", "FR"] },
  61222: { genres: [{ id: 16, name: "Animation" }, { id: 35, name: "Comedy" }, { id: 18, name: "Drama" }], original_language: "en", origin_country: ["US"] },
  1429: { genres: [{ id: 16, name: "Animation" }, { id: 10759, name: "Action & Adventure" }, { id: 10765, name: "Sci-Fi & Fantasy" }], original_language: "ja", origin_country: ["JP"] },
  1396: { genres: [{ id: 18, name: "Drama" }, { id: 80, name: "Crime" }], original_language: "en", origin_country: ["US"] },
};
let fetches = 0;
let live = 0;
let peak = 0;
globalThis.fetch = (async (input: string | URL) => {
  fetches++;
  live++;
  peak = Math.max(peak, live);
  try {
    await new Promise((r) => setTimeout(r, 5));
    const m = /^\/3\/tv\/(\d+)$/.exec(new URL(String(input)).pathname);
    const id = m ? Number(m[1]) : NaN;
    const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
    if (Number.isFinite(id) && id >= 7000 && id < 7100) {
      return json({ id, name: `Show ${id}`, genres: [{ id: 18, name: "Drama" }], original_language: "en", origin_country: ["US"], seasons: [] });
    }
    const s = SHOWS[id];
    if (!s) return json({ status_message: "not found" }, 404);
    return json({ id, name: `Show ${id}`, seasons: [], ...s });
  } finally {
    live--;
  }
}) as typeof fetch;

const G = await import("../src/lib/showGenres.ts");
const F = await import("../src/lib/historyFilter.ts");
const S = await import("../src/lib/historySearch.ts");
const P = await import("../src/lib/filterPills.ts");
const { openStore } = await import("../src/lib/appview/store.ts");
const { WATCH } = await import("../src/lib/appview/derive.ts");
const { ensureShowMeta } = await import("../src/lib/showMetaFill.ts");
const { MAX_IN_FLIGHT } = await import("../src/lib/historyLookups.ts");

const info = (id: number) => ({ genres: SHOWS[id].genres, originalLanguage: SHOWS[id].original_language, originCountry: SHOWS[id].origin_country });

console.log("the Anime rule");
{
  check("Cyberpunk: Edgerunners (Animation, en, JP/PL/US) is anime: by country", G.isAnime(info(105248)));
  check("a Japanese anime (Animation, ja, JP) is anime", G.isAnime(info(1429)));
  check("Arcane (Animation, en, US/FR) is not", !G.isAnime(info(94605)));
  check("BoJack Horseman (Animation, en, US) is not", !G.isAnime(info(61222)));
  check("not Animation: never anime, even Japanese", !G.isAnime({ genres: [{ id: 18, name: "Drama" }], originalLanguage: "ja", originCountry: ["JP"] }));
  check("Animation made in Japan with another original language: anime (country counts)", G.isAnime({ genres: [{ id: 16, name: "Animation" }], originalLanguage: "en", originCountry: ["JP"] }));
  check("keys: TMDB ids plus anime", eq(G.genreKeys(info(105248)), ["16", "10759", "10765", "80", "anime"]) && eq(G.genreKeys(info(94605)), ["16", "18", "10765"]));
}

console.log("URL");
{
  const p = (qs: string) => F.parseHistoryFilter(new URLSearchParams(qs));
  check("genre=16,anime", eq(p("genre=16,anime").genres, ["16", "anime"]));
  check("repeatable, encoded comma, case, duplicates", eq(p("genre=ANIME&genre=10765%2C16%2Canime").genres, ["anime", "10765", "16"]));
  check("junk dropped (0, negative, words, too long)", eq(p("genre=0,-3,scifi,12345678,10765").genres, ["10765"]));
  check("bounded", p(`genre=${Array.from({ length: 30 }, (_, i) => i + 1).join(",")}`).genres.length === G.GENRES_MAX);
  check("active", F.isFilterActive(p("genre=anime")) && !F.isFilterActive(p("")));
  const f = p("q=x&tag=a&binge=3&genre=anime,10765");
  check("canonical query keeps every filter", F.filterQuery(f) === "q=x&tag=a&binge=3&genre=anime%2C10765", F.filterQuery(f));
  check("round trip", eq(p(F.filterQuery(f)), f));
  check("names: TMDB's list, the index's when known, the key otherwise", G.genreName("10765") === "Sci-Fi & Fantasy" && G.genreName("anime") === "Anime" && G.genreName("99999") === "99999" && G.genreName("16", new Map([["16", "Animación"]])) === "Animación");
}

console.log("the index");
const s = openStore(":memory:");
const D = "did:plc:genres";
const O = "did:plc:other";
let rk = 0;
const log = (did: string, tmdbId: number, season = 1, episode = 1, tags: string[] = []) =>
  s.applyUpsert(did, WATCH, `3g${rk++}`, `c${rk}`, "repo", { tmdbId: String(tmdbId), mediaType: "tv", season, episode, watchedAt: `2026-01-${String(1 + (rk % 27)).padStart(2, "0")}T20:00:00Z`, tags });
{
  for (const id of [105248, 94605, 61222, 1429, 1396]) log(D, id, 1, 1, id === 1396 ? ["crime-night"] : id === 105248 ? ["neon"] : []);
  log(D, 105248, 1, 2);
  log(O, 61222);
  check("missing before anything is known: the account's distinct shows", eq(s.showsMissingMeta(D, 100).sort((a, b) => a - b), [1396, 1429, 61222, 94605, 105248]));
  for (const id of [105248, 94605, 61222, 1429, 1396]) s.putShowMeta(id, info(id), 1);
  check("none missing after", s.showsMissingMeta(D, 100).length === 0);
  check("anime: one query", eq([...s.showsWithGenres(D, ["anime"])].sort(), ["105248", "1429"]));
  check("AND: anime + Sci-Fi & Fantasy", eq([...s.showsWithGenres(D, ["anime", "10765"])].sort(), ["105248", "1429"]));
  check("AND: Animation + Drama (not anime)", eq([...s.showsWithGenres(D, ["16", "18"])].sort(), ["61222", "94605"]));
  check("AND that nothing satisfies", s.showsWithGenres(D, ["anime", "35"]).size === 0);
  check("only this account's shows", eq([...s.showsWithGenres(O, ["16"])], ["61222"]));
  const counts = s.genreCounts(D);
  const c = Object.fromEntries(counts.map((g) => [g.genre, g.shows]));
  check("counts per genre (shows, not logs), most first", c["16"] === 4 && c["anime"] === 2 && c["18"] === 3 && counts[0].genre === "16", counts);
  check("every known name, for a chosen genre with no shows here", s.genreNames()["10768"] === undefined && s.genreNames()["anime"] === "Anime" && s.genreNames()["80"] === "Crime");
  check("names from TMDB, Anime named", counts.find((g) => g.genre === "anime")?.name === "Anime" && counts.find((g) => g.genre === "10765")?.name === "Sci-Fi & Fantasy");
  s.putShowMeta(94605, { genres: [{ id: 18, name: "Drama" }], originalLanguage: "en", originCountry: ["US"] }, 2);
  check("a re-write replaces the show's genres", !s.showsWithGenres(D, ["16"]).has("94605") && s.showsWithGenres(D, ["18"]).has("94605"));
  s.putShowMeta(94605, info(94605), 3);
}

console.log("matching");
{
  const ws = s.episodeWatchFacts(D).map((r) => ({ rkey: r.rkey, tmdbId: r.tmdbId, season: r.season, episode: r.episode, watchedAt: r.watchedAt, ...(r.tags.length ? { tags: r.tags } : {}) }));
  const f = (qs: string) => F.parseHistoryFilter(new URLSearchParams(qs));
  const shows = (qs: string, genreShows?: Set<string>) => [...new Set(S.matchWatches(ws, f(qs), { genreShows }, "episodes").map((w) => w.tmdbId))].sort();
  check("genre filter keeps only the given shows", eq(shows("genre=anime", s.showsWithGenres(D, ["anime"])), ["105248", "1429"]));
  check("without the index's answer nothing passes a genre filter", shows("genre=anime").length === 0);
  check("genre AND tag: anime with tag neon", eq(shows("genre=anime&tag=neon", s.showsWithGenres(D, ["anime"])), ["105248"]));
  check("tags stay any-of: crime-night OR neon", eq(shows("tag=crime-night&tag=neon"), ["105248", "1396"]));
}

console.log("bounded fill");
{
  const t = openStore(":memory:");
  const A = "did:plc:fill";
  for (let id = 7000; id < 7060; id++) t.applyUpsert(A, WATCH, `3f${id}`, `cf${id}`, "repo", { tmdbId: String(id), mediaType: "tv", season: 1, episode: 1, watchedAt: "2026-01-01T20:00:00Z" });
  t.applyUpsert(A, WATCH, "3f404", "cf404", "repo", { tmdbId: "424242", mediaType: "tv", season: 1, episode: 1, watchedAt: "2026-01-01T20:00:00Z" });
  t.putShowMeta(7000, { genres: [{ id: 18, name: "Drama" }], originalLanguage: "en", originCountry: ["US"] }, 1);
  fetches = 0;
  peak = 0;
  await Promise.all([ensureShowMeta(t, A, 10_000), ensureShowMeta(t, A, 10_000)]);
  check("only the missing shows were asked, each once (59 + the unknown one), callers joined", fetches === 60, fetches);
  check(`never more than ${MAX_IN_FLIGHT} in flight`, peak <= MAX_IN_FLIGHT && peak > 1, peak);
  check("all held after, a 404 included (kept with no genres)", t.showsMissingMeta(A, 100).length === 0 && t.showMetaUpdatedMs(424242) !== null);
  fetches = 0;
  await ensureShowMeta(t, A, 10_000);
  check("a second run asks nothing", fetches === 0, fetches);
  check("fill is on demand only: no timers in the module", !/setInterval|setTimeout\([^)]*fill/.test(fs.readFileSync("src/lib/showMetaFill.ts", "utf8").replace(/setTimeout\(r, budgetMs\)/, "")));
  t.close();
}
s.close();

console.log("pills");
{
  const items = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"].map((k, i) => ({ key: k, label: k.toUpperCase() + "x", count: 100 - i }));
  check("no choice: the most used, PILL_COUNT of them", eq(P.visiblePills(items, [], "").map((p) => p.key), ["a", "b", "c", "d", "e", "f"]) && P.PILL_COUNT === 6);
  check("chosen first, then the most used", eq(P.visiblePills(items, ["j", "c"], "").map((p) => p.key), ["j", "c", "a", "b", "d", "e"]));
  check("a search narrows (by label)", eq(P.visiblePills(items, [], "jx").map((p) => p.key), ["j"]));
  check("more chosen than PILL_COUNT: all chosen still shown", P.visiblePills(items, items.map((i) => i.key), "").length === items.length);
}

console.log("Show all: on the pills' second row, a small popover");
{
  const view = { left: 0, top: 47, right: 402, bottom: 874 - 34 };
  const size = { width: 248, height: 424 };
  const lowAnchor = { left: 300, top: 700, right: 390, bottom: 736 };
  const a = P.popoverPlacement(lowAnchor, view, size);
  check("near the bottom: opens above its anchor, right-aligned, inside the view", a.above && a.top + a.maxHeight <= lowAnchor.top && a.left + 248 <= 402 - 12 && a.top >= view.top + 12, a);
  const highAnchor = { left: 300, top: 200, right: 390, bottom: 236 };
  const b = P.popoverPlacement(highAnchor, view, size);
  check("with room below: opens below, full height", !b.above && b.top === 244 && b.maxHeight === 424, b);
  const mid = P.popoverPlacement({ left: 300, top: 420, right: 390, bottom: 456 }, view, size);
  check("no side fits it all: the roomier side, its height cut to the room", mid.maxHeight < 424 && mid.top >= view.top + 12 && mid.top + mid.maxHeight <= view.bottom - 12, mid);
  const left = P.popoverPlacement({ left: 10, top: 200, right: 60, bottom: 236 }, view, size);
  check("an anchor at the left: kept inside the left margin", left.left >= 12, left);
  // The keyboard comes up (the view's bottom rises above the anchor): it keeps
  // the side it opened on, and its bottom edge (the search row) stays in view.
  const kb = { ...view, bottom: 874 - 336 };
  const k = P.popoverPlacement(lowAnchor, kb, size, "above");
  check("keyboard up: still above, its bottom edge above the keyboard", k.above && k.top + k.maxHeight <= kb.bottom - 12 && k.top >= kb.top + 12, k);
  const kb2 = P.popoverPlacement(highAnchor, { ...view, bottom: 300 }, size, "below");
  check("a side it opened on is kept even when the other has more room", !kb2.above, kb2);
  const rows = [{ key: "a" }, { key: "b" }, { key: "c" }, { key: "d" }];
  check("rows below: chosen first, then the most used, top down", P.popoverRows(rows, ["c"], false).map((r) => r.key).join() === "c,a,b,d");
  check("rows above: the same order read from the bottom (most relevant nearest the search row)", P.popoverRows(rows, ["c"], true).map((r) => r.key).join() === "d,b,a,c");
  const src = (f: string) => fs.readFileSync(f, "utf8");
  const ui = src("src/components/FilterPills.tsx");
  check("Show all sits in the pills' row, at its right end, and the pills give way (two rows at most)", /ml-auto[^"]*"[\s\S]{0,200}data-show-all/.test(ui) && /const MAX_ROWS = 2;/.test(ui) && /if \(tops\.size > MAX_ROWS\) setFit/.test(ui));
  check("the popover is not a second sheet: a floating panel anchored to Show all", !/<Sheet\b/.test(ui) && /anchor=\{anchorRef\.current\}/.test(ui) && /popoverPlacement\(a, usableView\(\)/.test(ui));
  check("each tap changes the filter at once (no state of its own); Done only closes", /onClick=\{\(\) => onToggle\(key\)\}/.test(ui) && /onClick=\{onClose\}[\s\S]{0,200}Done/.test(ui));
  check("a tap outside closes only the popover (on the whole tap, not the press)", /onClick=\{\(e\) => \{\s*if \(e\.target === e\.currentTarget\) onClose\(\);/.test(ui) && !/onPointerDown=|onMouseDown=/.test(ui.slice(ui.indexOf("function AllPopover"))));
  check("Escape closes only the popover (capture, marked used before the sheet sees it)", /window\.addEventListener\("keydown", onKey, true\)/.test(ui) && /e\.preventDefault\(\);/.test(ui) && /!e\.defaultPrevented/.test(src("src/components/ui/Sheet.tsx")));
  check("search + Done on the thumb's side: after the list when above, before it when below; above starts scrolled to the end", /\{above && list\}[\s\S]{0,1200}data-popover-controls[\s\S]{0,900}\{!above && list\}/.test(ui) && /if \(ul && above\) ul\.scrollTop = ul\.scrollHeight/.test(ui) && /side\.current/.test(ui));
  check("its list scrolls under the Filter sheet's scroll lock", /data-scroll-allow/.test(ui) && /closest\("\[data-scroll-allow\]"\)/.test(src("src/lib/useScrollLock.ts")));
  check("a chosen genre with no shows here is named (the index's genre_names)", /labelFor=\{\(k\) => genreName\(k, genreNames\)\}/.test(src("src/components/HistoryControls.tsx")) && /names: store\.genreNames\(\)/.test(src("src/lib/appview/readers.ts")));
}

console.log("wiring");
{
  const src = (p: string) => fs.readFileSync(p, "utf8");
  check("someone else's genres: their index only, else 404; no PDS read", /publicHistoryStore\(did\)/.test(src("src/app/api/profile/[actor]/history/genres/route.ts")) && !/listPublicRecords|getPublicRecord|resolveRouting/.test(src("src/app/api/profile/[actor]/history/genres/route.ts")));
  check("details tvlog reads keep genres (tmdb -> observer -> appview), no request of its own", /sawShowDetail\(detail\)/.test(src("src/lib/tmdb.ts")) && /onShowDetail\(/.test(src("src/lib/appview/service.ts")));
  check("the sheet: Genres and Tags are the same pill picker", (src("src/components/HistoryControls.tsx").match(/<FilterPills/g) ?? []).length === 2);
}

console.log(failures === 0 ? "\nall genre-filter checks passed" : `\n${failures} genre-filter check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
