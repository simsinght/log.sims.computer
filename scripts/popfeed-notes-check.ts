/**
 * Offline checks for Popfeed text and dated logs shown as tvlog notes and
 * History entries (src/lib/sources/popfeedNotes.ts, popfeedIngest.ts,
 * popfeedBackfill.ts; src/lib/appview/popfeedStore.ts; the History merge in
 * watchesStore.ts HISTORY_WATCHES / withSources.ts withPopfeedHistory; the
 * Notes section in src/lib/notesHere.ts), with fixture records in the shapes
 * seen on public Popfeed accounts (December 2026):
 *
 *  - the subject trap: a show by tmdbId, a season or episode by
 *    tmdbTvSeriesId (its tmdbId is the season's/episode's own), "tv" and
 *    "episode" read carefully, movies/books/games and anything without a
 *    show dropped;
 *  - the ingest filter: reviews/notes need text (a bare rating isn't a
 *    note), logs need a real, not-future day; an update that stops passing
 *    and a delete both remove the row; a hidden DID is dropped and purged;
 *    TVLOG_POPFEED=off ingests nothing;
 *  - the Notes section: All / Following / never the viewer's own among
 *    others', show / season / episode scope, the date from a linked log
 *    (day precision) else createdAt, a spoiler flagged but its text shown,
 *    nothing with the switch off;
 *  - History: a Popfeed episode log joins the owner's diary at day
 *    precision, left out when tvlog has a log of that episode the same day,
 *    season/show logs left out; day-only entries make no binge badge
 *    (plausibleSpan); the switch hides them;
 *  - watch history from ratings and notes: a bare rating is kept but is
 *    never a note; an episode/season/show review or note is an Episodes /
 *    Seasons+Shows / Shows row dated by createdAt's day, once per subject,
 *    left out when a log covers it; never counted in stats; their ratings
 *    as History's stars; a profile's Recently watched from all of it;
 *    nothing for a hidden author or with the switch off;
 *  - the backfill: discovery merges the three collections, resumes where it
 *    stopped, removes rows for records a repo no longer has.
 *
 * No network, no accounts. Run: node scripts/popfeed-notes-check.ts (Node >= 22.18).
 */
import "./app-loader.ts";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

process.env.TVLOG_FRIENDS = "off";
delete process.env.TVLOG_POPFEED;
delete process.env.TVLOG_HIDDEN_DIDS;

const pf = await import("../src/lib/sources/popfeedNotes.ts");
const ingest = await import("../src/lib/sources/popfeedIngest.ts");
const { runPopfeedBackfill, backfillStatus } = await import("../src/lib/sources/popfeedBackfill.ts");
const { openStore } = await import("../src/lib/appview/store.ts");
const { withPopfeedHistory } = await import("../src/lib/appview/withSources.ts");
const { plausibleSpan } = await import("../src/lib/showStats.ts");

const A = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const B = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
const V = "did:plc:vvvvvvvvvvvvvvvvvvvvvvvv";
const H = "did:plc:hhhhhhhhhhhhhhhhhhhhhhhh";

