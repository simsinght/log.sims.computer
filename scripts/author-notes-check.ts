/**
 * Offline checks for someone's notes on their profile (the Notes row and
 * /profile/<actor>/notes; src/lib/authorNotes.ts, src/lib/authorNotesCore.ts,
 * peopleHereStore.notesByAuthor), on a temp SQLite:
 *  - who sees what: the author (their own list, every home), a current
 *    tvlog mutual whose sign-in reads friends spaces (public + friends-only),
 *    a one-way follower / a mutual without the friends grant / a stranger
 *    (public only), signed out (public only); private notes never, for
 *    anyone but the author;
 *  - the sources: an indexed public diary, else network_logs; never a
 *    diary kept in a space; a friends note whose log is gone is left out;
 *  - newest first, keyset pages of 30 (the /profile/notes cursor);
 *  - the pages: the same row component on every profile, the owner's own
 *    list unchanged, the signed-out profile counts public notes only.
 * Run: node scripts/author-notes-check.ts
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
// TMDB off: titles come back empty, which these checks don't look at.
globalThis.fetch = (async () => new Response("{}", { status: 404 })) as typeof fetch;

const { openStore } = await import("../src/lib/appview/store.ts");
const { WATCH } = await import("../src/lib/appview/derive.ts");
const { FOLLOW_COLLECTION, buildFollowRecord, followRkey } = await import("../src/lib/follows.ts");
const { authorNotesReach, authorCandidates } = await import("../src/lib/authorNotesCore.ts");
const { notesPage, NOTES_PAGE_SIZE } = await import("../src/lib/ownNotesCore.ts");

const A = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa"; // the author: indexed, public diary
const M = "did:plc:mmmmmmmmmmmmmmmmmmmmmmmm"; // A's mutual
const F = "did:plc:ffffffffffffffffffffffff"; // follows A, not back
const X = "did:plc:xxxxxxxxxxxxxxxxxxxxxxxx"; // a stranger
const S = "did:plc:ssssssssssssssssssssssss"; // diary in a space
const N = "did:plc:nnnnnnnnnnnnnnnnnnnnnnnn"; // not indexed: network_logs only
const s = openStore(":memory:");
const now = Date.now();
const rec = (ep: number, note: string | undefined, ago = ep) => ({
  tmdbId: "100", mediaType: "tv", season: 1, episode: ep, watchedAt: new Date(now - ago * 3600_000).toISOString(), note, createdAt: new Date(now - ago * 3600_000).toISOString(),
});
for (const [did, routing] of [[A, "public"], [M, "public"], [F, "public"], [X, "public"], [S, "space"]] as const) {
  s.upsertAccount({ did, handle: null, pds: null, routing, diarySpace: routing === "space" ? "ats://x" : null, watchlistSpace: null });
}
const follow = (a: string, b: string) => s.applyUpsert(a, FOLLOW_COLLECTION, followRkey(b), `bafy-${a}-${b}`, "repo", buildFollowRecord(b, new Date(now)));
follow(A, M);
follow(M, A);
follow(F, A);
s.applyUpsert(A, WATCH, "a1", "c", "repo", rec(1, "Public one."));
s.applyUpsert(A, WATCH, "a2", "c", "repo", rec(2, "Public two."));
s.applyUpsert(A, WATCH, "a3", "c", "repo", rec(3, undefined)); // its note is private
s.applyUpsert(A, WATCH, "a4", "c", "repo", rec(4, undefined)); // its note is friends-only
s.applyUpsert(A, WATCH, "a5", "c", "repo", rec(5, undefined)); // no note at all
s.applyUpsert(A, WATCH, "a6", "c", "repo", { ...rec(6, "A season note."), episode: undefined }); // not an episode log
s.applyUpsert(S, WATCH, "s1", "c", "space", rec(1, "Space diary: never shown."));
for (const d of [A, M, F, X, S]) s.commitStage(d, [], new Set(), { pages: 1, ms: 1, at: now });
s.setPrivateNote(A, "a3", "PRIVATE TEXT", now);
s.setFriendNote(A, "a4", { tmdbId: "100", season: 1, episode: 4, updatedMs: now });
s.setFriendNote(A, "a9", { tmdbId: "100", season: 1, episode: 9, updatedMs: now }); // its log is gone
s.networkUpsert(N, { rkey: "n1", note: "Network note.", tmdbId: 100, season: 1, episode: 1, watchedMs: now - 60_000, watchedAtPrecision: null, createdMs: now - 60_000 }, now, 30);
s.networkUpsert(N, { rkey: "n2", note: null, tmdbId: 100, season: 1, episode: 2, watchedMs: now - 30_000, watchedAtPrecision: null, createdMs: now - 30_000 }, now, 30);
// A's own public log also seen on the network: once, from the indexed diary.
s.networkUpsert(A, { rkey: "a1", note: "Public one.", tmdbId: 100, season: 1, episode: 1, watchedMs: now - 3600_000, watchedAtPrecision: null, createdMs: now - 3600_000 }, now, 30);

const keys = (author: string, friendsFor: string | null) => s.notesByAuthor(author, friendsFor).map((k) => `${k.rkey}:${k.home}`).sort().join();

console.log("\nWho sees what");
{
  const reach = (viewer: string | null, access?: "ok" | "reauth" | "unavailable") =>
    authorNotesReach(viewer, A, { mutual: viewer !== null && s.tvMutual(viewer, A), friendsAccess: access });
  check("the author: their own list (every home, the owner's path)", reach(A, "ok").kind === "own");
  check("a current mutual whose sign-in reads friends spaces: public + friends-only", JSON.stringify(reach(M, "ok")) === JSON.stringify({ kind: "other", friends: true }));
  check("a mutual without the friends grant: public only", JSON.stringify(reach(M, "reauth")) === JSON.stringify({ kind: "other", friends: false }));
  check("a one-way follower: public only", JSON.stringify(reach(F, "ok")) === JSON.stringify({ kind: "other", friends: false }));
  check("a stranger: public only", JSON.stringify(reach(X, "ok")) === JSON.stringify({ kind: "other", friends: false }));
  check("signed out: public only", JSON.stringify(reach(null, "ok")) === JSON.stringify({ kind: "other", friends: false }));

  check("index, permitted viewer (mutual): public notes and the friends-only note; never the private one", keys(A, M) === "a1:public,a2:public,a4:friends", keys(A, M));
  check("index, public only (signed out / not permitted)", keys(A, null) === "a1:public,a2:public", keys(A, null));
  check("index: friends rows asked for a non-mutual are still refused (the mutual check is in the SQL)", keys(A, F) === "a1:public,a2:public" && keys(A, X) === "a1:public,a2:public", [keys(A, F), keys(A, X)]);
  check("index: the author never gets their friends notes through this reader (their own path does)", keys(A, A) === "a1:public,a2:public");
  check("a friends note whose log is gone (complete index) is left out", !keys(A, M).includes("a9"));
  check("a season/show-level log isn't listed (episode logs only, as /profile/notes)", !keys(A, M).includes("a6"));
  check("a diary kept in a space: nothing", keys(S, M) === "" && keys(S, null) === "");
  check("not indexed: its network_logs notes (a log without a note is none)", keys(N, null) === "n1:public", keys(N, null));
  check("no private text anywhere in the reader's answers", !JSON.stringify(s.notesByAuthor(A, M)).includes("PRIVATE") && !s.publicNoteTexts(A, ["a3", "a4"]).size);
  const t = s.publicNoteTexts(A, ["a1", "a2"]);
  check("public text for the page's rows only, from the index", t.get("a1") === "Public one." && t.get("a2") === "Public two." && t.size === 2);
  check("network text", s.publicNoteTexts(N, ["n1"]).get("n1") === "Network note.");
  check("the private table is never read by this reader", !/private_notes/.test(src("src/lib/appview/peopleHereStore.ts")) && !/privateNotes/.test(src("src/lib/authorNotes.ts").replace(/ownNotes/g, "")));
}

console.log("\nOrder and pages");
{
  const many = Array.from({ length: 65 }, (_, i) => ({ rkey: `k${String(i).padStart(3, "0")}`, tmdbId: 1, season: 1, episode: i + 1, watchedMs: now - (i % 7) * 1000, watchedAt: null, precision: null, home: "public" as const }));
  const c = authorCandidates(many);
  check("newest first, ties by rkey (later first)", c[0].watch.rkey === "k063" && c[1].watch.rkey === "k056", c.slice(0, 3).map((x) => x.watch.rkey));
  const seen: string[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 5; i++) {
    const p = notesPage(c, { cursor });
    seen.push(...p.items.map((x) => x.watch.rkey));
    cursor = p.cursor;
    if (!cursor) break;
  }
  check("keyset pages of 30: every note once, none skipped", NOTES_PAGE_SIZE === 30 && seen.length === 65 && new Set(seen).size === 65);
}

console.log("\nThe reader, end to end (fake store; no network for these viewers)");
{
  (globalThis as { __tvlogFakeStore?: unknown }).__tvlogFakeStore = s;
  const { authorNotesCount, authorNotesPage } = await import("../src/lib/authorNotes.ts");
  const fakeAgent = (did: string) => ({ did }) as never;
  check("signed out: the public count", (await authorNotesCount(null, A)) === 2);
  check("a one-way follower: the public count (no friends-route check: not a mutual)", (await authorNotesCount({ agent: fakeAgent(F), session: {} as never }, A)) === 2);
  const p = await authorNotesPage({ agent: fakeAgent(X), session: {} as never }, A);
  check("a stranger's page: the public notes, newest first, text from the index, no tags, read-only rows to the note page", p.entries.map((e) => e.rkey).join() === "a1,a2" && p.entries[0].note === "Public one." && p.entries.every((e) => !e.tags && e.home === "public" && e.author === A), p.entries);
  check("signed out page: public only", (await authorNotesPage(null, A)).entries.map((e) => e.rkey).join() === "a1,a2");
  check("not indexed (network_logs): what the index has", (await authorNotesPage(null, N)).entries.map((e) => e.note).join() === "Network note.");
}

console.log("\nPages");
{
  const own = src("src/app/profile/page.tsx");
  const other = src("src/app/profile/[actor]/page.tsx");
  check("one row component on both profiles (and signed out)", /<ProfileNotesRow count=\{count\} href="\/profile\/notes" \/>/.test(own) && /<ProfileNotesRow count=\{n\} href=\{`\$\{profileHref\(canonical\)\}\/notes`\} \/>/.test(other) && /<ProfileNotesRow count=\{profile\.notes\}/.test(src("src/components/PublicViews.tsx")));
  check("the owner's count is unchanged (ownNotesCount)", /count = await ownNotesCount\(agent, await resolveRouting\(agent, session\)\);/.test(own));
  check("someone's row never waits on their sections (its own Suspense, after them)", /<\/Suspense>\s*\{\/\* Last on the page, below every section\. \*\/\}\s*<Suspense fallback=\{null\}>\s*<Notes viewer=\{agent\}/.test(other));
  check("signed out counts public notes only (no viewer)", /notes: st \? st\.notesByAuthor\(actor\.did, null\)\.length : 0/.test(src("src/lib/signedOut.ts")));
  const page = src("src/app/profile/[actor]/notes/page.tsx");
  check("their list: your own redirects to /profile/notes; no filter row; their own snapshot store", /redirect\("\/profile\/notes"\)/.test(page) && /filters=\{false\}/.test(page) && /store=\{othersNotesSnapshots\}/.test(page));
  check("the API answers with the same reader", /authorNotesPage\(\{ agent, session: await getSession\(\) \}, did, \{ cursor \}\)/.test(src("src/app/api/profile/[actor]/notes/route.ts")));
}

s.close();
console.log(failures ? `\n${failures} FAILED` : "\nall ok");
process.exit(failures ? 1 : 0);
