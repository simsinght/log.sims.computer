/**
 * Standalone checks for the appview's pure derivations and its SQL module
 * (src/lib/appview/{derive,store}.ts). No test framework: run with
 * `node scripts/appview-check.ts` (Node >= 22.18, native TS strip-types and
 * node:sqlite). Uses an in-memory database plus one temp file (for the
 * permissions check). Exits non-zero on any failed check.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  LIST,
  LIST_ITEM,
  WATCH,
  WATCHLIST_ITEM,
  deriveList,
  deriveListItem,
  deriveWatch,
  deriveWatchlistItem,
} from "../src/lib/appview/derive.ts";
import { SCHEMA_VERSION, openStore } from "../src/lib/appview/store.ts";
import { buildUrl, isoToMicros, jetstreamHealth, parseMessage } from "../src/lib/appview/jetstream.ts";
import {
  PUBLIC_REPO,
  applyWritesCreate,
  createRecord,
  deleteRecord,
  putRecord,
} from "../src/lib/atproto/write.ts";
import { setWriteListener, type WriteEvent } from "../src/lib/atproto/writeObserver.ts";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

// Collection names must match the app's (records.ts can't load standalone).
// The list collections are defined in src/lib/lists.ts (records.ts
// re-exports them); the diary and shared-watchlist ones in records.ts.
const recordsSrc =
  fs.readFileSync(new URL("../src/lib/atproto/records.ts", import.meta.url), "utf8") +
  fs.readFileSync(new URL("../src/lib/lists.ts", import.meta.url), "utf8");
for (const [name, value] of [
  ["WATCH_COLLECTION", WATCH],
  ["LIST_ITEM_COLLECTION", LIST_ITEM],
  ["LIST_COLLECTION", LIST],
  ["WATCHLIST_ITEM_COLLECTION", WATCHLIST_ITEM],
]) {
  check(`collection ${name} matches records.ts`, recordsSrc.includes(`${name} = "${value}"`));
}

console.log("deriveWatch");
const tvWatch = {
  $type: WATCH,
  subject: { uri: "at://did:plc:a/social.popfeed.feed.listItem/3x", cid: "bafy1" },
  tmdbId: "1396",
  mediaType: "tv",
  watchedAt: "2026-11-30T20:00:00.000Z",
  createdAt: "2026-11-30T20:01:00.000Z",
  season: 2,
  episode: 3,
  tags: ["comfort", 7, "rewatch-worthy"],
  note: "Great cold open",
  rewatch: true,
};
const w = deriveWatch("3aaa", tvWatch);
check("tv watch fields", !!w && w.tmdbId === "1396" && w.season === 2 && w.episode === 3 && w.mediaType === "tv", w);
check("watchedMs parsed", w?.watchedMs === Date.parse("2026-11-30T20:00:00.000Z"));
check("tags keep strings only", JSON.stringify(w?.tags) === '["comfort","rewatch-worthy"]', w?.tags);
check("note + rewatch + subject", w?.note === "Great cold open" && w.rewatch && w.subjectUri === tvWatch.subject.uri);
const movie = deriveWatch("3aab", { tmdbId: 603, mediaType: "movie", watchedAt: "nope", note: "   " });
check("movie: numeric tmdbId stringified", movie?.tmdbId === "603" && movie.mediaType === "movie");
check("unparseable watchedAt sorts last (0)", movie?.watchedMs === 0 && movie.watchedAt === "nope");
check("whitespace note is no note", movie?.note === null);
check("non-integer season ignored", deriveWatch("x", { mediaType: "tv", season: 1.5, episode: "2" })?.season === null);
check("non-object -> null", deriveWatch("x", "str") === null && deriveWatch("", {}) === null);

console.log("deriveListItem / deriveWatchlistItem / deriveList");
const li = deriveListItem("3li", {
  identifiers: { tmdbId: "1396", imdbId: "tt0903747" },
  creativeWorkType: "tv_show",
  listType: "currently_watching_tv_shows",
  listUri: "at://did:plc:a/social.popfeed.feed.list/3l",
  title: "Breaking Bad",
  posterUrl: "https://cdn.bsky.app/img/x@jpeg",
  releaseDate: "2008-01-20",
  addedAt: "2026-01-01T00:00:00Z",
  watchedEpisodes: [
    { seasonNumber: 1, episodeNumber: 1, tmdbId: "62085" },
    { seasonNumber: 1, episodeNumber: 1 },
    { seasonNumber: 1, episodeNumber: 2 },
    { seasonNumber: "1", episodeNumber: 3 },
  ],
});
check("listItem fields", li?.tmdbId === "1396" && li.imdbId === "tt0903747" && li.listType === "currently_watching_tv_shows", li);
check("watchedEpisodes deduped + validated", li?.episodes.length === 2 && li.episodes[0].tmdbId === "62085", li?.episodes);
const legacy = deriveListItem("3lg", { identifiers: { tmdbTvSeriesId: "42" }, creativeWorkType: "tv_show" });
check("legacy tmdbTvSeriesId honoured", legacy?.tmdbId === "42" && legacy.listType === "");
const shared = deriveWatchlistItem("tmdb-1396", { tmdbId: "1396", mediaType: "tv", title: "BB", year: "2008", addedAt: "2026-02-02T00:00:00Z" });
check("shared watchlist item", shared?.kind === "shared" && shared.listType === "shared_watchlist" && shared.releaseDate === "2008");
const list = deriveList("3l", { name: "Currently Watching", listType: "currently_watching_tv_shows", createdAt: "2026-01-01T00:00:00Z" });
check("list", list?.listType === "currently_watching_tv_shows" && list.name === "Currently Watching");

console.log("optional subject, open mediaType (lexicon 2026-12-05)");
{
  const { subject: _omit, ...noSubject } = tvWatch;
  const ns = deriveWatch("3ns", noSubject);
  check(
    "log record without subject still derives (tmdbId + mediaType + season/episode)",
    !!ns && ns.subjectUri === null && ns.tmdbId === "1396" && ns.mediaType === "tv" && ns.season === 2 && ns.episode === 3,
    ns,
  );
  check("non-object subject is ignored, not fatal", deriveWatch("3ns2", { ...noSubject, subject: "junk" })?.subjectUri === null);
  check("unknown mediaType -> no watch row", deriveWatch("3un", { ...tvWatch, mediaType: "anime" }) === null);
  check("missing mediaType -> no watch row", deriveWatch("3un2", { tmdbId: "1", watchedAt: "2026-01-01T00:00:00Z" }) === null);
  check("movie still derives", deriveWatch("3mv", { tmdbId: "603", mediaType: "movie" })?.mediaType === "movie");
  check(
    "unknown mediaType watchlistItem -> no row",
    deriveWatchlistItem("tmdb-1", { tmdbId: "1", mediaType: "podcast", title: "X", addedAt: "2026-02-02T00:00:00Z" }) === null,
  );
  check(
    "movie watchlistItem keeps creativeWorkType movie",
    deriveWatchlistItem("tmdb-603", { tmdbId: "603", mediaType: "movie", title: "M", addedAt: "2026-02-02T00:00:00Z" })?.creativeWorkType === "movie",
  );

  const s0 = openStore(":memory:");
  const D0 = "did:plc:nosubject";
  s0.upsertAccount({ did: D0, handle: "n.test", pds: "https://pds.test", routing: "public", diarySpace: null, watchlistSpace: null });
  s0.applyUpsert(D0, WATCH, "3ns", "c-ns", "repo", noSubject);
  s0.applyUpsert(D0, WATCH, "3un", "c-un", "repo", { ...noSubject, mediaType: "anime" });
  const page = s0.watchesPage(D0, { limit: 10 });
  check("store: no-subject record indexed", page.watches.length === 1 && page.watches[0].rkey === "3ns", page.watches.map((x) => x.rkey));
  check("store: no-subject note is readable", s0.notes(D0, 1396).length === 1);
  check("store: unknown-mediaType record kept raw, not derived", s0.derivedCounts(D0).watches === 1);
  const rp = s0.watchRecordsPage(D0, { limit: 10 });
  check("store: record page skips the unknown one", rp.records.map((r) => r.rkey).join() === "3ns", rp.records.map((r) => r.rkey));
  s0.close();
}

console.log("store: migrations, upsert/delete, idempotency");
const s = openStore(":memory:");
check("schema version", s.schemaVersion() === SCHEMA_VERSION && SCHEMA_VERSION >= 1);
const DID = "did:plc:test";
s.upsertAccount({ did: DID, handle: "t.test", pds: "https://pds.test", routing: "public", diarySpace: null, watchlistSpace: null });
check("account", s.getAccount(DID)?.backfillState === "never" && s.countAccounts() === 1);

check("create inserts", s.applyUpsert(DID, WATCH, "3aaa", "cid1", "repo", tvWatch) === "inserted");
check("same cid again is unchanged (Jetstream after write-through)", s.applyUpsert(DID, WATCH, "3aaa", "cid1", "repo", tvWatch) === "unchanged");
check("tags table", s.notes(DID, 1396).length === 1);
const edited = { ...tvWatch, note: undefined, tags: ["x"] };
check("update re-derives", s.applyUpsert(DID, WATCH, "3aaa", "cid2", "repo", edited) === "updated");
check("note gone after update", s.notes(DID, 1396).length === 0);
check("delete", s.applyDelete(DID, WATCH, "3aaa") === true && s.derivedCounts(DID).watches === 0);
check("delete again is a no-op", s.applyDelete(DID, WATCH, "3aaa") === false);

console.log("store: read API");
const mk = (rkey: string, season: number, episode: number, at: string, note?: string) =>
  s.applyUpsert(DID, WATCH, rkey, `c-${rkey}`, "repo", {
    tmdbId: "1396", mediaType: "tv", season, episode, watchedAt: at, createdAt: at, ...(note ? { note } : {}),
  });
mk("3a01", 1, 1, "2026-01-05T00:00:00Z");
mk("3a02", 1, 2, "2026-01-06T00:00:00Z", "S1E2 note");
mk("3a03", 1, 1, "2026-03-01T00:00:00Z"); // rewatch of 1x1, later
mk("3a04", 2, 1, "2026-02-01T00:00:00Z");
// Imported (high rkey) but watched long ago: rkey order != watched order.
mk("3z99", 1, 3, "2025-12-31T00:00:00Z");
s.applyUpsert(DID, WATCH, "3m01", "c-m", "repo", { tmdbId: "603", mediaType: "movie", watchedAt: "2026-02-15T00:00:00Z" });
s.applyUpsert(DID, WATCH, "3u01", "c-u", "repo", { tmdbId: "603", mediaType: "movie", watchedAt: "" });

const p1 = s.watchesPage(DID, { limit: 3 });
check("page 1 in watched order", p1.watches.map((x) => x.rkey).join() === "3a03,3m01,3a04", p1.watches.map((x) => x.rkey));
const p2 = s.watchesPage(DID, { limit: 3, cursor: p1.cursor });
check("page 2 continues", p2.watches.map((x) => x.rkey).join() === "3a02,3a01,3z99", p2.watches.map((x) => x.rkey));
const p3 = s.watchesPage(DID, { limit: 3, cursor: p2.cursor });
check("page 3: undated last, end", p3.watches.map((x) => x.rkey).join() === "3u01" && p3.cursor === null, p3);

const agg = s.showAggregate(DID, 1396);
check("aggregate plays/distinct", agg?.plays === 5 && agg.distinctEpisodes === 4, agg);
check("aggregate first/last", agg?.firstWatchedMs === Date.parse("2025-12-31T00:00:00Z") && agg.lastWatchedMs === Date.parse("2026-03-01T00:00:00Z"));
check("per-season", agg?.seasons.length === 2 && agg.seasons[0].distinctEpisodes === 3 && agg.seasons[1].plays === 1, agg?.seasons);
const fw = s.firstWatchPerEpisode(DID, 1396);
check("first watch per episode", fw["1-1"]?.watchedAt === "2026-01-05T00:00:00Z" && fw["2-1"]?.watchedAt === "2026-02-01T00:00:00Z" && Object.keys(fw).length === 4, fw);
check("notes by episode", s.notes(DID, 1396, { season: 1, episode: 2 }).length === 1 && s.notes(DID, 1396, { season: 2 }).length === 0);
const shows = s.showsByLastWatched(DID, { limit: 10 });
check("shows by last watched", shows.map((x) => x.tmdbId).join() === "1396,603", shows);

console.log("store: undated logs (no watchedAt: watched, date unknown)");
{
  const U = "did:plc:undatedcheck";
  const dw = deriveWatch("3x", { tmdbId: "1", mediaType: "tv", season: 1, episode: 1, createdAt: "2026-01-01T00:00:00Z" });
  check("derive: absent watchedAt -> \"\" / 0", dw?.watchedAt === "" && dw.watchedMs === 0, dw);
  const put = (rkey: string, tmdbId: string, season: number, episode: number, at?: string) =>
    s.applyUpsert(U, WATCH, rkey, `c-${rkey}`, "repo", {
      tmdbId, mediaType: "tv", season, episode, createdAt: "2026-01-01T00:00:00Z", ...(at ? { watchedAt: at } : {}),
    });
  put("3u10", "500", 1, 1); // undated, first watch of 1x1
  put("3u11", "500", 1, 1, "2026-05-01T00:00:00Z"); // dated rewatch of 1x1
  put("3u12", "500", 1, 2, "2026-05-02T00:00:00Z");
  put("3u13", "501", 1, 1); // a show watched only undated
  put("3u14", "501", 1, 2);
  // Paged one at a time: dated newest first, then every undated one, no repeats.
  const seen: string[] = [];
  let c: string | null = null;
  for (let i = 0; i < 10; i++) {
    const pg = s.watchesPage(U, { limit: 1, cursor: c });
    seen.push(...pg.watches.map((x) => x.rkey));
    c = pg.cursor;
    if (!c) break;
  }
  check("undated: paging puts them last, all of them, once", seen.join() === "3u12,3u11,3u14,3u13,3u10", seen);
  const raw: string[] = [];
  let rc: string | null = null;
  for (let i = 0; i < 10; i++) {
    const pg = s.watchRecordsPage(U, { limit: 2, cursor: rc });
    raw.push(...pg.records.map((x) => x.rkey));
    rc = pg.cursor;
    if (!rc) break;
  }
  check("undated: record pages too", raw.join() === "3u12,3u11,3u14,3u13,3u10", raw);
  const fwU = s.firstWatchPerEpisode(U, 500);
  check("undated: first watch is the undated one (\"\")", fwU["1-1"]?.watchedAt === "" && fwU["1-2"]?.watchedAt === "2026-05-02T00:00:00Z", fwU);
  const fe = s.firstEpisodeWatches(U, [500, 501]);
  const firstOf = (id: string, ep: number) => fe.find((x) => x.tmdbId === id && x.episode === ep)?.firstMs;
  check(
    "undated: firstEpisodeWatches null for an undated first watch",
    fe.length === 4 && firstOf("500", 1) === null && firstOf("500", 2) === Date.parse("2026-05-02T00:00:00Z") && firstOf("501", 1) === null,
    fe,
  );
  const sh = s.showsByLastEpisodeWatch(U, { limit: 10 });
  check(
    "undated: a show watched only undated is listed last, no time",
    sh.map((x) => `${x.tmdbId}:${x.lastMs === null ? "-" : "t"}:${x.lastAt}`).join() === "500:t:2026-05-02T00:00:00Z,501:-:",
    sh,
  );
  const sp = s.showsByLastEpisodeWatch(U, { limit: 1, after: sh[0] });
  check("undated: shows keyset reaches it", sp.length === 1 && sp[0].tmdbId === 501, sp);
  const se = s.seasonsByLastEpisodeWatch(U, { limit: 10 });
  check("undated: seasons too", se.map((x) => `${x.tmdbId}:${x.lastMs === null ? "-" : "t"}`).join() === "500:t,501:-", se);
}

console.log("store: coarse dates (watchedAtPrecision)");
{
  const C = "did:plc:coarsecheck";
  const base = { mediaType: "tv", createdAt: "2026-01-01T00:00:00Z" };
  const dy = deriveWatch("3y", { ...base, tmdbId: "1", season: 1, episode: 1, watchedAt: "2019-01-01T08:00:00.000Z", watchedAtPrecision: "year" });
  check("derive: precision kept", dy?.watchedAtPrecision === "year" && dy.watchedMs === Date.parse("2019-01-01T08:00:00.000Z"), dy);
  const dx = deriveWatch("3x", { ...base, tmdbId: "1", watchedAt: "2019-01-01T08:00:00.000Z", watchedAtPrecision: "decade" });
  check("derive: unknown precision -> exact (null)", dx?.watchedAtPrecision === null, dx);
  const dn = deriveWatch("3n", { ...base, tmdbId: "1", watchedAtPrecision: "year" });
  check("derive: precision without watchedAt -> undated, no precision", dn?.watchedMs === 0 && dn.watchedAtPrecision === null, dn);
  const dz = deriveWatch("3z", { ...base, tmdbId: "1", watchedAt: "garbage", watchedAtPrecision: "month" });
  check("derive: precision with unparseable watchedAt -> none", dz?.watchedAtPrecision === null, dz);

  const put = (rkey: string, tmdbId: string, season: number, episode: number, at?: string, p?: string) =>
    s.applyUpsert(C, WATCH, rkey, `c-${rkey}`, "repo", {
      ...base, tmdbId, season, episode, ...(at ? { watchedAt: at } : {}), ...(p ? { watchedAtPrecision: p } : {}),
    });
  put("3c10", "700", 1, 1, "2019-01-01T08:00:00.000Z", "year"); // first watch, year only
  put("3c11", "700", 1, 1, "2024-05-01T20:00:00.000Z"); // exact rewatch
  put("3c12", "700", 1, 2, "2021-03-01T08:00:00.000Z", "month");
  put("3c13", "700", 1, 3, "2021-03-05T08:00:00.000Z", "day");
  put("3c14", "701", 1, 1, "2020-01-01T08:00:00.000Z", "year"); // a show whose latest is year-only
  put("3c15", "700", 1, 4); // undated
  const rows = s.watchesPage(C, { limit: 10 }).watches.map((x) => `${x.rkey}:${x.watchedAtPrecision ?? "-"}`);
  check("pages carry precision, ordered by watchedAt, undated last", rows.join() === "3c11:-,3c13:day,3c12:month,3c14:year,3c10:year,3c15:-", rows);
  const fwC = s.firstWatchPerEpisode(C, 700);
  check(
    "first watch per episode keeps precision (earliest by watchedAt)",
    fwC["1-1"]?.watchedAt === "2019-01-01T08:00:00.000Z" && fwC["1-1"]?.watchedAtPrecision === "year" &&
      fwC["1-2"]?.watchedAtPrecision === "month" && fwC["1-3"]?.watchedAtPrecision === "day" &&
      fwC["1-4"]?.watchedAt === "" && fwC["1-4"]?.watchedAtPrecision === undefined,
    fwC,
  );
  const fe = s.firstEpisodeWatches(C, [700]);
  const of = (ep: number) => fe.find((x) => x.episode === ep);
  check(
    "firstEpisodeWatches: firstPrecision from the first watch",
    of(1)?.firstPrecision === "year" && of(1)?.firstMs === Date.parse("2019-01-01T08:00:00.000Z") &&
      of(2)?.firstPrecision === "month" && of(3)?.firstPrecision === "day" && of(4)?.firstMs === null && of(4)?.firstPrecision === null,
    fe,
  );
  const sh = s.showsByLastEpisodeWatch(C, { limit: 10 });
  check(
    "shows: lastPrecision of the latest watch",
    sh.map((x) => `${x.tmdbId}:${x.lastPrecision ?? "-"}`).join() === "700:-,701:year",
    sh,
  );
  const se = s.seasonsByLastEpisodeWatch(C, { limit: 10 });
  check("seasons: lastPrecision", se.map((x) => `${x.tmdbId}:${x.lastPrecision ?? "-"}`).join() === "700:-,701:year", se);
  const byTime = [...s.episodeWatchesByTime(C)].map((x) => x.watchedAtPrecision ?? "-");
  check("episodeWatchesByTime carries precision", byTime.join() === "-,day,month,year,year,-", byTime);
  // An edit that clears the precision (same rkey, new cid) clears the column.
  s.applyUpsert(C, WATCH, "3c12", "c-3c12b", "repo", { ...base, tmdbId: "700", season: 1, episode: 2, watchedAt: "2021-03-09T20:00:00.000Z" });
  check("update clears precision", s.watchesPage(C, { limit: 10 }).watches.find((x) => x.rkey === "3c12")?.watchedAtPrecision === null);
}

s.applyUpsert(DID, LIST_ITEM, "3li", "c-li", "repo", {
  identifiers: { tmdbId: "1396" }, creativeWorkType: "tv_show", listType: "currently_watching_tv_shows",
  addedAt: "2026-01-01T00:00:00Z", watchedEpisodes: [{ seasonNumber: 1, episodeNumber: 1 }, { seasonNumber: 1, episodeNumber: 2 }],
});
s.applyUpsert(DID, LIST_ITEM, "3wl", "c-wl", "repo", {
  identifiers: { tmdbId: "100" }, creativeWorkType: "tv_show", listType: "tv_show_watchlist", addedAt: "2026-04-01T00:00:00Z",
});
s.applyUpsert(DID, LIST, "3l", "c-l", "repo", { name: "TV Watchlist", listType: "tv_show_watchlist" });
check("list items for show + episodes", s.listItemsForShow(DID, 1396)[0]?.episodes.length === 2);
check("watchlist by type", s.listItemsByType(DID, "tv_show_watchlist").map((x) => x.tmdbId).join() === "100");
check("lists", s.lists(DID).length === 1);
// listItem put that migrates it out of the watchlist (same rkey, new cid).
s.applyUpsert(DID, LIST_ITEM, "3wl", "c-wl2", "repo", {
  identifiers: { tmdbId: "100" }, creativeWorkType: "tv_show", listType: "currently_watching_tv_shows", addedAt: "2026-04-01T00:00:00Z",
  watchedEpisodes: [{ seasonNumber: 1, episodeNumber: 1 }],
});
check("update moves list type", s.listItemsByType(DID, "tv_show_watchlist").length === 0 && s.listItemsByType(DID, "currently_watching_tv_shows").length === 2);

console.log("store: backfill staging swap");
s.clearStage(DID);
// PDS now: 3a01 unchanged, 3a02 edited, 3a99 new; everything else gone.
s.stagePage(DID, [
  { collection: WATCH, rkey: "3a01", cid: "c-3a01", source: "repo", value: { tmdbId: "1396", mediaType: "tv", season: 1, episode: 1, watchedAt: "2026-01-05T00:00:00Z" } },
  { collection: WATCH, rkey: "3a02", cid: "c-3a02-v2", source: "repo", value: { tmdbId: "1396", mediaType: "tv", season: 1, episode: 2, watchedAt: "2026-01-06T00:00:00Z" } },
]);
s.stagePage(DID, [
  { collection: WATCH, rkey: "3a99", cid: "c-3a99", source: "repo", value: { tmdbId: "1396", mediaType: "tv", season: 3, episode: 1, watchedAt: "2026-05-01T00:00:00Z" } },
]);
// A live write landed on 3m01 while the backfill ran: keep it.
const res = s.commitStage(DID, [WATCH], new Set([`${WATCH}/3m01`]), { pages: 2, ms: 10, at: Date.now() });
check("swap counts", res.inserted === 1 && res.updated === 1 && res.unchanged === 1 && res.deleted === 4, res);
check("swap result rows", s.recordKeys(DID, WATCH).map((x) => x.rkey).join() === "3a01,3a02,3a99,3m01");
check("other collections untouched", s.recordKeys(DID, LIST_ITEM).length === 2);
check("account complete", s.getAccount(DID)?.backfillState === "complete" && s.getAccount(DID)?.backfillPages === 2);
check("edited note gone after swap", s.notes(DID, 1396).length === 0);

console.log("jetstream: health shape (counts and durations only)");
{
  const now = 1_800_000_000_000;
  const h = jetstreamHealth({ state: "open", connectedSince: now - 600_000, lastEventAt: now - 42_000 }, (now - 90_000) * 1000, now);
  check("health keys: exactly state, connected, cursorAgeSeconds, lastMessageAgeSeconds, openForSeconds", Object.keys(h).join() === "state,connected,cursorAgeSeconds,lastMessageAgeSeconds,openForSeconds");
  check("open: ages in seconds", h.connected && h.cursorAgeSeconds === 90 && h.lastMessageAgeSeconds === 42 && h.openForSeconds === 600);
  const quiet = jetstreamHealth({ state: "open", connectedSince: now - 5_000, lastEventAt: null }, 0, now);
  check("no event since start, no cursor: nulls; open time still shown", quiet.lastMessageAgeSeconds === null && quiet.cursorAgeSeconds === null && quiet.openForSeconds === 5);
  const down = jetstreamHealth({ state: "backoff", connectedSince: null, lastEventAt: now - 1000 }, 0, now);
  check("not open: openForSeconds null, connected false", down.openForSeconds === null && !down.connected && down.lastMessageAgeSeconds === 1);
  const none = jetstreamHealth(undefined, 0, now);
  check("not started", none.state === "not-started" && none.openForSeconds === null && none.lastMessageAgeSeconds === null);
}

console.log("jetstream: v2 message parsing (shapes captured live 2026-12-01)");
check("iso -> micros keeps µs", isoToMicros("2026-12-01T09:15:00.233344Z") === Date.parse("2026-12-01T09:15:00Z") * 1000 + 233344);
check("iso without fraction", isoToMicros("2026-12-01T09:15:00Z") === Date.parse("2026-12-01T09:15:00Z") * 1000);
check("bad iso", isoToMicros("yesterday") === null && isoToMicros(5) === null);
const env = (payload: Record<string, unknown>) => JSON.stringify({ $type: "message", payload });
const JD = "did:plc:jet";
const commit = (operation: string, rkey: string, time: string, extra: Record<string, unknown> = {}) =>
  env({ $type: "network.bsky.jetstream.subscribeEvents#commit", did: JD, operation, collection: WATCH, rkey, rev: "3n3l", seq: 1, time, witnessedAt: time, ...extra });
const created = parseMessage(commit("create", "3j1", "2026-12-01T09:00:00.000001Z", { cid: "cA", record: { $type: WATCH, tmdbId: "1", mediaType: "tv", season: 1, episode: 1, watchedAt: "2026-12-01T08:00:00Z", note: "n" } }));
check("commit create parsed", created.kind === "commit" && created.commit.operation === "create" && created.commit.cid === "cA" && !!created.commit.record);
const del = parseMessage(commit("delete", "3j1", "2026-12-01T09:00:02Z"));
check("delete carries no record/cid", del.kind === "commit" && del.commit.cid === null && del.commit.record === null);
const sync = parseMessage(env({ $type: "network.bsky.jetstream.subscribeEvents#sync", did: JD, seq: 2, time: "2026-12-01T09:00:03Z" }));
check("sync -> resync", sync.kind === "resync" && sync.did === JD);
check("identity -> other", parseMessage(env({ $type: "network.bsky.jetstream.subscribeEvents#identity", did: JD, time: "2026-12-01T09:00:03Z" })).kind === "other");
check("garbage commit -> other", parseMessage(env({ $type: "x#commit", did: JD })).kind === "other");
let threw = false;
try { parseMessage("{not json"); } catch { threw = true; }
check("malformed JSON throws (client drops it)", threw);
const url = new URL(buildUrl("wss://jetstream.us-east.bsky.network", { dids: ["did:plc:a", "did:plc:b"], collections: [WATCH, LIST], cursorUs: 123 }));
check("url path", url.pathname === "/xrpc/network.bsky.jetstream.subscribeEvents");
check("url filter", url.searchParams.getAll("dids").length === 2 && url.searchParams.getAll("collections").join() === `${WATCH},${LIST}` && url.searchParams.getAll("kinds").join() === "commit,sync" && url.searchParams.get("cursor") === "123");

console.log("jetstream: event sequence applied like service.onEvent (create, dup, update, replayed create, delete)");
const apply = (text: string) => {
  const e = parseMessage(text);
  if (e.kind !== "commit") return "n/a";
  const c = e.commit;
  if (c.operation === "delete") return s.applyDelete(c.did, c.collection, c.rkey) ? "deleted" : "absent";
  return s.applyUpsert(c.did, c.collection, c.rkey, c.cid as string, "repo", c.record);
};
const createMsg = commit("create", "3j1", "2026-12-01T09:00:00Z", { cid: "cA", record: { tmdbId: "1", mediaType: "tv", season: 1, episode: 1, watchedAt: "2026-12-01T08:00:00Z", note: "first" } });
const updateMsg = commit("update", "3j1", "2026-12-01T09:00:01Z", { cid: "cB", record: { tmdbId: "1", mediaType: "tv", season: 1, episode: 1, watchedAt: "2026-12-01T08:00:00Z", note: "edited" } });
check("create", apply(createMsg) === "inserted");
check("duplicate delivery is a no-op", apply(createMsg) === "unchanged");
check("update", apply(updateMsg) === "updated" && s.notes(JD, 1)[0]?.note === "edited");
// Rewind replay: the old create, then the update again -> converges.
apply(createMsg);
check("replay converges", apply(updateMsg) === "updated" && s.notes(JD, 1)[0]?.note === "edited");
check("delete", apply(commit("delete", "3j1", "2026-12-01T09:00:02Z")) === "deleted" && s.derivedCounts(JD).watches === 0);
check("replayed delete is a no-op", apply(commit("delete", "3j1", "2026-12-01T09:00:02Z")) === "absent");

console.log("write-through: write.ts reports each successful write (fake agent, no network)");
const events: WriteEvent[] = [];
setWriteListener((e) => events.push(e));
let batchResults: unknown = undefined;
const repoNs = {
  createRecord: async (p: { repo: string; collection: string; rkey?: string }) => ({ data: { uri: `at://${p.repo}/${p.collection}/${p.rkey ?? "3gen"}`, cid: "cC" } }),
  putRecord: async (p: { repo: string; collection: string; rkey: string }) => ({ data: { uri: `at://${p.repo}/${p.collection}/${p.rkey}`, cid: "cP" } }),
  deleteRecord: async () => ({ data: {} }),
  applyWrites: async () => ({ data: { results: batchResults } }),
};
const failing = { com: { atproto: { repo: { ...repoNs, putRecord: async () => { throw new Error("boom"); } } } } };
const fake = { com: { atproto: { repo: repoNs, space: { ...repoNs, createRecord: async (p: { repo: string; collection: string }) => ({ data: { uri: `at:space/${p.repo}/at.stim.tv.diary/diary/${p.repo}/${p.collection}/3sp`, cid: "cS" } }) } } } } as never;
await createRecord(fake, PUBLIC_REPO, { repo: DID, collection: WATCH, record: { a: 1 } });
check("create: rkey from returned uri", events[0]?.op === "upsert" && events[0].rkey === "3gen" && events[0].cid === "cC");
await putRecord(fake, PUBLIC_REPO, { repo: DID, collection: LIST_ITEM, rkey: "3li", record: {} });
check("put", events[1]?.op === "upsert" && events[1].rkey === "3li" && events[1].cid === "cP");
await deleteRecord(fake, PUBLIC_REPO, { repo: DID, collection: LIST_ITEM, rkey: "3li" });
check("delete", events[2]?.op === "delete" && events[2].rkey === "3li");
const spaceDest = { kind: "space" as const, spaceUri: "at:space/did:plc:test/at.stim.tv.diary/diary" };
await createRecord(fake, spaceDest, { repo: DID, collection: WATCH, record: {} });
check("space create: rkey from space record uri, dest kept", events[3]?.op === "upsert" && events[3].rkey === "3sp" && events[3].dest.kind === "space");
batchResults = [{ uri: `at://${DID}/${WATCH}/3b1`, cid: "b1" }, { uri: `at://${DID}/${WATCH}/3b2`, cid: "b2" }];
await applyWritesCreate(fake, PUBLIC_REPO, { repo: DID, creates: [{ collection: WATCH, value: {} }, { collection: WATCH, value: {} }] });
check("batch with results -> one upsert each", events.length === 6 && events[4].op === "upsert" && events[5].op === "upsert" && events[5].rkey === "3b2");
batchResults = undefined;
await applyWritesCreate(fake, PUBLIC_REPO, { repo: DID, creates: [{ collection: WATCH, value: {} }] });
check("batch without results -> unknownBatch", events[6]?.op === "unknownBatch");
let rethrown = false;
try { await putRecord(failing as never, PUBLIC_REPO, { repo: DID, collection: WATCH, rkey: "x", record: {} }); } catch { rethrown = true; }
check("failed write: no event, error still reaches caller", rethrown && events.length === 7);
setWriteListener(() => { throw new Error("listener bug"); });
const r = await createRecord(fake, PUBLIC_REPO, { repo: DID, collection: WATCH, record: {} });
check("a throwing listener never breaks the write", r.cid === "cC");
setWriteListener(undefined);

console.log("store: ingest state");
s.setState("k", "1");
s.setState("k", "2");
check("state upsert", s.getState("k") === "2" && s.getState("missing") === null);
s.close();

console.log("store: reader queries (src/lib/appview/readers.ts) + account isolation");
{
  const rs = openStore(":memory:");
  const A = "did:plc:alice";
  const B = "did:plc:bob";
  const w = (did: string, rkey: string, v: Record<string, unknown>) =>
    rs.applyUpsert(did, WATCH, rkey, `c-${rkey}`, "repo", { mediaType: "tv", ...v });
  // Alice: rkey (creation) order differs from watched order; a tie; an undated watch.
  w(A, "3a1", { tmdbId: "10", season: 1, episode: 1, watchedAt: "2026-01-03T00:00:00Z" });
  w(A, "3a2", { tmdbId: "10", season: 1, episode: 2, watchedAt: "2026-01-01T00:00:00Z" }); // backdated
  w(A, "3a3", { tmdbId: "20", season: 2, episode: 5, watchedAt: "2026-01-03T00:00:00Z" }); // tie with 3a1
  w(A, "3a4", { tmdbId: "30", season: 1, episode: 1 }); // undated
  w(A, "3a5", { tmdbId: "10", season: 1, episode: 1, watchedAt: "2026-01-05T00:00:00Z", note: "again" });
  rs.applyUpsert(A, WATCH, "3a6", "c-3a6", "repo", { mediaType: "movie", tmdbId: "603", watchedAt: "2026-01-04T00:00:00Z" });
  // Bob: same shows, different times and notes.
  w(B, "3b1", { tmdbId: "10", season: 1, episode: 1, watchedAt: "2026-02-01T00:00:00Z", note: "bob's" });
  w(B, "3b2", { tmdbId: "99", season: 1, episode: 1, watchedAt: "2026-02-02T00:00:00Z" });
  const li = (did: string, rkey: string, id: string, listType: string) =>
    rs.applyUpsert(did, LIST_ITEM, rkey, `c-${rkey}`, "repo", {
      identifiers: { tmdbId: id }, creativeWorkType: "tv_show", listType, addedAt: "2026-01-01T00:00:00Z",
    });
  li(A, "3l1", "10", "currently_watching_tv_shows");
  li(A, "3l2", "40", "tv_show_watchlist");
  li(A, "3l3", "10", "watched_tv_shows"); // a duplicate item for show 10, higher rkey
  li(B, "3m1", "10", "tv_show_watchlist");
  li(B, "3m2", "50", "currently_watching_tv_shows");
  rs.applyUpsert(A, LIST, "3c1", "c-3c1", "repo", { name: "W", listType: "tv_show_watchlist" });
  rs.applyUpsert(B, LIST, "3c2", "c-3c2", "repo", { name: "W", listType: "tv_show_watchlist" });

  // Keyset walk, 2 per page: true watched order, ties by rkey desc, undated last.
  const order: string[] = [];
  let cursor: string | null = null;
  let pages = 0;
  do {
    const p = rs.watchRecordsPage(A, { limit: 2, cursor });
    order.push(...p.records.map((r) => r.rkey));
    cursor = p.cursor;
    pages++;
  } while (cursor && pages < 10);
  // 3a6 is a movie log: kept in the index, never on a history page (TV only).
  check("history keyset: watched order across pages, TV only", order.join() === "3a5,3a3,3a1,3a2,3a4", order);
  check("history pages carry raw values", rs.watchRecordsPage(A, { limit: 1 }).records[0]?.value.note === "again");
  check("rkey window = newest rkeys", rs.watchRecordsByRkey(A, 2).map((r) => r.rkey).join() === "3a6,3a5");
  check("show watches newest rkey first", rs.watchRecordsForShow(A, 10).map((r) => r.rkey).join() === "3a5,3a2,3a1");
  check("listItems by type", rs.listItemRecords(A, { listType: "tv_show_watchlist" }).map((r) => r.rkey).join() === "3l2");
  check("listItems by show, newest rkey first", rs.listItemRecords(A, { tmdbId: 10 }).map((r) => r.rkey).join() === "3l3,3l1");
  const showsA = rs.showsByLastEpisodeWatch(A, { limit: 10 });
  check(
    "shows order: newest watch, ties by id, undated last",
    showsA.map((x) => `${x.tmdbId}:${x.lastMs === null ? "-" : x.lastAt}`).join() ===
      "10:2026-01-05T00:00:00Z,20:2026-01-03T00:00:00Z,30:-",
    showsA,
  );
  const page1 = rs.showsByLastEpisodeWatch(A, { limit: 1 });
  const page2 = rs.showsByLastEpisodeWatch(A, { limit: 1, after: page1[0] });
  const page3 = rs.showsByLastEpisodeWatch(A, { limit: 5, after: page2[0] });
  const page4 = rs.showsByLastEpisodeWatch(A, { limit: 5, after: page3[page3.length - 1] });
  check("shows keyset", [page1, page2, page3].flat().map((x) => x.tmdbId).join() === "10,20,30" && page4.length === 0);
  const seasonsA = rs.seasonsByLastEpisodeWatch(A, { limit: 10 });
  check(
    "seasons order: newest watch, undated last",
    seasonsA.map((x) => `${x.tmdbId}:${x.season}:${x.lastMs === null ? "-" : x.lastAt}`).join() ===
      "10:1:2026-01-05T00:00:00Z,20:2:2026-01-03T00:00:00Z,30:1:-",
    seasonsA,
  );
  const sp1 = rs.seasonsByLastEpisodeWatch(A, { limit: 1 });
  const sp2 = rs.seasonsByLastEpisodeWatch(A, { limit: 1, after: sp1[0] });
  const sp3 = rs.seasonsByLastEpisodeWatch(A, { limit: 5, after: sp2[0] });
  const sp4 = rs.seasonsByLastEpisodeWatch(A, { limit: 5, after: sp3[sp3.length - 1] });
  check("seasons keyset", [sp1, sp2, sp3].flat().map((x) => `${x.tmdbId}:${x.season}`).join() === "10:1,20:2,30:1" && sp4.length === 0);
  check("isolation: alice's seasons exclude bob's", seasonsA.every((x) => x.tmdbId !== 99));
  const firsts = rs.firstEpisodeWatches(A, [10, 30]);
  check(
    "first watch per episode (undated -> null)",
    firsts.map((f) => `${f.tmdbId}:${f.season}x${f.episode}:${f.firstMs}`).sort().join() ===
      [`10:1x1:${Date.parse("2026-01-03T00:00:00Z")}`, `10:1x2:${Date.parse("2026-01-01T00:00:00Z")}`, "30:1x1:null"].join(),
    firsts,
  );
  const recent = [...rs.episodeWatchesByTime(A)].map((x) => `${x.tmdbId}:${x.season}`);
  check("episode watches by time (no movies)", recent.join() === "10:1,20:2,10:1,10:1,30:1", recent);

  // Isolation: nothing keyed to Alice ever returns Bob's rows, and back.
  const bobRkeys = new Set(["3b1", "3b2", "3m1", "3m2", "3c2"]);
  const aliceAll = [
    ...rs.watchRecordsPage(A, { limit: 100 }).records,
    ...rs.watchRecordsByRkey(A, 100),
    ...rs.watchRecordsForShow(A, 10),
    ...rs.listItemRecords(A, {}),
    ...rs.listItemRecords(A, { tmdbId: 10 }),
    ...rs.listRecordsRaw(A),
  ];
  check("isolation: alice never sees bob's records", aliceAll.length > 0 && aliceAll.every((r) => !bobRkeys.has(r.rkey)));
  check("isolation: bob's note not in alice's show", rs.watchRecordsForShow(A, 10).every((r) => r.value.note !== "bob's"));
  check("isolation: alice's shows exclude bob's", rs.showsByLastEpisodeWatch(A, { limit: 10 }).every((x) => x.tmdbId !== 99));
  check("isolation: first watches are per account", rs.firstEpisodeWatches(B, [10]).length === 1 && rs.firstEpisodeWatches(B, [10])[0].firstMs === Date.parse("2026-02-01T00:00:00Z"));
  check("isolation: bob's list items", rs.listItemRecords(B, { tmdbId: 10 }).map((r) => r.rkey).join() === "3m1");
  check("isolation: unknown account sees nothing", rs.watchRecordsPage("did:plc:nobody", { limit: 10 }).records.length === 0 && rs.listItemRecords("did:plc:nobody", {}).length === 0);

  // Query plan: the per-list-type read uses its index, not the account's whole key range.
  const plan = rs.explain(
    `SELECT li.rkey FROM list_items li CROSS JOIN records r ON r.did = li.did AND r.collection = li.collection AND r.rkey = li.rkey WHERE li.did = ? AND li.collection = ? AND li.list_type = ?`,
    A, LIST_ITEM, "tv_show_watchlist",
  );
  check("plan: listItems by type uses list_items_by_list", plan.some((d) => d.includes("list_items_by_list")), plan);
  rs.close();
}

console.log("store: file permissions + WAL");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "appview-check-"));
fs.chmodSync(dir, 0o700);
const file = path.join(dir, "appview.sqlite");
const fsStore = openStore(file);
fsStore.upsertAccount({ did: DID, handle: null, pds: null, routing: "public", diarySpace: null, watchlistSpace: null });
const mode = (f: string) => (fs.statSync(f).mode & 0o777).toString(8);
check("db file 0600", mode(file) === "600", mode(file));
check("wal file 0600", fs.existsSync(`${file}-wal`) && mode(`${file}-wal`) === "600", fs.existsSync(`${file}-wal`) && mode(`${file}-wal`));
fsStore.close();
const reopened = openStore(file);
check("reopen keeps data + version", reopened.countAccounts() === 1 && reopened.schemaVersion() === SCHEMA_VERSION);
reopened.close();
fs.rmSync(dir, { recursive: true, force: true });

console.log("store: schema ladder (v3 watched_precision, v4 private_notes, v5 network index, v6 favorites, v7 own lists, v8 follows, v9 friends-note metadata, v10 members directory, v11 own graph, v12 activity events, v13 likes and notifications)");
{
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
  const tables = (file: string) => {
    const raw = new DatabaseSync(file);
    const names = (raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name);
    const cols = (raw.prepare("PRAGMA table_info(watches)").all() as { name: string }[]).map((r) => r.name);
    const accountCols = (raw.prepare("PRAGMA table_info(accounts)").all() as { name: string }[]).map((r) => r.name);
    raw.close();
    return {
      privateNotes: names.includes("private_notes") && names.includes("private_note_sync"),
      precision: cols.includes("watched_precision"),
      network: ["network_logs", "network_accounts", "follow_lists", "follows", "network_profiles"].every((t) => names.includes(t)),
      favorites: names.includes("favorites") && accountCols.includes("favorites_indexed_at"),
      follows: names.includes("tv_follows") && accountCols.includes("follows_indexed_at"),
    };
  };
  check("ladder ends at v19", SCHEMA_VERSION === 19, SCHEMA_VERSION);

  // A fresh database runs every step.
  {
    const fdir = fs.mkdtempSync(path.join(os.tmpdir(), "appview-fresh-"));
    const ffile = path.join(fdir, "appview.sqlite");
    const fresh = openStore(ffile);
    check("fresh database ends at v19", fresh.schemaVersion() === 19, fresh.schemaVersion());
    fresh.close();
    const t = tables(ffile);
    check("fresh: watched_precision + private_notes + network + favorites + follows tables", t.precision && t.privateNotes && t.network && t.favorites && t.follows, t);
    fs.rmSync(fdir, { recursive: true, force: true });
  }

  // Build a database as an older build left it: `to` = 2 (production before
  // both), or 3 (coarse dates deployed, private notes not yet).
  const older = (to: 2 | 3) => {
    const mdir = fs.mkdtempSync(path.join(os.tmpdir(), "appview-mig-"));
    const mfile = path.join(mdir, "appview.sqlite");
    const M = "did:plc:migcheck";
    const st = openStore(mfile);
    st.applyUpsert(M, WATCH, "3m1", "c1", "repo", { tmdbId: "9", mediaType: "tv", season: 1, episode: 1, watchedAt: "2026-11-01T20:00:00Z" });
    st.applyUpsert(M, WATCH, "3m2", "c2", "repo", { tmdbId: "9", mediaType: "tv", season: 1, episode: 2, watchedAt: "2019-01-01T08:00:00Z", watchedAtPrecision: "year" });
    st.applyUpsert(M, WATCH, "3m3", "c3", "repo", { tmdbId: "9", mediaType: "tv", season: 1, episode: 3, watchedAt: "2019-01-01T08:00:00Z", watchedAtPrecision: "decade" });
    st.applyUpsert(M, WATCH, "3m4", "c4", "repo", { tmdbId: "9", mediaType: "tv", season: 1, episode: 4, watchedAtPrecision: "year" });
    st.close();
    const raw = new DatabaseSync(mfile);
    raw.exec("DROP TABLE private_notes; DROP TABLE private_note_sync;");
    raw.exec("ALTER TABLE accounts DROP COLUMN settings_indexed_at;");
    raw.exec("DROP TABLE network_logs; DROP TABLE network_accounts; DROP TABLE follow_lists; DROP TABLE follows; DROP TABLE network_profiles;");
    raw.exec("DROP INDEX list_items_by_position; ALTER TABLE list_items DROP COLUMN position; DROP TABLE favorites; ALTER TABLE accounts DROP COLUMN favorites_indexed_at;");
    raw.exec("DROP TABLE tv_follows; ALTER TABLE accounts DROP COLUMN follows_indexed_at; DROP TABLE friend_notes; DROP TABLE friend_spaces; DROP TABLE bsky_follows; DROP TABLE suggest_prefs; DROP TABLE suggest_dismissed; DROP TABLE network_events; DROP TABLE note_likes; DROP TABLE notifications; DROP TABLE notifications_seen; DROP TABLE note_replies; DROP TABLE show_meta; DROP TABLE show_genres; DROP TABLE genre_names; DROP TABLE ratings; ALTER TABLE accounts DROP COLUMN ratings_indexed_at;");
    if (to === 2) raw.exec("ALTER TABLE watches DROP COLUMN watched_precision;");
    raw.exec(`PRAGMA user_version = ${to};`);
    raw.close();
    const t = tables(mfile);
    check(`v${to} fixture has the v${to} shape`, !t.privateNotes && !t.network && !t.favorites && !t.follows && t.precision === (to === 3), t);
    return { mdir, mfile, M };
  };

  for (const from of [2, 3] as const) {
    const { mdir, mfile, M } = older(from);
    const mig = openStore(mfile);
    const got = mig.watchesPage(M, { limit: 10 }).watches.map((x) => `${x.rkey}:${x.watchedAtPrecision ?? "-"}`).sort();
    check(`v${from} migrates to v19`, mig.schemaVersion() === 19, mig.schemaVersion());
    check(`v${from}: watched_precision filled (unknown value / no watchedAt -> NULL)`, got.join() === "3m1:-,3m2:year,3m3:-,3m4:-", got);
    mig.setPrivateNote(M, "3m1", "p", 1);
    check(`v${from}: private_notes usable, apart from watches.note`, mig.privateNotes(M).get("3m1") === "p" && mig.derivedCounts(M).notes === 0);
    mig.close();
    const t = tables(mfile);
    check(`v${from}: every step applied`, t.precision && t.privateNotes && t.network && t.favorites && t.follows, t);
    const again = openStore(mfile);
    check(`v${from}: reopen at v19 keeps the private note`, again.schemaVersion() === 19 && again.privateNotes(M).get("3m1") === "p");
    again.close();
    fs.rmSync(mdir, { recursive: true, force: true });
  }
}

console.log("store: v6 -> v7 drops the Popfeed list rows, keeps the rest");
{
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
  const mdir = fs.mkdtempSync(path.join(os.tmpdir(), "appview-v7-"));
  const mfile = path.join(mdir, "appview.sqlite");
  const M = "did:plc:v7check";
  const st = openStore(mfile);
  st.upsertAccount({ did: M, handle: null, pds: null, routing: "public", diarySpace: null, watchlistSpace: null });
  st.applyUpsert(M, WATCH, "3w1", "c1", "repo", { tmdbId: "9", mediaType: "tv", season: 1, episode: 1, watchedAt: "2026-11-01T20:00:00Z" });
  st.applyUpsert(M, WATCHLIST_ITEM, "tmdb-5", "c2", "space", { tmdbId: "5", mediaType: "tv", title: "S", addedAt: "2026-11-01T00:00:00Z" });
  st.close();
  // As a v6 build left it: Popfeed list rows indexed under their own names.
  const raw = new DatabaseSync(mfile);
  const pfItem = JSON.stringify({ identifiers: { tmdbId: "7" }, creativeWorkType: "tv_show", listType: "watched_tv_shows", listUri: "x", addedAt: "2026-01-01T00:00:00Z", watchedEpisodes: [{ seasonNumber: 1, episodeNumber: 1 }] });
  raw.prepare("INSERT INTO records (did, collection, rkey, cid, source, json, indexed_at) VALUES (?, ?, ?, ?, 'repo', ?, 0)").run(M, "social.popfeed.feed.listItem", "3p1", "c3", pfItem);
  raw.prepare("INSERT INTO records (did, collection, rkey, cid, source, json, indexed_at) VALUES (?, ?, ?, ?, 'repo', ?, 0)").run(M, "social.popfeed.feed.list", "3l1", "c4", JSON.stringify({ name: "Watched Shows", listType: "watched_tv_shows" }));
  raw.prepare("INSERT INTO list_items (did, collection, rkey, kind, list_type, list_uri, creative_work_type, tmdb_id, added_at, added_ms, episode_count) VALUES (?, 'social.popfeed.feed.listItem', '3p1', 'popfeed', 'watched_tv_shows', 'x', 'tv_show', '7', '', 0, 1)").run(M);
  raw.prepare("INSERT INTO list_item_episodes (did, rkey, season, episode) VALUES (?, '3p1', 1, 1)").run(M);
  raw.prepare("INSERT INTO lists (did, rkey, list_type, name) VALUES (?, '3l1', 'watched_tv_shows', 'Watched Shows')").run(M);
  raw.prepare("UPDATE accounts SET last_reconcile_at = 123 WHERE did = ?").run(M);
  raw.exec("ALTER TABLE network_profiles DROP COLUMN tv_display_name; ALTER TABLE network_profiles DROP COLUMN tv_checked_at; ALTER TABLE network_profiles DROP COLUMN name_lc; ALTER TABLE network_profiles DROP COLUMN tv_name_lc; ALTER TABLE network_accounts DROP COLUMN logs_seen; ALTER TABLE accounts DROP COLUMN settings_indexed_at;");
  raw.exec("DROP TABLE tv_follows; ALTER TABLE accounts DROP COLUMN follows_indexed_at; ALTER TABLE follows DROP COLUMN via; DROP TABLE friend_notes; DROP TABLE friend_spaces; DROP TABLE bsky_follows; DROP TABLE suggest_prefs; DROP TABLE suggest_dismissed; ALTER TABLE network_logs DROP COLUMN rewatch; DROP TABLE network_events; DROP TABLE note_likes; DROP TABLE notifications; DROP TABLE notifications_seen; DROP TABLE note_replies; DROP TABLE show_meta; DROP TABLE show_genres; DROP TABLE genre_names; DROP TABLE ratings; ALTER TABLE accounts DROP COLUMN ratings_indexed_at; ALTER TABLE network_logs DROP COLUMN note;");
  raw.exec("DROP INDEX list_items_by_position; ALTER TABLE list_items DROP COLUMN position; DROP TABLE favorites; CREATE TABLE favorites (did TEXT NOT NULL, rkey TEXT NOT NULL, tmdb_id INTEGER NOT NULL, season INTEGER, episode INTEGER, title TEXT, poster_url TEXT, created_at TEXT NOT NULL, created_ms INTEGER NOT NULL, PRIMARY KEY (did, rkey)) WITHOUT ROWID; CREATE INDEX favorites_by_time ON favorites (did, created_ms DESC); PRAGMA user_version = 6;");
  raw.close();
  const mig = openStore(mfile);
  check("v6 -> v7 (-> v19)", mig.schemaVersion() === 19, mig.schemaVersion());
  check("v7: Popfeed list items gone", mig.listItemRecords(M, {}).length === 0 && mig.listItemsByType(M, "watched_tv_shows").length === 0);
  check("v7: Popfeed lists gone; no own lists yet", mig.listRecordsRaw(M).length === 0 && mig.lists(M).length === 0 && !mig.hasOwnLists(M));
  check("v7: diary and shared watchlist kept", mig.derivedCounts(M).watches === 1 && mig.listItemsByType(M, "shared_watchlist").length === 1);
  check("v7: account re-reads", mig.getAccount(M)?.lastReconcileAt == null, mig.getAccount(M));
  mig.applyUpsert(M, LIST, "tv_show_watchlist", "c5", "repo", { name: "TV Watchlist", listType: "tv_show_watchlist", createdAt: "2026-12-08T00:00:00Z" });
  check("v7: an own list makes hasOwnLists true", mig.hasOwnLists(M));
  mig.close();
  fs.rmSync(mdir, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} FAILED` : "\nall ok");
process.exit(failures ? 1 : 0);