// --- the subject trap ---------------------------------------------------------
console.log("subjects");
const subj = pf.popfeedSubject;
check("tv_show: tmdbId is the show", JSON.stringify(subj({ creativeWorkType: "tv_show", identifiers: { tmdbId: "1396", imdbId: "tt0903747" } })) === JSON.stringify({ tmdbId: 1396, season: null, episode: null }));
check("tv_show without tmdbId falls back to the series id", subj({ creativeWorkType: "tv_show", identifiers: { tmdbTvSeriesId: "1396" } })?.tmdbId === 1396);
check(
  "tv_season: the show is tmdbTvSeriesId, never its own tmdbId",
  JSON.stringify(subj({ creativeWorkType: "tv_season", identifiers: { tmdbId: "3572", tmdbTvSeriesId: "1396", seasonNumber: 2 } })) ===
    JSON.stringify({ tmdbId: 1396, season: 2, episode: null }),
);
check("tv_season without a series id: dropped (its tmdbId is a season's)", subj({ creativeWorkType: "tv_season", identifiers: { tmdbId: "3572", seasonNumber: 2 } }) === null);
check(
  "tv_episode: series + season + episode",
  JSON.stringify(subj({ creativeWorkType: "tv_episode", identifiers: { tmdbId: "62085", tmdbTvSeriesId: "1396", seasonNumber: 1, episodeNumber: 4 } })) ===
    JSON.stringify({ tmdbId: 1396, season: 1, episode: 4 }),
);
check("tv_episode without an episode number: dropped", subj({ creativeWorkType: "tv_episode", identifiers: { tmdbId: "62085", tmdbTvSeriesId: "1396", seasonNumber: 1 } }) === null);
check("tv_episode numbers as strings", subj({ creativeWorkType: "tv_episode", identifiers: { tmdbTvSeriesId: "1396", seasonNumber: "1", episodeNumber: "4" } })?.episode === 4);
check("specials (season 0) kept", subj({ creativeWorkType: "tv_episode", identifiers: { tmdbTvSeriesId: "1396", seasonNumber: 0, episodeNumber: 1 } })?.season === 0);
check("non-schema \"tv\": the show", subj({ creativeWorkType: "tv", identifiers: { tmdbId: "1396" } })?.tmdbId === 1396);
check("\"tv\" with series + numbers: an episode", subj({ creativeWorkType: "tv", identifiers: { tmdbId: "9", tmdbTvSeriesId: "1396", seasonNumber: 1, episodeNumber: 2 } })?.tmdbId === 1396);
check("\"episode\" naming a TV series: an episode", subj({ creativeWorkType: "episode", identifiers: { tmdbTvSeriesId: "1396", seasonNumber: 1, episodeNumber: 2 } })?.episode === 2);
check("\"episode\" without a TV series (a podcast): dropped", subj({ creativeWorkType: "episode", identifiers: { other: "x" } }) === null);
check("movie, book, game: dropped", ["movie", "book", "video_game", "album"].every((t) => subj({ creativeWorkType: t, identifiers: { tmdbId: "603" } }) === null));
check("junk: dropped", subj(null) === null && subj({ creativeWorkType: "tv_show", identifiers: { tmdbId: "-3" } }) === null && subj({ creativeWorkType: "tv_show" }) === null);

// --- notes and logs ---------------------------------------------------------------
console.log("notes and logs");
const ep = (extra: Record<string, unknown>) => ({
  creativeWorkType: "tv_episode",
  identifiers: { tmdbId: "62085", tmdbTvSeriesId: "1396", seasonNumber: 1, episodeNumber: 4 },
  createdAt: "2026-12-20T10:00:00.000Z",
  ...extra,
});
check("a review without text (a bare rating) is kept, with no text", pf.derivePopfeedNote(A, pf.POPFEED_REVIEW, ep({ rating: 8, text: "" }))?.text === "");
check("whitespace text is no text", pf.derivePopfeedNote(A, pf.POPFEED_REVIEW, ep({ rating: 8, text: "  \n " }))?.text === "");
check("a note without text is dropped", pf.derivePopfeedNote(A, pf.POPFEED_NOTE, ep({ text: "" })) === null);
check("its History date: createdAt's day, however late", JSON.stringify(pf.historyDate(Date.parse("2014-03-05T23:10:00Z"))) === JSON.stringify({ ms: Date.UTC(2014, 2, 5, 12), at: "2014-03-05T12:00:00.000Z", precision: "day" }) && pf.historyDate(0).precision === null);
const rv = pf.derivePopfeedNote(A, pf.POPFEED_REVIEW, ep({ rating: 0, text: " Great. ", containsSpoilers: true, logUri: `at://${A}/${pf.POPFEED_LOG}/3abc` }));
check("a review with text is a note: trimmed, spoiler flag, rating 0 is none, own log key", rv?.text === "Great." && rv.spoiler && rv.rating === null && rv.logRkey === "3abc" && rv.kind === "review");
check("someone else's logUri is not followed", pf.derivePopfeedNote(A, pf.POPFEED_REVIEW, ep({ text: "x", logUri: `at://${B}/${pf.POPFEED_LOG}/3abc` }))?.logRkey === null);
check("a note (social.popfeed.feed.note) with text", pf.derivePopfeedNote(A, pf.POPFEED_NOTE, ep({ text: "hm" }))?.kind === "note");
check("a movie review with text: not a note", pf.derivePopfeedNote(A, pf.POPFEED_REVIEW, { creativeWorkType: "movie", identifiers: { tmdbId: "603" }, text: "x", rating: 9 }) === null);
check("control characters and bidi overrides stripped", pf.derivePopfeedNote(A, pf.POPFEED_NOTE, ep({ text: "a‮b\u0007c" }))?.text === "abc");
const NOW = Date.UTC(2026, 11, 28, 12);
const lg = pf.derivePopfeedLog(ep({ experiencedOn: "2026-12-24" }), NOW);
check("a log: its day at noon UTC", lg?.day === "2026-12-24" && lg.dayMs === Date.UTC(2026, 11, 24, 12) && lg.episode === 4);
check("a log without a real day: dropped", pf.derivePopfeedLog(ep({ experiencedOn: "2026-02-30" }), NOW) === null && pf.derivePopfeedLog(ep({}), NOW) === null);
check("a log in the future: dropped", pf.derivePopfeedLog(ep({ experiencedOn: "2027-01-05" }), NOW) === null);
const watchValue = lg ? pf.logAsWatchValue(lg) : {};
check("a log read as a day-precision diary value", watchValue.watchedAtPrecision === "day" && watchValue.mediaType === "tv" && watchValue.watchedAt === "2026-12-24T12:00:00.000Z" && !("note" in watchValue));
check("denylist parsing", pf.parseHiddenDids(`${A}, ${B}  junk`).size === 2);

