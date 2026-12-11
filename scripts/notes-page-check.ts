/**
 * Standalone checks for the notes page and the note editors' homes:
 *  - when Private is offered (privateNotesAccess: "ok" / "reauth" /
 *    "unavailable", the same shape and the same "spaces impossible" rule as
 *    Friends), and that a Private choice this session can't write is
 *    refused (with the sign-in hint when one would help), never written to
 *    another home;
 *  - the editors offer Friends and Private alike, with one sign-in line;
 *  - /profile/notes's merge of the three homes, its order, keyset pages,
 *    filter and labels (src/lib/ownNotesCore.ts);
 *  - what the page may keep where (friends-note text never in SQLite).
 * No network. Run with `node scripts/notes-page-check.ts` (Node >= 22.18).
 */
import fs from "node:fs";
import {
  PRIVATE_NOT_AVAILABLE,
  PRIVATE_UNAVAILABLE_HERE,
  PrivateNoteError,
  newNoteSpace,
  privateNotesAccess,
  privateRefusal,
  repoNotesRoute,
  type NotesRoute,
} from "../src/lib/atproto/privateNotes.ts";
import { PUBLIC_REPO } from "../src/lib/atproto/write.ts";
import {
  NOTES_PAGE_SIZE,
  compareNewest,
  decodeNotesCursor,
  encodeNotesCursor,
  episodeLine,
  homeCounts,
  noteCandidates,
  noteHomeLabel,
  notesPage,
  parseNotesFilter,
} from "../src/lib/ownNotesCore.ts";

let failures = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  if (ok) console.log(`  ok  ${name}`);
  else {
    failures++;
    console.log(`  FAIL  ${name}`, detail === undefined ? "" : detail);
  }
}
const src = (p: string) => fs.readFileSync(new URL(p, import.meta.url), "utf8");

// --- when Private is offered ---------------------------------------------------
console.log("\nPrivate: offered like Friends");
{
  const v = (verified = true) => ({ noteVisibility: "public" as const, verified });
  const spacesOk = { method: "oauth", oauthClient: "spaces", spacesCapable: true, spacesUnauthorized: false };
  const defaultTok = { method: "oauth", oauthClient: "default", spacesCapable: false };
  check("spaces token that reaches the space: ok", privateNotesAccess(v(), spacesOk, "supported") === "ok");
  check("default-client OAuth token, PDS does spaces: offered, sign-in at use (reauth)", privateNotesAccess(v(), defaultTok, "supported") === "reauth");
  check("default-client OAuth token, PDS unknown: offered (reauth)", privateNotesAccess(v(), defaultTok, "unknown") === "reauth");
  check("PDS plainly without spaces: not offered", privateNotesAccess(v(), defaultTok, "unsupported") === "unavailable");
  check("app password: not offered (the spaces beta refuses them)", privateNotesAccess(v(), { method: "app_password" }, "supported") === "unavailable");
  check("mode unread: not offered", privateNotesAccess(v(false), defaultTok, "supported") === "unavailable");
  check("spaces token the PDS refused (scope): not offered again", privateNotesAccess(v(), { ...spacesOk, spacesUnauthorized: true }, "supported") === "unavailable");
  check("spaces token, PDS found not capable: not offered", privateNotesAccess(v(), { ...spacesOk, spacesCapable: false }, "supported") === "unavailable");
  check("spaces token, capability not probed yet: reauth (a sign-in re-probes)", privateNotesAccess(v(), { ...spacesOk, spacesCapable: undefined }, "supported") === "reauth");

  const SPACE = "at://did:plc:me/at.stim.tv.diary/diary";
  const r = repoNotesRoute(v(), defaultTok, SPACE, { spaceUri: "at://did:plc:me/at.stim.tv.friends/friends", access: "reauth" }, "supported");
  check("routing carries it: default token -> private reauth beside friends reauth", r?.private === "reauth" && r.friends?.access === "reauth" && !r.choice);
  const r2 = repoNotesRoute(v(), spacesOk, SPACE, undefined, "supported");
  check("routing: spaces token -> private ok and choice", r2?.private === "ok" && r2.choice === true);
  const r3 = repoNotesRoute(v(), defaultTok, SPACE, { spaceUri: "x", access: "unavailable" }, "unsupported");
  check("routing: PDS without spaces -> neither Friends nor Private", r3?.private === "unavailable" && r3.friends?.access === "unavailable");

  // Refusals: never another home.
  const reauthRoute: NotesRoute = { write: "inline", spaceUri: null, private: "reauth" };
  let e: unknown = null;
  try {
    newNoteSpace(reauthRoute, PUBLIC_REPO, "private");
  } catch (err) {
    e = err;
  }
  check(
    "Private chosen without the grant: refused 409 with the sign-in hint, nothing public",
    e instanceof PrivateNoteError && e.status === 409 && e.reauth === "private" && e.message === PRIVATE_NOT_AVAILABLE,
    e,
  );
  e = null;
  try {
    newNoteSpace({ write: "inline", spaceUri: null, private: "unavailable" }, PUBLIC_REPO, "private");
  } catch (err) {
    e = err;
  }
  check("Private chosen where impossible: refused 409, no sign-in hint", e instanceof PrivateNoteError && e.status === 409 && !e.reauth && e.message === PRIVATE_UNAVAILABLE_HERE, e);
  check("privateRefusal is what newNoteSpace and editLog throw for Private", (src("../src/lib/atproto/privateNotes.ts").match(/throw privateRefusal\(notes\)/g) ?? []).length === 3);
  check("Public chosen on a reauth route still writes inline", newNoteSpace(reauthRoute, PUBLIC_REPO, "public") === null);
  check("privateRefusal without a private field (older shape): the sign-in wording", privateRefusal({ write: "inline", spaceUri: null }).message === PRIVATE_NOT_AVAILABLE);
}

