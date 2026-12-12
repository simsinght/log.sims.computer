/**
 * Offline checks for someone else's history (/profile/<actor>/history:
 * src/lib/appview/readers.ts public*, src/lib/social/person.ts
 * personHistoryPage, the /api/profile/<actor>/history routes):
 *  - public only: on Episodes, Seasons and Shows, hasNote comes from the
 *    log's own public note; their friends-only and private notes (both
 *    indexes hold one) flag nothing, and a search never matches their text;
 *  - the tag filter lists their public tags only, never the viewer's;
 *  - search, tag and binge filters run over their public logs, read-only;
 *  - the owner's cached rows are never changed by an overlay (copies only),
 *    so nothing private carries from someone's own /history to their page;
 *  - wiring: the routes and the page never read a note index, a friends
 *    space or private notes; Seasons/Shows/tags only from the index (an
 *    account it can't answer for: 404); the index only for a public-repo
 *    diary; the History components take whose history from the provider
 *    (API base, note author) and keep each history's tags apart.
 * No network, no accounts. Run: node scripts/person-history-check.ts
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
const src = (p: string) => fs.readFileSync(p, "utf8");
const code = (p: string) => src(p).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

// TMDB stub: any show, seasons 1..2 of 10 episodes, 45 min.
globalThis.fetch = (async (input: string | URL) => {
  const p = new URL(String(input)).pathname.replace(/^\/3/, "");
  const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "content-type": "application/json" } });
  const show = /^\/tv\/(\d+)$/.exec(p);
  const season = /^\/tv\/(\d+)\/season\/(\d+)$/.exec(p);
  if (show) {
    const id = Number(show[1]);
    return json({
      id,
      name: `Show ${id}`,
      first_air_date: "2010-01-01",
      episode_run_time: [45],
      seasons: [1, 2].map((n) => ({ season_number: n, episode_count: 10, name: `Season ${n}` })),
      last_episode_to_air: { season_number: 2, episode_number: 10 },
    });
  }
  if (season) {
    const id = Number(season[1]);
    const s = Number(season[2]);
    return json({
      episodes: Array.from({ length: 10 }, (_, i) => ({ id: id * 1000 + s * 100 + i + 1, episode_number: i + 1, name: `Episode ${i + 1}`, air_date: "2010-01-01", runtime: 45 })),
    });
  }
  return new Response("{}", { status: 404 });
}) as typeof fetch;

const R = await import("../src/lib/appview/readers.ts");
const F = await import("../src/lib/historyFilter.ts");
const { openStore } = await import("../src/lib/appview/store.ts");
const { WATCH } = await import("../src/lib/appview/derive.ts");

const THEM = "did:plc:them";
const VIEWER = "did:plc:viewer";
const s = openStore(":memory:");
for (const did of [THEM, VIEWER]) {
  s.upsertAccount({ did, handle: null, pds: null, routing: "public", diarySpace: null, watchlistSpace: null });
}
const log = (did: string, rkey: string, tmdbId: string, season: number, episode: number, day: number, extra: Record<string, unknown> = {}) =>
  s.applyUpsert(did, WATCH, rkey, `c-${rkey}`, "repo", {
    tmdbId,
    mediaType: "tv",
    season,
    episode,
    watchedAt: `2025-03-${String(day).padStart(2, "0")}T20:00:00Z`,
    createdAt: `2025-03-${String(day).padStart(2, "0")}T20:00:00Z`,
    ...extra,
  });
// Theirs: show 100 S1E1 with a public note and a public tag; S1E2 with a
// friends-only note; show 200 S1E1 with a private note; show 200 S2E1 plain.
log(THEM, "3pub", "100", 1, 1, 1, { note: "Public thoughts on the pilot.", tags: ["comfy"] });
log(THEM, "3fri", "100", 1, 2, 2, { tags: ["comfy", "with-sam"] });
log(THEM, "3prv", "200", 1, 1, 3);
log(THEM, "3pln", "200", 2, 1, 4);
s.setFriendNote(THEM, "3fri", { tmdbId: "100", season: 1, episode: 2, updatedMs: 1 });
s.setPrivateNote(THEM, "3prv", "SECRETPRIVATE text nobody else reads.", 1);
// The viewer's own: a tag and a private note of theirs must never show up.
log(VIEWER, "3mine", "200", 2, 1, 5, { tags: ["viewer-only-tag"] });
s.setPrivateNote(VIEWER, "3mine", "VIEWERSECRET", 1);

console.log("public only");
{
  const page = await R.publicHistoryPage(s, THEM);
  const flags = Object.fromEntries(page.entries.map((e) => [e.uri.split("/").pop(), !!e.hasNote]));
  check("Episodes: all four of their logs, newest first, true watched order", page.entries.map((e) => e.uri.split("/").pop()).join() === "3pln,3prv,3fri,3pub" && page.ordered === true, page.entries.map((e) => e.uri));
  check("Episodes: only the public note flags its row (friends-only and private do not)", flags["3pub"] === true && !flags["3fri"] && !flags["3prv"] && !flags["3pln"], flags);
  check("Episodes: no note text in the payload", !JSON.stringify(page).includes("Public thoughts") && !JSON.stringify(page).includes("SECRETPRIVATE"));
  check("Episodes: never the viewer's logs", !JSON.stringify(page).includes("3mine"));

  const shows = await R.publicShowsPage(s, THEM);
  const sf = Object.fromEntries(shows.shows.map((x) => [x.tmdbId, !!x.hasNote]));
  check("Shows: show 100 flagged (public note), show 200 not (only a private note)", sf[100] === true && sf[200] === false, sf);
  const seasons = await R.publicSeasonsPage(s, THEM);
  const ssf = Object.fromEntries(seasons.seasons.map((x) => [`${x.tmdbId}:${x.season}`, !!x.hasNote]));
  check("Seasons: 100 S1 flagged; 200 S1 (private note) and 200 S2 not", ssf["100:1"] === true && ssf["200:1"] === false && ssf["200:2"] === false, ssf);

  const tags = R.publicHistoryTags(s, THEM);
  check("tags: their public tags, most used first, never the viewer's", JSON.stringify(tags) === JSON.stringify([{ tag: "comfy", count: 2 }, { tag: "with-sam", count: 1 }]), tags);

  const q = (qs: string) => F.parseHistoryFilter(new URLSearchParams(qs));
  const secret = await R.publicHistoryPage(s, THEM, undefined, q("q=SECRETPRIVATE"));
  check("search never matches a private note's text", secret.entries.length === 0, secret.entries.length);
  const pub = await R.publicHistoryPage(s, THEM, undefined, q("q=pilot"));
  check("search matches a public note's text", pub.entries.map((e) => e.uri.split("/").pop()).join() === "3pub", pub.entries.map((e) => e.uri));
  const tagged = await R.publicHistoryPage(s, THEM, undefined, q("tag=with-sam"));
  check("tag filter (?tag=) over their logs", tagged.entries.map((e) => e.uri.split("/").pop()).join() === "3fri", tagged.entries.map((e) => e.uri));
  const viewerTag = await R.publicHistoryPage(s, THEM, undefined, q("tag=viewer-only-tag"));
  check("the viewer's own tag matches nothing on their page", viewerTag.entries.length === 0);
  const taggedShows = await R.publicShowsPage(s, THEM, undefined, q("tag=comfy"));
  check("Shows with a tag filter: only the show with a matching log", taggedShows.shows.map((x) => x.tmdbId).join() === "100", taggedShows.shows.map((x) => x.tmdbId));
  // The rows the index caches per account are shared with the owner's own
  // /history, which lays private notes over COPIES: run that overlay, then
  // read their page again.
  const { overlayNotes, overlayFriendsNotes } = await import("../src/lib/atproto/privateNotes.ts");
  const { cachedWatches } = await import("../src/lib/historySearch.ts");
  const cached = cachedWatches(THEM, `g${s.changeGeneration(THEM)}`, () => []);
  const before = JSON.stringify(cached);
  overlayNotes(overlayFriendsNotes(cached, new Map([["3fri", "FRIENDSTEXT"]])), s.privateNotes(THEM));
  check("the shared cached rows are the ones their page reads", cached.length === 4, cached.length);
  check("an owner-side overlay copies, leaving the cached rows unchanged", JSON.stringify(cached) === before);
  const again = await R.publicHistoryPage(s, THEM, undefined, q("q=SECRETPRIVATE"));
  check("after it, their page still never matches a private note", again.entries.length === 0);
}
s.close();

console.log("wiring");
{
  const personRoutes = [
    "src/app/api/profile/[actor]/history/route.ts",
    "src/app/api/profile/[actor]/history/shows/route.ts",
    "src/app/api/profile/[actor]/history/seasons/route.ts",
    "src/app/api/profile/[actor]/history/tags/route.ts",
    "src/app/profile/[actor]/history/page.tsx",
  ];
  const noteReads = /withNoteFlags|withShowNoteFlags|withSeasonNoteFlags|withPrivateNotes|privateNotesFor|ownFriendsNote|friendsNotes|historyFilterWatches|resolveRouting/;
  for (const p of personRoutes) check(`${p}: no note index, friends space, private notes or viewer routing`, !noteReads.test(code(p)));
  const readers = code("src/lib/appview/readers.ts");
  const publicPart = readers.slice(readers.indexOf("export function publicHistoryStore"), readers.indexOf("export function publicHistoryTags"));
  check("readers' public* functions read no note index and no viewer", publicPart.length > 0 && !noteReads.test(publicPart) && !/agent|routing/.test(publicPart.replace(/acct\.routing/g, "")));
  check("publicHistoryStore: the index only for a public-repo diary", /acct\.routing !== "public"/.test(publicPart));
  for (const k of ["shows", "seasons", "tags"]) {
    check(`/${k}: the index only (publicHistoryStore), else 404`, /publicHistoryStore\(/.test(code(`src/app/api/profile/[actor]/history/${k}/route.ts`)) && /404/.test(code(`src/app/api/profile/[actor]/history/${k}/route.ts`)));
  }
  const person = code("src/lib/social/person.ts");
  check("personHistoryPage: filters only from the index; a space diary is never read", /publicHistoryPage\(store, did, cursor, filtered \? filter : undefined\)/.test(person) && /if \(!publicDiary\) return \{ ok: true, page: \{ entries: \[\] \} \}/.test(person));
  const page = code("src/app/profile/[actor]/history/page.tsx");
  check("page: full History (switch, search, filters) only when the index answers; else the plain list", /if \(!personHistoryIndexed\(actor\.did\)\)/.test(page) && /<HistoryControls \/>/.test(page) && /noteAuthor=\{actor\.did\}/.test(page));
  check("History components take whose history from the provider", /usePagedLoad\(api, land\)/.test(code("src/components/HistoryList.tsx")) && /`\$\{api\}\$\{conf\.path\}`/.test(code("src/components/HistoryShows.tsx")) && /fetch\(`\$\{api\}\/tags`\)/.test(code("src/components/HistoryControls.tsx")));
  check("each history's tags kept apart (memo by API base)", /const tagsMemo = new Map<string, Tags>\(\)/.test(code("src/components/HistoryControls.tsx")));
  check("their public-note rows open the note's page", /noteAuthor && entry\.hasNote\s*\?\s*noteHref\(noteAuthor/.test(code("src/components/HistoryList.tsx")));
  const writes = /method:\s*"(POST|PUT|DELETE|PATCH)"|LogDialog|DeleteButton/;
  for (const p of ["src/components/HistoryList.tsx", "src/components/HistoryShows.tsx", "src/components/HistoryControls.tsx", "src/components/HistoryView.tsx", "src/components/PersonHistoryList.tsx"]) {
    check(`${p}: no write affordance`, !writes.test(code(p)));
  }
}

console.log(failures === 0 ? "\nall person-history checks passed" : `\n${failures} person-history check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