// --- ingest -----------------------------------------------------------------------
console.log("ingest");
const st = openStore(":memory:");
const put = (did: string, c: string, rkey: string, cid: string, v: unknown) => ingest.applyPopfeedRecord(st, did, c, rkey, cid, v, NOW);
check("insert", put(A, pf.POPFEED_REVIEW, "3r1", "c1", ep({ text: "first", rating: 7 })) === "inserted");
check("same cid again: unchanged (at-least-once delivery)", put(A, pf.POPFEED_REVIEW, "3r1", "c1", ep({ text: "first", rating: 7 })) === "unchanged");
check("update", put(A, pf.POPFEED_REVIEW, "3r1", "c2", ep({ text: "second", rating: 7 })) === "updated" && st.popfeedNote(A, "3r1")?.text === "second");
check("an update that empties a review's text: no longer a note (a bare rating)", put(A, pf.POPFEED_REVIEW, "3r1", "c3", ep({ text: "", rating: 7 })) === "updated" && st.popfeedNote(A, "3r1") === null);
put(A, pf.POPFEED_NOTE, "3n1", "c1", ep({ text: "a note" }));
check("an update that empties a note removes it", put(A, pf.POPFEED_NOTE, "3n1", "c2", ep({ text: "" })) === "deleted" && st.popfeedNote(A, "3n1") === null);
put(A, pf.POPFEED_REVIEW, "3r1", "c4", ep({ text: "back", rating: 7 }));
check(
  "a firehose delete removes it",
  ingest.applyPopfeedCommit(st, { did: A, collection: pf.POPFEED_REVIEW, rkey: "3r1", operation: "delete", cid: null, record: null }, NOW) === "deleted" &&
    st.popfeedNote(A, "3r1") === null,
);
check("a bare rating is stored, but never as a note", put(A, pf.POPFEED_REVIEW, "3r2", "c1", ep({ rating: 9 })) === "inserted" && st.popfeedCounts().notes === 0 && st.popfeedCounts().bareRatings === 1 && st.popfeedNote(A, "3r2") === null && st.popfeedNotesHere(V, { tmdbId: 1396 }, 20, "all").length === 0);
st.popfeedDelete(A, pf.POPFEED_REVIEW, "3r2");
check("a movie stores nothing", put(A, pf.POPFEED_LOG, "3l9", "c1", { creativeWorkType: "movie", identifiers: { tmdbId: "603" }, experiencedOn: "2026-12-01" }) === "none");
check("another collection is ignored", put(A, "social.popfeed.feed.like", "3x", "c", {}) === "none");
check("a bad DID or key is dropped", put("nope", pf.POPFEED_NOTE, "3n", "c", ep({ text: "x" })) === "none" && put(A, pf.POPFEED_NOTE, "..", "c", ep({ text: "x" })) === "none");
process.env.TVLOG_HIDDEN_DIDS = H;
check("a hidden account is dropped at ingest", put(H, pf.POPFEED_NOTE, "3h1", "c", ep({ text: "x" })) === "none");
delete process.env.TVLOG_HIDDEN_DIDS;
put(H, pf.POPFEED_NOTE, "3h1", "c", ep({ text: "x" }));
process.env.TVLOG_HIDDEN_DIDS = H;
check("and purged when it is added to the list", ingest.purgeHidden(st) === 1 && st.popfeedNote(H, "3h1") === null);
delete process.env.TVLOG_HIDDEN_DIDS;
process.env.TVLOG_POPFEED = "off";
check("TVLOG_POPFEED=off ingests nothing", put(A, pf.POPFEED_NOTE, "3n0", "c", ep({ text: "x" })) === "none" && st.popfeedNote(A, "3n0") === null);
delete process.env.TVLOG_POPFEED;