console.log("\nPrivate needs an owner-only diary space");
{
  const ps = src("../src/lib/privateNotesSpace.ts");
  check("preparePrivateNote ensures the diary space and refuses while it has members", /ensureDiarySpace\(agent, did\)/.test(ps) && /allMemberDids\(agent, diarySpaceUri\(did\)/.test(ps) && /members\.some\(\(m\) => m !== did\)\) throw new PrivateNoteError\(PRIVATE_DIARY_HAS_MEMBERS, 409\)/.test(ps));
  check("only for a public-repo diary with a note going Private", /diary\.kind !== "publicRepo"/.test(ps) && /visibility === "private" \|\| \(visibility === undefined && notes\.write === "private"\)/.test(ps));
  for (const route of ["../src/app/api/log/route.ts", "../src/app/api/log/note/route.ts", "../src/app/api/log/watch/route.ts"]) {
    check(`${route.split("/api/")[1]}: runs preparePrivateNote before writing`, /await preparePrivateNote\(agent, did, routing\.notes, routing\.diary,/.test(src(route)));
  }
  check("adding a diary member drops the cached check", /if \(isDiary\) forgetPrivateSpaceCheck\(agent\.did\)/.test(src("../src/app/api/spaces/route.ts")));
}

console.log("\nEditors: Friends and Private alike");
{
  const nv = src("../src/components/NoteVisibility.tsx");
  check("options: Friends and Private each unless unavailable", /if \(c\.friends !== "unavailable"\) out\.push\("friends"\);/.test(nv) && /if \(c\.private !== "unavailable"\) out\.push\("private"\);/.test(nv));
  check("the sign-in line covers both (needsGrant)", /\(v === "friends" && c\.friends === "reauth"\) \|\| \(v === "private" && c\.private === "reauth"\)/.test(nv) && /Private notes need a new sign-in\./.test(nv));
  for (const f of ["LogDialog", "DiaryNotes"]) {
    const s = src(`../src/components/${f}.tsx`);
    check(`${f} shows NoteGrantLine under its picker`, /<NoteGrantLine visibility=/.test(s) && !/FriendsGrantLine/.test(s));
  }
  const route = src("../src/app/api/log/note/route.ts");
  check("GET /api/log/note answers `private` beside `friends`", /private: priv,/.test(route) && /const priv = repo \? \(notes\.private \?\? "unavailable"\) : "unavailable";/.test(route));
  const settings = src("../src/components/SettingsClient.tsx");
  check("Settings' default offers all three", /option\("public"/.test(settings) && /option\("friends", "Friends"\)/.test(settings) && /option\("private", "Private"\)/.test(settings));
}

// --- the notes page: merge, order, pages ---------------------------------------
console.log("\n/profile/notes: one list across the homes");
{
  type W = { rkey: string; watchedAt: string; note?: string; tmdbId: string; season: number; episode: number };
  const w = (rkey: string, watchedAt: string, note?: string): W => ({ rkey, watchedAt, note, tmdbId: "1", season: 1, episode: 1 });
  const watches: W[] = [
    w("a", "2026-12-01T10:00:00.000Z", "public one"),
    w("b", "2026-12-03T10:00:00.000Z"), // friends
    w("c", "2026-12-02T10:00:00.000Z"), // private
    w("d", "2026-11-01T10:00:00.000Z"), // no note at all
    w("e", "", "undated public"),
    w("f", "2026-12-02T10:00:00.000Z", "stale public copy"), // private wins
    w("g", "2026-12-02T10:00:00.000Z", "public, friends copy"), // friends wins
  ];
  const privateNotes = new Map([["c", "private text"], ["f", "private f"]]);
  const friends = new Set(["b", "g", "zz-no-log"]);
  const cands = noteCandidates(watches, { privateNotes, friends });
  const order = cands.map((c) => c.watch.rkey).join(",");
  check("newest first, ties by rkey (later first), undated last; logs without notes left out", order === "b,g,f,c,a,e", order);
  const home = Object.fromEntries(cands.map((c) => [c.watch.rkey, c.home]));
  check("homes: private over friends over public", home.c === "private" && home.f === "private" && home.b === "friends" && home.g === "friends" && home.a === "public" && home.e === "public", home);
  check("private and public text known up front; friends text fetched per page", cands.find((c) => c.watch.rkey === "f")?.text === "private f" && cands.find((c) => c.watch.rkey === "b")?.text === undefined);
  check("a friends note whose log is gone never shows", !cands.some((c) => c.watch.rkey === "zz-no-log"));
  const counts = homeCounts(cands);
  check("counts per home", counts.all === 6 && counts.public === 2 && counts.friends === 2 && counts.private === 2, counts);
  check("labels: nothing for Public", noteHomeLabel("public") === null && noteHomeLabel("friends") === "Friends" && noteHomeLabel("private") === "Private");
  check("episode line", episodeLine(2, 9, "The One") === "S2E9 · The One" && episodeLine(2, 9, null) === "S2E9");
  check("filter parsing", parseNotesFilter("friends") === "friends" && parseNotesFilter("x") === "all" && parseNotesFilter(null) === "all");
  const onlyFriends = notesPage(cands, { filter: "friends" });
  check("filter: one home only", onlyFriends.items.map((c) => c.watch.rkey).join(",") === "b,g" && !onlyFriends.cursor);

  // 75 notes, three homes interleaved, some on the same instant.
  const many: W[] = [];
  const pm = new Map<string, string>();
  const fr = new Set<string>();
  for (let i = 0; i < 75; i++) {
    const rkey = `k${String(i).padStart(3, "0")}`;
    const day = String(1 + Math.floor(i / 3)).padStart(2, "0");
    const at = i % 10 === 9 ? "" : `2026-10-${day}T12:00:00.000Z`;
    if (i % 3 === 0) many.push(w(rkey, at, `pub ${i}`));
    else {
      many.push(w(rkey, at));
      if (i % 3 === 1) pm.set(rkey, `priv ${i}`);
      else fr.add(rkey);
    }
  }
  const all = noteCandidates(many, { privateNotes: pm, friends: fr });
  const seen: string[] = [];
  let cursor: string | undefined;
  let pages = 0;
  do {
    const p = notesPage(all, { cursor });
    check(`page ${pages + 1}: at most ${NOTES_PAGE_SIZE}`, p.items.length <= NOTES_PAGE_SIZE && p.items.length > 0);
    seen.push(...p.items.map((c) => c.watch.rkey));
    cursor = p.cursor;
    pages++;
  } while (cursor && pages < 10);
  check("three pages of 30/30/15 cover every note once, in order", pages === 3 && seen.length === 75 && new Set(seen).size === 75 && seen.join() === all.map((c) => c.watch.rkey).join());
  const isSorted = all.every((c, i) => i === 0 || compareNewest(all[i - 1].watch, c.watch) < 0);
  check("the merged order is strict (a total order)", isSorted);
  const undatedAt = all.findIndex((c) => c.watch.watchedAt === "");
  check("undated notes all come last", undatedAt > 0 && all.slice(undatedAt).every((c) => c.watch.watchedAt === ""));
  // A note written between two "Load more"s: keyset, so page 2 neither repeats nor skips.
  const first = notesPage(all, {});
  const withNew = noteCandidates([...many, w("new", "2026-12-09T00:00:00.000Z", "fresh")], { privateNotes: pm, friends: fr });
  const second = notesPage(withNew, { cursor: first.cursor });
  check("a newer note added meanwhile doesn't shift the next page", second.items[0].watch.rkey === all[NOTES_PAGE_SIZE].watch.rkey);
  // Cursors.
  const c = encodeNotesCursor({ watchedAt: "2026-10-05T12:00:00.000Z", rkey: "3k~x:y" });
  const d = decodeNotesCursor(c);
  check("cursor round trip (rkey may hold ~ and :)", d?.watchedAt === "2026-10-05T12:00:00.000Z" && d.rkey === "3k~x:y");
  check("undated cursor round trip", decodeNotesCursor(encodeNotesCursor({ watchedAt: "", rkey: "k1" }))?.watchedAt === "");
  check("junk cursors refused", decodeNotesCursor("nope") === null && decodeNotesCursor("<script>~k") === null && decodeNotesCursor("2026~") === null);
}

console.log("\n/profile/notes: what is kept where");
{
  const fs2 = src("../src/lib/friendsNotes/server.ts");
  const body = fs2.slice(fs2.indexOf("export async function ownFriendsNoteTexts"), fs2.indexOf("export async function ownFriendsNoteKeys"));
  check("friends text for a page: memory only (no store call), bounded concurrency", body.length > 0 && !/store\(\)/.test(body) && /LIMITS\.concurrency/.test(body) && /pageTexts\.set/.test(body));
  const store = src("../src/lib/appview/friendNotesStore.ts");
  check("the friends-note keys query reads rkeys only", /friendNoteKeys\(did: string\): string\[\] \{\s+return \(q\("SELECT rkey FROM friend_notes WHERE did = \?"\)/.test(store));
  const own = src("../src/lib/ownNotes.ts");
  check("the page reads private notes only through a readable space, friends only with access", /space \? privateNotesFor\(agent, did, space\)/.test(own) && /routing\.notes\.friends\?\.access === "ok"/.test(own));
  check("the API route is the caller's own (withAuth, no DID parameter)", /withAuth\(async \(agent, request\)/.test(src("../src/app/api/profile/notes/route.ts")) && !/searchParams\.get\("(did|actor)"\)/.test(src("../src/app/api/profile/notes/route.ts")));
  check("the profile's Notes row only renders with a note, to /profile/notes", /if \(count === 0\) return null;/.test(src("../src/app/profile/page.tsx")) && /href="\/profile\/notes"/.test(src("../src/app/profile/page.tsx")));
}

if (failures > 0) {
  console.log(`\n${failures} check(s) FAILED`);
  process.exit(1);
}
console.log("\nall notes-page checks passed");
