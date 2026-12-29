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
 *  - a Popfeed-only author's profile: Recently watched from their dated
 *    logs (episode/season logs as season cards, show logs as show cards,
 *    never from a review), their notes at every level, their History only
 *    when they have dated episode logs, nothing for a hidden author;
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
check("a review without text is not a note", pf.derivePopfeedNote(A, pf.POPFEED_REVIEW, ep({ rating: 8, text: "" })) === null);
check("whitespace text is no text", pf.derivePopfeedNote(A, pf.POPFEED_REVIEW, ep({ rating: 8, text: "  \n " })) === null);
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
check("an update that empties the text removes the note", put(A, pf.POPFEED_REVIEW, "3r1", "c3", ep({ text: "", rating: 7 })) === "deleted" && st.popfeedNote(A, "3r1") === null);
put(A, pf.POPFEED_REVIEW, "3r1", "c4", ep({ text: "back", rating: 7 }));
check(
  "a firehose delete removes it",
  ingest.applyPopfeedCommit(st, { did: A, collection: pf.POPFEED_REVIEW, rkey: "3r1", operation: "delete", cid: null, record: null }, NOW) === "deleted" &&
    st.popfeedNote(A, "3r1") === null,
);
check("a bare-rating review stores nothing", put(A, pf.POPFEED_REVIEW, "3r2", "c1", ep({ rating: 9 })) === "none" && st.popfeedCounts().notes === 0);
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

// --- a Popfeed-only author's profile -------------------------------------------------------
console.log("profile");
{
  // No network here: TMDB titles fail fast and rows say what they are on without them.
  globalThis.fetch = (async () => {
    throw new Error("offline");
  }) as typeof fetch;
  const ps = openStore(":memory:");
  (globalThis as Record<string, unknown>).__tvlogFakeStore = ps;
  const Q = "did:plc:qqqqqqqqqqqqqqqqqqqqqqqq";
  const E = "did:plc:eeeeeeeeeeeeeeeeeeeeeeee";
  const ap = (did: string, c: string, rkey: string, v: unknown) => ingest.applyPopfeedRecord(ps, did, c, rkey, "c", v, NOW);
  ap(Q, pf.POPFEED_REVIEW, "3q1", show({ text: "show-level", rating: 8 }));
  ap(Q, pf.POPFEED_REVIEW, "3q2", season({ text: "season-level", rating: 7 }));
  ap(Q, pf.POPFEED_NOTE, "3q3", ep({ text: "episode-level", containsSpoilers: true }));
  ap(Q, pf.POPFEED_LOG, "3ql1", epLog(1, 1, "2026-12-20"));
  ap(Q, pf.POPFEED_LOG, "3ql2", { creativeWorkType: "tv_season", identifiers: { tmdbTvSeriesId: "1396", seasonNumber: 2 }, experiencedOn: "2026-12-22" });
  ap(Q, pf.POPFEED_LOG, "3ql3", { creativeWorkType: "tv_show", identifiers: { tmdbId: "4556" }, experiencedOn: "2026-12-23" });
  const person = await import("../src/lib/social/person.ts");
  const rec = person.popfeedRecent(Q);
  check(
    "Recently watched from their logs: a show card, a season card, the episode's season, newest first",
    JSON.stringify(rec.keys.map((k) => `${k.tmdbId}:${k.show ? "show" : k.season}`)) === JSON.stringify(["4556:show", "1396:2", "1396:1"]) && rec.episodeLogs,
    rec,
  );
  check("their reviews are never watches (no card from a review alone)", person.popfeedRecent(E).keys.length === 0);
  check(
    "tvlog's own cards merge with them, each once, newest first",
    JSON.stringify(person.mergeRecent([{ tmdbId: 1396, season: 1, watchedAt: "2026-12-27T00:00:00.000Z" }], rec.keys).map((k) => `${k.tmdbId}:${k.show ? "show" : k.season}`)) ===
      JSON.stringify(["1396:1", "4556:show", "1396:2"]),
  );
  const notes = await nh.personPopfeedNotes(Q, { limit: 30 });
  check("their notes, every level, newest first; spoiler flagged with its text", notes.total === 3 && notes.items.length === 3 && notes.items.every((n) => n.text !== "") && notes.items.some((n) => n.spoiler === true), notes.items.map((n) => n.label));
  check("labels say what each is on", notes.items.some((n) => /Season 1$/.test(n.label ?? "")) && notes.items.some((n) => /S1 · E4$/.test(n.label ?? "")));
  check("someone with nothing: no notes", (await nh.personPopfeedNotes(E, { limit: 3 })).total === 0);
  const readers = await import("../src/lib/appview/readers.ts");
  check("their History opens from the index (dated episode logs), not for someone without", readers.publicHistoryStore(Q) === ps && readers.publicHistoryStore(E) === null);
  const hist = await readers.publicHistoryPage(ps, Q);
  check("their History lists the dated episode log only (no season/show rows, no review)", hist.entries.length === 1 && hist.entries[0].season === 1 && hist.entries[0].episode === 1, hist.entries.length);
  process.env.TVLOG_HIDDEN_DIDS = Q;
  check("a hidden author's profile shows none of it", person.popfeedRecent(Q).keys.length === 0 && (await nh.personPopfeedNotes(Q, { limit: 3 })).total === 0 && readers.publicHistoryStore(Q) === null);
  delete process.env.TVLOG_HIDDEN_DIDS;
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
check("requests counted", again.requests >= 3 + 4 && listCalls > 0);

console.log(failures === 0 ? "\nall ok" : `\n${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