// --- the Notes section ---------------------------------------------------------------
console.log("notes section");
const show = (extra: Record<string, unknown>) => ({ creativeWorkType: "tv_show", identifiers: { tmdbId: "1396" }, createdAt: "2026-12-01T10:00:00.000Z", ...extra });
const season = (extra: Record<string, unknown>) => ({
  creativeWorkType: "tv_season",
  identifiers: { tmdbId: "3572", tmdbTvSeriesId: "1396", seasonNumber: 1 },
  createdAt: "2026-12-02T10:00:00.000Z",
  ...extra,
});
put(A, pf.POPFEED_REVIEW, "3s1", "c", show({ text: "on the show", rating: 8 }));
put(A, pf.POPFEED_REVIEW, "3s2", "c", season({ text: "on season 1", rating: 7 }));
put(B, pf.POPFEED_REVIEW, "3e1", "c", ep({ text: "spoilery", containsSpoilers: true, rating: 9, logUri: `at://${B}/${pf.POPFEED_LOG}/3l1`, createdAt: "2019-01-01T00:00:00.000Z" }));
put(B, pf.POPFEED_LOG, "3l1", "c", ep({ experiencedOn: "2026-12-24" }));
put(V, pf.POPFEED_NOTE, "3v1", "c", ep({ text: "mine" }));
const here = (w: { tmdbId: number; season?: number; episode?: number }, aud: "all" | "following" = "all") => st.popfeedNotesHere(V, w, 20, aud).map((n) => n.rkey);
check("show page: every level, never the viewer's own", JSON.stringify(here({ tmdbId: 1396 })) === JSON.stringify(["3e1", "3s2", "3s1"]), here({ tmdbId: 1396 }));
check("season page: the season and its episodes", JSON.stringify(here({ tmdbId: 1396, season: 1 })) === JSON.stringify(["3e1", "3s2"]));
check("episode page: that episode", JSON.stringify(here({ tmdbId: 1396, season: 1, episode: 4 })) === JSON.stringify(["3e1"]));
check("another show: none", here({ tmdbId: 1 }).length === 0);
const e1 = st.popfeedNote(B, "3e1");
check("a review with a linked log is dated by its day (not its backdated createdAt)", e1?.dayPrecision === true && e1.atMs === Date.UTC(2026, 11, 24, 12));
check("without one, by createdAt", st.popfeedNote(A, "3s1")?.dayPrecision === false && st.popfeedNote(A, "3s1")?.atMs === Date.parse("2026-12-01T10:00:00.000Z"));
check("Following: nobody followed, none", here({ tmdbId: 1396 }, "following").length === 0);
st.setTvlogRowFollows(V, [B]);
check("Following: the followed author's only", JSON.stringify(here({ tmdbId: 1396 }, "following")) === JSON.stringify(["3e1"]));
check("the viewer's own (You)", JSON.stringify(st.popfeedNotesBy(V, { tmdbId: 1396, season: 1, episode: 4 }).map((n) => n.rkey)) === JSON.stringify(["3v1"]));

(globalThis as Record<string, unknown>).__tvlogFakeStore = st;
const nh = await import("../src/lib/notesHere.ts");
const rows = await nh.publicNotesHere(V, { tmdbId: 1396 }, "all");
const spoil = rows.find((r) => r.rkey === "3e1");
check("a spoiler is flagged, its text shown like any note's", spoil?.spoiler === true && spoil.text === "spoilery", spoil);
check("dated to the day of its log", spoil?.atPrecision === "day");
check("on the show page: a season note says which season, a show note nothing", rows.find((r) => r.rkey === "3s2")?.label === "Season 1" && rows.find((r) => r.rkey === "3s1")?.label === undefined);
check("rendered as tvlog notes: the author's identity, public, the note page key", rows.every((r) => r.home === "public" && r.key === `${r.author}/${r.rkey}` && typeof r.name === "string"));
const mine = await nh.ownNotesHere(V, { tmdbId: 1396, season: 1, episode: 4 }, Promise.resolve([]));
check("You: the viewer's own Popfeed note, text shown", mine.length === 1 && mine[0].text === "mine");
process.env.TVLOG_HIDDEN_DIDS = B;
check("a hidden author is filtered at read too", !(await nh.publicNotesHere(V, { tmdbId: 1396 }, "all")).some((r) => r.author === B));
delete process.env.TVLOG_HIDDEN_DIDS;
process.env.TVLOG_POPFEED = "off";
check("TVLOG_POPFEED=off: none shown", (await nh.publicNotesHere(V, { tmdbId: 1396 }, "all")).length === 0 && (await nh.ownNotesHere(V, { tmdbId: 1396 }, Promise.resolve([]))).length === 0);
delete process.env.TVLOG_POPFEED;

