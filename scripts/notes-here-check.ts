/**
 * Offline checks for the Notes section's Friends | You and "Watched by" on
 * show / season / episode pages (src/lib/appview/peopleHereStore.ts,
 * src/lib/notesHere.ts, src/components/NotesTabs.tsx), on a temp SQLite:
 *  - public notes, All (everyone) and Following (the viewer's tvlog
 *    follows, as Activity and Watched by); never a diary kept in a space;
 *    the public diary of an account indexed here, else its network_logs;
 *    scoped to the show, season, episode; the viewer's own never; read
 *    along the v16 indexes;
 *  - Watched by: the people the viewer follows on tvlog (the Activity row's
 *    `follows`), one per person, any episode of a show, newest first, with
 *    the total; their public note on an episode;
 *  - the preview: three, newest first, one per person;
 *  - the section: the control only when both sides have notes, Friends first
 *    when friends have any; "All notes" to /show/<id>/notes.
 * Run: node scripts/notes-here-check.ts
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
const { openStore } = await import("../src/lib/appview/store.ts");
const { WATCH } = await import("../src/lib/appview/derive.ts");
const { previewRows, mergeNotes } = await import("../src/lib/notesHereCore.ts");
const { notesHref } = await import("../src/lib/routes.ts");

const V = "did:plc:vvvvvvvvvvvvvvvvvvvvvvvv";
const M = "did:plc:mmmmmmmmmmmmmmmmmmmmmmmm"; // indexed here, public diary
const S = "did:plc:ssssssssssssssssssssssss"; // mutual, diary in a space (private)
const N = "did:plc:nnnnnnnnnnnnnnnnnnnnnnnn"; // mutual, not indexed: network_logs only
const F = "did:plc:ffffffffffffffffffffffff"; // viewer follows, not back
const B = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb"; // follows the viewer, not back
const s = openStore(":memory:");
const now = Date.now();

const { FOLLOW_COLLECTION, buildFollowRecord, followRkey } = await import("../src/lib/follows.ts");
// An indexed account's follow is its own record; anyone else's comes from the network feed.
const indexed = new Set<string>();
const follow = (a: string, b: string, k: string) =>
  indexed.has(a)
    ? s.applyUpsert(a, FOLLOW_COLLECTION, followRkey(b), `bafy-${k}`, "repo", buildFollowRecord(b, new Date(now)))
    : s.networkFollowApply(a, k, b, 1);
const rec = (ep: number, note: string | undefined, season = 1, tmdbId = "100", ago = ep) => ({
  tmdbId, mediaType: "tv", season, episode: ep, watchedAt: new Date(now - ago * 3600_000).toISOString(), note, createdAt: new Date(now - ago * 3600_000).toISOString(),
});
for (const [did, routing] of [[M, "public"], [S, "space"], [F, "public"], [B, "public"], [V, "public"]] as const) {
  indexed.add(did);
  s.upsertAccount({ did, handle: null, pds: null, routing, diarySpace: routing === "space" ? "ats://x" : null, watchlistSpace: null });
}
for (const x of [M, S, N]) {
  follow(V, x, `v-${x}`);
  follow(x, V, `${x}-v`);
}
follow(V, F, "v-f");
follow(B, V, "b-v");
s.applyUpsert(M, WATCH, "m1", "c", "repo", rec(1, "Mutual public note S1E1."));
s.applyUpsert(M, WATCH, "m2", "c", "repo", rec(2, "Mutual public note S1E2."));
s.applyUpsert(M, WATCH, "m3", "c", "repo", rec(1, "Mutual S2E1.", 2));
s.applyUpsert(M, WATCH, "m4", "c", "repo", rec(1, undefined, 1, "200"));
s.applyUpsert(S, WATCH, "s1", "c", "space", rec(1, "Private diary note: never shown."));
s.applyUpsert(F, WATCH, "f1", "c", "repo", rec(3, "One-way followed note: not a friend's."));
s.applyUpsert(B, WATCH, "b1", "c", "repo", rec(3, "A fan's note: not a friend's."));
s.applyUpsert(V, WATCH, "v1", "c", "repo", rec(1, "The viewer's own."));
for (const d of [M, S, F, B, V]) s.commitStage(d, [], new Set(), { pages: 1, ms: 1, at: now });
s.networkUpsert(N, { rkey: "n1", note: "Network mutual note.", tmdbId: 100, season: 1, episode: 4, watchedMs: now - 30 * 60_000, watchedAtPrecision: null, createdMs: now - 30 * 60_000 }, now, 30);
s.networkUpsert(M, { rkey: "m1", note: "Mutual public note S1E1.", tmdbId: 100, season: 1, episode: 1, watchedMs: now - 3600_000, watchedAtPrecision: null, createdMs: now - 3600_000 }, now, 30);

s.setTvlogRowFollows(V, [M, S, N, F]);
const all = s.publicNotesHere(V, { tmdbId: 100 }, 50, "all");
check("All: everyone's public notes, newest first (index + network_logs, no duplicates): followed, mutual, a fan", all.map((r) => r.rkey).join() === "n1,m1,m3,m2,b1,f1", all.map((r) => r.rkey));
check("never a space diary or the viewer's own", !all.some((r) => ["s1", "v1"].includes(r.rkey)));
const fol = s.publicNotesHere(V, { tmdbId: 100 }, 50, "following");
check("Following: the people the viewer follows (Activity's follows: one-way counts), not someone who only follows the viewer", fol.map((r) => r.rkey).join() === "n1,m1,m3,m2,f1", fol.map((r) => r.rkey));
check("signed out (no viewer): All has everyone, nobody excluded", s.publicNotesHere(null, { tmdbId: 100 }, 50, "all").map((r) => r.rkey).includes("v1"));
check("season scope", s.publicNotesHere(V, { tmdbId: 100, season: 2 }, 50, "all").map((r) => r.rkey).join() === "m3");
check("episode scope", s.publicNotesHere(V, { tmdbId: 100, season: 1, episode: 2 }, 50, "all").map((r) => r.rkey).join() === "m2");
check("the limit keeps the newest", s.publicNotesHere(V, { tmdbId: 100 }, 2, "all").map((r) => r.rkey).join() === "n1,m1");
check("a log without a note is no note", s.publicNotesHere(V, { tmdbId: 200 }, 50, "all").length === 0);
check("the preview reads go along the new indexes", s.explain(`SELECT w.rkey FROM watches w WHERE w.has_note = 1 AND w.tmdb_id = ? ORDER BY w.watched_ms DESC LIMIT 12`, "100").some((l) => /watches_notes_by_show/.test(l)) && s.explain(`SELECT w.rkey FROM watches w WHERE w.has_note = 1 AND w.tmdb_id = ? AND w.season = ? AND w.episode = ? ORDER BY w.watched_ms DESC LIMIT 12`, "100", 1, 2).some((l) => /watches_notes_by_episode/.test(l)));


const w = s.watchersHere(V, { tmdbId: 100 }, 50);
check("watched by: the viewer's follows (Activity's rule), one row each, newest first; not a space diary", w.rows.map((r) => r.did).join() === [N, M, F].join() && w.total === 3, w);
check("a show counts any episode (M: 3 logs of it)", w.rows.find((r) => r.did === M)?.logs === 3);
const we = s.watchersHere(V, { tmdbId: 100, season: 1, episode: 2 }, 50);
check("an episode: who logged it, with their public note", we.rows.length === 1 && we.rows[0].did === M && we.rows[0].noteRkey === "m2", we);
check("nobody: empty", s.watchersHere(V, { tmdbId: 999 }, 50).total === 0);
check("limit keeps the total", s.watchersHere(V, { tmdbId: 100 }, 1).rows.length === 1 && s.watchersHere(V, { tmdbId: 100 }, 1).total === 3);
s.close();

const note = (author: string, at: string) => ({ key: `${author}/${at}`, author, rkey: at, text: "x", at, home: "public" as const });
const prev = previewRows([note("a", "5"), note("a", "4"), note("b", "3"), note("c", "2"), note("d", "1")]);
check("preview: three, newest first, one per person", prev.map((n) => n.author).join() === "a,b,c");
const thin = previewRows([note("a", "5"), note("a", "4"), note("b", "3"), note("a", "2")]);
check("preview: fewer people than rows: their next notes fill it, newest first", thin.map((n) => n.key).join() === "a/5,a/4,b/3", thin.map((n) => n.key));
check("Following merges its two halves, each note once, newest first", mergeNotes([note("a", "3"), note("b", "1")], [note("c", "2"), note("a", "3")]).map((n) => n.key).join() === "a/3,c/2,b/1");
check("notesHref", notesHref(1, { season: 2, episode: 3, who: "you" }) === "/show/1/notes?season=2&episode=3&who=you" && notesHref(1) === "/show/1/notes");

const tabs = src("src/components/NotesTabs.tsx");
check("section: all three segments always (a quiet line for an empty tab), none when no tab has a note; Following, else All, else You first", /<TabsControl tab=\{tab\} onChoose=\{setTab\} panelId=\{panelId\} \/>/.test(tabs) && /\{EMPTY_LINE\[tab\]\}/.test(tabs) && /if \(all\.length === 0 && following\.length === 0 && you\.length === 0\) return grantLine;/.test(tabs) && /useState<NotesTab>\(following\.length > 0 \? "following" : all\.length > 0 \? "all" : "you"\)/.test(tabs));
const seg = src("src/components/ui/SegmentedControl.tsx");
check("shared segmented control: tablist / tab semantics, arrow keys, full width, 44px, 15px semibold, pressed state", /role="tablist"/.test(seg) && /role: "tab" as const/.test(seg) && /"aria-selected": s\.value === value/.test(seg) && /e\.key === "ArrowRight"/.test(seg) && /h-11 min-w-0 flex-1 basis-0/.test(seg) && /relative h-7 min-w-14 flex-none before:absolute before:inset-x-0 before:-inset-y-2/.test(seg) && /compact \? `\$\{dense \? "px-3" : "px-4"\} text-sm` : "px-2 text-\[15px\]"/.test(seg) && /size="compact"/.test(tabs) && /active:bg-white\/\[0\.08\]/.test(seg));
check("segmented control: one white block slides (and resizes) under the selected segment, 200ms, none on first render or with reduced motion; ResizeObserver keeps it placed; the chosen segment paints its own block until measured", /data-segment-indicator/.test(seg) && /transition-\[transform,width\] duration-200 ease-out motion-reduce:transition-none/.test(seg) && /new ResizeObserver\(measure\)/.test(seg) && /const \[animate, setAnimate\] = useState\(false\)/.test(seg) && /\$\{box \? "" : "bg-white"\} text-black/.test(seg) && /transition-colors duration-200 ease-out motion-reduce:transition-none/.test(seg));
{
  const sn = src("src/components/ShowNotes.tsx");
  check("All holds the viewer's own notes too (every home), headed by their name, marked own", /const allWithMine = mergeNotes\(all, await ownAsAuthor\(viewer, mine\)\);/.test(sn) && /all=\{allWithMine\}/.test(sn) && /mine\.map\(\(m\) => \(\{ \.\.\.m, name, avatar: p\?\.avatar \?\? null, own: true \}\)\)/.test(src("src/lib/notesHere.ts")) && /mergeNotes\(others, await ownAsAuthor\(agent\.did, mine\)\)/.test(src("src/app/show/[tmdbId]/notes/page.tsx")));
  check("a non-public own note in All says where it is kept; other people's rows never do", /\{it\.own && it\.home !== "public" && \(/.test(tabs) && /it\.home === "friends" \? "Friends" : "Private"/.test(tabs));
}
{
  const sn = src("src/components/ShowNotes.tsx");
  check("Watched by is held back by one switch: off, the component renders nothing and reads nothing; the pages render it only when on", /export const WATCHED_BY_ENABLED = (false|true);/.test(src("src/lib/notesHere.ts")) && /if \(!WATCHED_BY_ENABLED\) return null;\s*try \{\s*const viewer/.test(sn) && ["src/app/show/[tmdbId]/page.tsx", "src/app/show/[tmdbId]/season/[season]/page.tsx", "src/app/show/[tmdbId]/season/[season]/episode/[episode]/page.tsx"].every((f) => /WATCHED_BY_ENABLED && \(/.test(src(f))));
  const wbl = src("src/components/WatchedByLine.tsx");
  check("the Watched by sheet swipes down to close like the other sheets (the shared hook; list at its top)", /useSheetDismissDrag\(\{ panelRef, scrollRef: listRef, headerRef, onClose \}\)/.test(wbl) && /panelProps=\{dismissDrag\}/.test(wbl) && /<SheetHandle \/>/.test(wbl));
  const wbl2 = src("src/components/WatchedByLine.tsx");
  check("Watched by rows: their heart and their rating of this subject, quiet at the right (one star and the value)", /data-watcher-marks/.test(wbl2) && /p\.favorite && \(/.test(wbl2) && /starsLabel\(p\.rating\)/.test(wbl2));
  const nh = src("src/lib/notesHere.ts");
  check("...read with the list: two index queries for all of them, this subject's key only", /st\.ratingsOfSubject\(dids, key\)/.test(nh) && /st\.favoritedBy\(dids, key, favoriteKind\(subject\)\)/.test(nh));
  // Trial placement (watched-by-trial): show and season pages put the stack at the right end of the heart + rating row.
  check("trial: the stack sits at the right end of the heart + rating row", ["src/app/show/[tmdbId]/page.tsx", "src/app/show/[tmdbId]/season/[season]/page.tsx"].every((f) => /(<RatingButton|\{heartAndRating\})[\s\S]{0,600}WATCHED_BY_ENABLED && \(\s*<div className="-my-2\.5 ml-auto flex">\s*<Suspense fallback=\{null\}>\s*<WatchedBy/.test(src(f))));
}
check("public rows render at once; friends-only notes join from a promise in their own Suspense", /<Suspense fallback=\{view\(null\)\}>\s*<WithExtra extra=\{extra\}/.test(tabs) && /render\(use\(extra\)\)/.test(tabs));
check("preview rows use the three-line clamp", /<HereRow key=\{it\.key\} it=\{it\} short \/>/.test(tabs) && /\.note-clamp\.note-clamp-3 \{\s*-webkit-line-clamp: 3;/.test(src("src/app/globals.css")));
const here = src("src/lib/notesHere.ts");
check("friends-only notes stay on their own path (viewer's credential; text never stored)", /friendNotesForPage\(\{/.test(here) && !/setFriendNote|INSERT/.test(here));
check("the page section never waits on friends-only notes", /const extra = \(async \(\) => \{/.test(src("src/components/ShowNotes.tsx")) && !/await extra/.test(src("src/components/ShowNotes.tsx")));
check("metrics carry counts only", !/count\([^)]*(did|text|note\b|name)/.test(here.replace(/count\("notesHere\.[a-zA-Z]+"(, [a-z.]+)?\)/g, "")));

{
  // The two index queries behind the marks: own subject only, no inheritance.
  const m = openStore(":memory:");
  const A = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", B = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb", C = "did:plc:cccccccccccccccccccccccc";
  m.applyUpsert(A, "at.stim.tv.rating", "94605-s1", "c1", "repo", { tmdbId: "94605", season: 1, rating: 9, createdAt: "2026-12-01T00:00:00Z" });
  m.applyUpsert(B, "at.stim.tv.rating", "94605", "c2", "repo", { tmdbId: "94605", rating: 6, createdAt: "2026-12-01T00:00:00Z" });
  m.applyUpsert(A, "at.stim.tv.favoriteSeason", "94605-s1", "c3", "repo", { tmdbId: "94605", season: 1, createdAt: "2026-12-01T00:00:00Z" });
  m.applyUpsert(C, "at.stim.tv.favorite", "94605", "c4", "repo", { tmdbId: "94605", createdAt: "2026-12-01T00:00:00Z" });
  const dids = [A, B, C];
  check("watchers' ratings: the season's own (A), not the show's (B)", JSON.stringify([...m.ratingsOfSubject(dids, "94605-s1")]) === JSON.stringify([[A, 9]]));
  check("...the show's own (B) on the show", JSON.stringify([...m.ratingsOfSubject(dids, "94605")]) === JSON.stringify([[B, 6]]));
  check("watchers' hearts: season (A) vs show (C), by kind", [...m.favoritedBy(dids, "94605-s1", "season")].join() === A && [...m.favoritedBy(dids, "94605", "show")].join() === C);
  check("no one asked: none", m.ratingsOfSubject([], "94605").size === 0 && m.favoritedBy([], "94605", "show").size === 0);
}

console.log(failures === 0 ? "\nall notes-here checks passed" : `\n${failures} notes-here check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
