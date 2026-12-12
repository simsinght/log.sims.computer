/**
 * Offline checks for the Notes section's Friends | You and "Watched by" on
 * show / season / episode pages (src/lib/appview/peopleHereStore.ts,
 * src/lib/notesHere.ts, src/components/NotesTabs.tsx), on a temp SQLite:
 *  - Friends' public notes: current mutuals only (a one-way follow, either
 *    way, is not enough); never a diary kept in a space; the public diary of
 *    an account indexed here, else its network_logs; scoped to the show,
 *    season, episode; the viewer's own never;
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
const { previewRows } = await import("../src/lib/notesHere.ts");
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

const show = s.mutualPublicNotes(V, { tmdbId: 100 }, 50);
check("show: mutuals' public notes, newest first (index + network_logs, no duplicates)", show.map((r) => r.rkey).join() === "n1,m1,m3,m2", show.map((r) => r.rkey));
check("never a space diary, a one-way follow (either way) or the viewer's own", !show.some((r) => ["s1", "f1", "b1", "v1"].includes(r.rkey)));
check("season scope", s.mutualPublicNotes(V, { tmdbId: 100, season: 2 }, 50).map((r) => r.rkey).join() === "m3");
check("episode scope", s.mutualPublicNotes(V, { tmdbId: 100, season: 1, episode: 2 }, 50).map((r) => r.rkey).join() === "m2");
check("a log without a note is no note", s.mutualPublicNotes(V, { tmdbId: 200 }, 50).length === 0);

s.setTvlogRowFollows(V, [M, S, N, F]);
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
check("notesHref", notesHref(1, { season: 2, episode: 3, who: "you" }) === "/show/1/notes?season=2&episode=3&who=you" && notesHref(1) === "/show/1/notes");

const tabs = src("src/components/NotesTabs.tsx");
check("section: control only when both sides have notes; Friends first when they have any", /const both = friends\.length > 0 && you\.length > 0;/.test(tabs) && /useState<NotesTab>\(friends\.length > 0 \? "friends" : "you"\)/.test(tabs) && /\{both && <TabsControl/.test(tabs));
check("preview rows use the three-line clamp", /<HereRow key=\{it\.key\} it=\{it\} short \/>/.test(tabs) && /\.note-clamp\.note-clamp-3 \{\s*-webkit-line-clamp: 3;/.test(src("src/app/globals.css")));
const here = src("src/lib/notesHere.ts");
check("friends-only notes stay on their own path (viewer's credential; text never stored)", /friendNotesForPage\(\{/.test(here) && !/setFriendNote|INSERT/.test(here));
check("metrics carry counts only", !/count\([^)]*(did|text|note\b|name)/.test(here.replace(/count\("notesHere\.[a-zA-Z]+"(, [a-z.]+)?\)/g, "")));

console.log(failures === 0 ? "\nall notes-here checks passed" : `\n${failures} notes-here check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