// --- History ---------------------------------------------------------------------------
console.log("history");
const hs = openStore(":memory:");
const P = "did:plc:pppppppppppppppppppppppp";
const epLog = (s: number, e: number, day: string) => ({
  creativeWorkType: "tv_episode",
  identifiers: { tmdbId: "99", tmdbTvSeriesId: "1396", seasonNumber: s, episodeNumber: e },
  experiencedOn: day,
});
ingest.applyPopfeedRecord(hs, P, pf.POPFEED_LOG, "3p1", "c", epLog(1, 1, "2026-12-20"), NOW);
ingest.applyPopfeedRecord(hs, P, pf.POPFEED_LOG, "3p2", "c", epLog(1, 2, "2026-12-21"), NOW);
ingest.applyPopfeedRecord(hs, P, pf.POPFEED_LOG, "3p3", "c", epLog(1, 3, "2026-12-22"), NOW);
ingest.applyPopfeedRecord(hs, P, pf.POPFEED_LOG, "3ps", "c", { creativeWorkType: "tv_season", identifiers: { tmdbTvSeriesId: "1396", seasonNumber: 2 }, experiencedOn: "2026-12-23" }, NOW);
// tvlog's own log of S1E2, the same evening in Pacific time (next day in UTC), and S1E3 a week later.
const tv = (rkey: string, s: number, e: number, at: string) =>
  hs.applyUpsert(P, "at.stim.tv.log", rkey, `cid-${rkey}`, "repo", { $type: "at.stim.tv.log", tmdbId: "1396", mediaType: "tv", season: s, episode: e, watchedAt: at, createdAt: at });
tv("3t2", 1, 2, "2026-12-22T05:30:00.000Z");
tv("3t3", 1, 3, "2026-12-29T20:00:00.000Z");
const plain = hs.watchRecordsPage(P, { limit: 50 }).records.map((r) => r.rkey);
check("without the merge, tvlog's own diary only", JSON.stringify(plain) === JSON.stringify(["3t3", "3t2"]));
const merged = withPopfeedHistory(hs, P);
const page = merged.watchRecordsPage(P, { limit: 50 }).records;
check(
  "History: Popfeed episode logs merged in watch order; a same-day tvlog log wins; season logs left out",
  JSON.stringify(page.map((r) => r.rkey)) === JSON.stringify(["3t3", "3p3", "3t2", "3p1"]),
  page.map((r) => r.rkey),
);
const p3 = page.find((r) => r.rkey === "3p3");
check("a merged row: no stored record (cid \"\"), its Popfeed type, day precision", p3?.cid === "" && p3.value.$type === pf.POPFEED_LOG && p3.value.watchedAtPrecision === "day");
check("search facts merged the same way", merged.episodeWatchFacts(P).length === 4 && hs.episodeWatchFacts(P).length === 2);
check("Shows / Seasons views see the merged first watches", merged.firstEpisodeWatches(P, ["1396"]).length === 3);
check("someone else's reads are untouched", merged.watchRecordsPage(V, { limit: 5 }).records.length === 0);
check("keyset paging over the merge", (() => {
  const a = merged.watchRecordsPage(P, { limit: 2 });
  const b = merged.watchRecordsPage(P, { limit: 2, cursor: a.cursor });
  return JSON.stringify([...a.records, ...b.records].map((r) => r.rkey)) === JSON.stringify(["3t3", "3p3", "3t2", "3p1"]) && b.cursor === null;
})());
process.env.TVLOG_POPFEED = "off";
check("TVLOG_POPFEED=off: History is tvlog's own", withPopfeedHistory(hs, P).watchRecordsPage(P, { limit: 50 }).records.length === 2);
delete process.env.TVLOG_POPFEED;
const day = (d: number) => Date.UTC(2026, 11, d, 12);
check("five day-only logs on one day: no pace, no binge (plausibleSpan null)", plausibleSpan([day(20), day(20), day(20), day(20), day(20)], 45) === null);
check("day-only logs on separate days time at day resolution", plausibleSpan([day(20), day(21), day(22)], 45) === 2 * 86_400_000);
check("the merge reads each arm's index (did pushed down)", hs.explain(`SELECT * FROM (${(await import("../src/lib/appview/watchesStore.ts")).HISTORY_WATCHES}) WHERE did = ? ORDER BY watched_ms DESC LIMIT 5`, P).some((d) => /^SEARCH p USING/.test(d)));

// --- a Popfeed-only author's profile and History -------------------------------------------
console.log("profile and history from ratings and notes");
{
  globalThis.fetch = (async () => {
    throw new Error("offline");
  }) as typeof fetch;
  const ps = openStore(":memory:");
  (globalThis as Record<string, unknown>).__tvlogFakeStore = ps;
  const Q = "did:plc:qqqqqqqqqqqqqqqqqqqqqqqq";
  const E = "did:plc:eeeeeeeeeeeeeeeeeeeeeeee";
  const R = "did:plc:rrrrrrrrrrrrrrrrrrrrrrrr";
  const ap = (did: string, c: string, rkey: string, v: unknown) => ingest.applyPopfeedRecord(ps, did, c, rkey, "c", v, NOW);
  const at = (d: string) => ({ createdAt: `${d}T10:00:00.000Z` });
  // Q: a show review (bare), a season review with text, an episode note, and dated logs.
  ap(Q, pf.POPFEED_REVIEW, "3q1", { ...show({ rating: 8 }), ...at("2026-11-01") });
  ap(Q, pf.POPFEED_REVIEW, "3q2", { ...season({ text: "season-level", rating: 7 }), ...at("2026-11-02") });
  ap(Q, pf.POPFEED_NOTE, "3q3", { ...ep({ text: "episode-level" }), ...at("2026-11-03") });
  ap(Q, pf.POPFEED_LOG, "3ql1", epLog(1, 1, "2026-12-20"));
  ap(Q, pf.POPFEED_LOG, "3ql2", { creativeWorkType: "tv_season", identifiers: { tmdbTvSeriesId: "1396", seasonNumber: 2 }, experiencedOn: "2026-12-22" });
  ap(Q, pf.POPFEED_LOG, "3ql3", { creativeWorkType: "tv_show", identifiers: { tmdbId: "4556" }, experiencedOn: "2026-12-23" });
  // R: ratings only, one years old, and a review whose linked log is indexed.
  ap(R, pf.POPFEED_REVIEW, "3r1", { creativeWorkType: "tv_show", identifiers: { tmdbId: "66732" }, rating: 9, ...at("2015-06-01") });
  ap(R, pf.POPFEED_REVIEW, "3r2", { ...ep({ rating: 6, logUri: `at://${R}/${pf.POPFEED_LOG}/3rl` }), ...at("2026-12-01") });
  ap(R, pf.POPFEED_LOG, "3rl", epLog(1, 4, "2026-11-28"));
  ap(R, pf.POPFEED_REVIEW, "3r3", { creativeWorkType: "tv_season", identifiers: { tmdbTvSeriesId: "1399", seasonNumber: 1 }, rating: 0, ...at("2020-01-02") });
  ap(R, pf.POPFEED_NOTE, "3r4", { creativeWorkType: "tv_season", identifiers: { tmdbTvSeriesId: "1399", seasonNumber: 1 }, text: "again", ...at("2021-01-02") });

  const person = await import("../src/lib/social/person.ts");
  const cards = (did: string) => person.popfeedRecent(did).keys.map((k) => `${k.tmdbId}:${k.show ? "show" : k.season}`);
  check(
    "Recently watched: logs and what they rated or wrote about, newest first (season, season, show cards)",
    JSON.stringify(cards(Q)) === JSON.stringify(["4556:show", "1396:2", "1396:1"]) && person.popfeedRecent(Q).history,
    cards(Q),
  );
  check("a ratings-only author has cards (a show card, a season card) and a History", JSON.stringify(cards(R)) === JSON.stringify(["1396:1", "1399:1", "66732:show"]) && person.popfeedRecent(R).history, cards(R));
  check("someone with nothing: no cards, no History", cards(E).length === 0 && !person.popfeedRecent(E).history);
  check(
    "tvlog's own cards merge with them, each once, newest first",
    JSON.stringify(person.mergeRecent([{ tmdbId: 1396, season: 1, watchedAt: "2026-12-27T00:00:00.000Z" }], person.popfeedRecent(Q).keys).map((k) => `${k.tmdbId}:${k.show ? "show" : k.season}`)) ===
      JSON.stringify(["1396:1", "4556:show", "1396:2"]),
  );
  const readers = await import("../src/lib/appview/readers.ts");
  check("their History opens from the index; not for someone without", readers.publicHistoryStore(R) === ps && readers.publicHistoryStore(E) === null);
  const m = withPopfeedHistory(ps, R);
  const eps = m.watchRecordsPage(R, { limit: 50 }).records;
  check("Episodes: real episode-level rows only; a review whose log is indexed appears once (the log)", eps.length === 1 && eps[0].rkey === "3rl", eps.map((r) => r.rkey));
  const shows = m.showsByLastEpisodeWatch(R, { limit: 50 }).map((r) => r.tmdbId);
  check("Shows: a show rated, a season rated, an episode logged", JSON.stringify(shows) === JSON.stringify([1396, 1399, 66732]), shows);
  const seasons = m.seasonsByLastEpisodeWatch(R, { limit: 50 }).map((r) => `${r.tmdbId}:${r.season}`);
  check("Seasons: seasons only (the show rating isn't one); a season rated and noted is one row", JSON.stringify(seasons) === JSON.stringify(["1396:1", "1399:1"]), seasons);
  const old = m.showsByLastEpisodeWatch(R, { limit: 50 }).find((r) => r.tmdbId === 66732);
  check("a years-old rating is dated by its createdAt's day", old?.lastAt === "2015-06-01T12:00:00.000Z" && old.lastPrecision === "day");
  const qShows = withPopfeedHistory(ps, Q).showsByLastEpisodeWatch(Q, { limit: 50 }).map((r) => r.tmdbId);
  check("a rated show the author also logged is one row", JSON.stringify(qShows) === JSON.stringify([4556, 1396]), qShows);
  check("stats count only real episode logs: no inferred rows in first watches or search facts", m.firstEpisodeWatches(R, ["1396", "1399", "66732"]).length === 1 && m.episodeWatchFacts(R).length === 1);
  const sstats = (await import("../src/lib/showStats.ts"));
  check("a row with nothing counted reads \"Watched\", no binge, no pace", (() => {
    const st0 = sstats.showStats([], { aired: 10, runtime: 45 } as never);
    return sstats.countLabel(st0) === "Watched" && st0.bingeLevel === 0 && st0.paceMs === null;
  })());
  check("their Popfeed show/season ratings are History's stars (0 is none)", (() => {
    const r = readers.ratingValuesFor(R);
    return r.get("66732") === 9 && !r.has("1399-s1");
  })());
  check("a bare rating is no note (notes stay text only)", ps.popfeedNotesBy(R).map((n) => n.rkey).join() === "3r4");
  const own = await import("../src/lib/ownNotes.ts");
  const oc = own.popfeedCandidates(Q);
  check(
    "the owner's notes list (/profile/notes, their profile's Notes row) takes their Popfeed notes at every level: episode as tvlog's, season and show labelled",
    oc.length === 2 && oc.some((c) => c.level?.season === 1) && oc.some((c) => !c.level && c.watch.episode === 4) && oc.every((c) => c.popfeed && c.home === "public"),
    oc,
  );
  const pa = await import("../src/lib/popfeedAuthorNotes.ts");
  const ac = pa.popfeedAuthorCandidates(Q);
  check("anyone's profile Notes (authorNotes): their Popfeed notes with text, public, every level", ac.length === 2 && ac.every((c) => c.home === "public" && c.popfeed) && ac.some((c) => c.level?.season === 1));
  const ents = await pa.popfeedEntries(Q, ac, (s2, e2) => `S${s2}E${e2}`);
  check("list entries: the season labelled, the episode by its line, text shown", [...ents.values()].some((e) => e.episodeLine === "Season 1") && [...ents.values()].some((e) => e.episodeLine === "S1E4") && [...ents.values()].every((e) => !!e.note));
  ap(Q, pf.POPFEED_NOTE, "3qs", { ...ep({ text: "flagged", containsSpoilers: true }), ...at("2026-11-04") });
  const ents2 = await pa.popfeedEntries(Q, pa.popfeedAuthorCandidates(Q), (s2, e2) => `S${s2}E${e2}`);
  check("a spoiler: flagged, its text shown", ents2.get("3qs")?.spoiler === true && ents2.get("3qs")?.note === "flagged");
  check("a ratings-only author has no notes rows", pa.popfeedAuthorCandidates(R).length === 1 && pa.popfeedAuthorCandidates(E).length === 0);
  process.env.TVLOG_HIDDEN_DIDS = R;
  check("a hidden author: no cards, no History, no stars, no notes", pa.popfeedAuthorCandidates(R).length === 0 && cards(R).length === 0 && readers.publicHistoryStore(R) === null && !readers.ratingValuesFor(R).has("66732"));
  delete process.env.TVLOG_HIDDEN_DIDS;
  process.env.TVLOG_POPFEED = "off";
  check("TVLOG_POPFEED=off: none of it", cards(R).length === 0 && readers.publicHistoryStore(R) === null && withPopfeedHistory(ps, R).showsByLastEpisodeWatch(R, { limit: 9 }).length === 0);
  delete process.env.TVLOG_POPFEED;
  (globalThis as Record<string, unknown>).__tvlogFakeStore = st;
}

// --- backfill ---------------------------------------------------------------------------
console.log("backfill");
const bs = openStore(":memory:");
const repos: Record<string, string[]> = {
  [pf.POPFEED_REVIEW]: [A, B],
  [pf.POPFEED_NOTE]: [B],
  [pf.POPFEED_LOG]: [A, "did:plc:cccccccccccccccccccccccc"],
};
const recs: Record<string, { uri: string; cid: string; value: unknown }[]> = {
  [`${A} ${pf.POPFEED_REVIEW}`]: [
    { uri: `at://${A}/${pf.POPFEED_REVIEW}/3a1`, cid: "c", value: ep({ text: "a", rating: 6 }) },
    { uri: `at://${A}/${pf.POPFEED_REVIEW}/3a2`, cid: "c", value: { creativeWorkType: "movie", identifiers: { tmdbId: "603" }, text: "m", rating: 6 } },
  ],
  [`${A} ${pf.POPFEED_LOG}`]: [{ uri: `at://${A}/${pf.POPFEED_LOG}/3al`, cid: "c", value: ep({ experiencedOn: "2026-12-10" }) }],
  [`${B} ${pf.POPFEED_REVIEW}`]: [{ uri: `at://${B}/${pf.POPFEED_REVIEW}/3b1`, cid: "c", value: ep({ text: "b" }) }],
  [`${B} ${pf.POPFEED_NOTE}`]: [
    { uri: `at://${B}/${pf.POPFEED_NOTE}/3b2`, cid: "c", value: ep({ text: "b2" }) },
    { uri: `at://${A}/${pf.POPFEED_NOTE}/3zz`, cid: "c", value: ep({ text: "not B's" }) },
  ],
};
let listCalls = 0;
const deps = {
  store: bs,
  async listRepos(c: string) {
    return { dids: repos[c] ?? [] };
  },
  async listRecords(did: string, c: string) {
    listCalls++;
    if (did === "did:plc:cccccccccccccccccccccccc") throw new Error("down");
    return { records: recs[`${did} ${c}`] ?? [], extra: 0 };
  },
  sleep: async () => {},
};
const first = await runPopfeedBackfill(deps, { maxRepos: 1, pauseMs: 0, concurrency: 1 });
check("discovery merges the collections (3 repos), stops at --max", first.repos === 3 && !first.complete && first.reposDone === 1);
const second = await runPopfeedBackfill(deps, { pauseMs: 0 });
check("resumes where it stopped and finishes; a failing repo is counted", second.complete && second.reposDone === 2 && second.reposFailed === 1, second);
check("kept: TV notes with text and TV logs only, a record of another repo ignored", bs.popfeedCounts().notes === 3 && bs.popfeedCounts().logs === 1 && bs.popfeedNote(A, "3zz") === null);
check("a finished walk's status", backfillStatus(bs)?.complete === true);
recs[`${A} ${pf.POPFEED_REVIEW}`] = [];
const again = await runPopfeedBackfill(deps, { pauseMs: 0, restart: true });
check("a re-run removes rows for records the repo no longer has", again.complete && bs.popfeedNote(A, "3a1") === null && bs.popfeedCounts().notes === 2);
{
  let txs = 0;
  const bs2 = openStore(":memory:");
  const wrapped = Object.assign(Object.create(bs2), { popfeedTx: <T,>(fn: () => T): T => { txs++; return bs2.popfeedTx(fn); } });
  const signal = { aborted: false };
  const stopDeps = { ...deps, store: wrapped, async listRecords(did: string, c: string) { signal.aborted = true; return deps.listRecords(did, c); } };
  const stopped = await runPopfeedBackfill(stopDeps, { pauseMs: 0, concurrency: 1, signal });
  check("stoppable: a stop keeps its place (not complete, nothing marked done)", !stopped.complete && stopped.reposDone === 0);
  const resumed = await runPopfeedBackfill({ ...deps, store: wrapped }, { pauseMs: 0 });
  check("resumes after a stop and finishes; each page in its own transaction", resumed.complete && txs >= 4, { txs });
}
check("requests counted", again.requests >= 3 + 4 && listCalls > 0);

console.log(failures === 0 ? "\nall ok" : `\n${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
