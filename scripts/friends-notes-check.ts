/**
 * Standalone checks for friends-only notes (src/lib/friendsNotes): the
 * member-list diff and its batches, the space-write budget, visibility
 * parsing and the refusal rules (never public, never another home), the
 * write ordering across three homes (editLog with a fake PDS), the
 * metadata index and its render-time mutual check, "no note text in SQLite"
 * by schema, the render selection caps, and the scope strings against
 * @atproto/oauth-scopes. No network. Run with
 * `node scripts/friends-notes-check.ts` (Node >= 22.18).
 */
import fs from "node:fs";
import { SpacePermission } from "@atproto/oauth-scopes";
import {
  FRIENDS_SPACE_KEY,
  FRIENDS_SPACE_TYPE,
  NOTE_COLLECTION_NSID,
  SPACES_OAUTH_SCOPE,
  PREVIOUS_SPACES_OAUTH_SCOPE,
  OAUTH_SCOPE,
  clientScopes,
  scopeAllowsSpace,
  scopeHasFriendsGrant,
} from "../src/lib/atproto/scopes.ts";
import {
  FRIENDS_NOT_AVAILABLE,
  FRIENDS_UNAVAILABLE_HERE,
  MOVE_FAILED,
  NOTE_COLLECTION,
  LOG_COLLECTION,
  PrivateNoteError,
  createWithPrivateNote,
  deleteNoteAfterLog,
  editLog,
  newNoteSpace,
  overlayFriendsNotes,
  overlayNotes,
  parseNoteVisibility,
  repoNotesRoute,
  type FriendsRoute,
} from "../src/lib/atproto/privateNotes.ts";
import { modeFromRecord, needsSpacesClient } from "../src/lib/atproto/diaryMode.ts";
import { PUBLIC_REPO, type WriteDestination } from "../src/lib/atproto/write.ts";
import { formatSpaceUri } from "../src/lib/atproto/space-uri.ts";
import { openStore } from "../src/lib/appview/store.ts";
import type { NotesRoute } from "../src/lib/atproto/routing.ts";
import {
  GRANT_MISSING_QUIET_MS,
  LIMITS,
  accessFromScope,
  createGate,
  createSpaceBudget,
  noteMeta,
  noteTextOf,
  parseNoteHome,
  planMembership,
  reconcileDue,
  selectForRender,
} from "../src/lib/friendsNotes/core.ts";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}
async function caught(fn: () => Promise<unknown> | unknown): Promise<unknown> {
  try {
    await fn();
    return null;
  } catch (e) {
    return e;
  }
}
const src = (p: string) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const realError = console.error;
console.error = () => {};

const OWNER = "did:plc:owner";
const DIARY = formatSpaceUri({ authority: OWNER, type: "at.stim.tv.diary", skey: "diary" });
const FRIENDS = formatSpaceUri({ authority: OWNER, type: FRIENDS_SPACE_TYPE, skey: FRIENDS_SPACE_KEY });
const B32 = "abcdefghijklmnopqrstuvwxyz234567";
const did = (n: number) => {
  let out = "";
  do {
    out = B32[n % 32] + out;
    n = Math.floor(n / 32);
  } while (n > 0);
  return `did:plc:${out.padStart(24, "a")}`;
};

const OLD_SPACES_GRANT = [
  "atproto",
  "space:at.stim.tv.diary?authority=*&skey=diary&collection=at.stim.tv.log&collection=at.stim.tv.note&manage=create&manage=update&manage=delete",
  "space:at.stim.tv.watchlist?authority=*&skey=watchlist&collection=at.stim.tv.watchlistItem&manage=create&manage=update&manage=delete",
  "repo:at.stim.tv.log",
].join(" ");

// --- membership -----------------------------------------------------------------

console.log("membership: diff, batches of 100, removals first, budget");
{
  const desired = Array.from({ length: 250 }, (_, i) => did(i));
  const current = [...Array.from({ length: 30 }, (_, i) => did(i)), did(900), did(901)];
  const p = planMembership(desired, current, 10_000);
  check("adds the missing 220 in batches of ≤ 100", p.add.flat().length === 220 && p.add.every((b) => b.length <= 100) && p.add.length === 3, p.add.map((b) => b.length));
  check("removes the two former mutuals", p.remove.flat().sort().join() === [did(900), did(901)].join());
  check("points = DIDs touched, nothing deferred", p.points === 222 && p.deferred === 0);
  const tight = planMembership(desired, current, 50);
  check("a short budget still removes first", tight.remove.flat().length === 2 && tight.add.flat().length === 48 && tight.deferred === 172, tight);
  const none = planMembership(desired, current, 0);
  check("no budget: nothing planned, all deferred", none.points === 0 && none.deferred === 222);
  const manyGone = planMembership([], Array.from({ length: 150 }, (_, i) => did(i)), 120);
  check("removals alone respect the budget, in batches of ≤ 100", manyGone.remove.map((b) => b.length).join() === "100,20" && manyGone.deferred === 30);
  const same = planMembership([did(1), did(2)], [did(2), did(1)], 100);
  check("in step: no calls", same.add.length === 0 && same.remove.length === 0);
  let t = 0;
  const b = createSpaceBudget(100, () => t);
  b.spend(OWNER, 70);
  check("budget: 30 left after 70", b.left(OWNER) === 30 && b.left(did(1)) === 100);
  t += 3_600_001;
  check("budget: the hour slides", b.left(OWNER) === 100);
  check("reconcile due: never, stale, fresh", reconcileDue(null, 0) && reconcileDue(0, LIMITS.reconcileEveryMs) && !reconcileDue(100, 100 + LIMITS.reconcileEveryMs - 1));
  check("limits: ≤ 100 per call, under the 5000/h PDS budget", LIMITS.batch === 100 && LIMITS.hourlyPoints <= 5000);
}

// --- visibility, routing, refusals ------------------------------------------------

console.log("visibility: three homes, refusals");
{
  const a = parseNoteHome("friends"), b = parseNoteHome("everyone"), c = parseNoteHome(undefined);
  check("parseNoteHome", a.ok && a.value === "friends" && !b.ok && c.ok && c.value === undefined);
  const v = parseNoteVisibility("friends");
  check("parseNoteVisibility takes friends", v.ok && v.value === "friends");
  check("settings record: friends is read as friends; unknown still private", modeFromRecord({ diaryLocation: "repo", noteVisibility: "friends" }, false).noteVisibility === "friends" && modeFromRecord({ diaryLocation: "repo", noteVisibility: "circle" }, false).noteVisibility === "private");
  check("friends mode signs in with the spaces client", needsSpacesClient({ diaryLocation: "repo", noteVisibility: "friends" }));

  const spacesTok = { method: "oauth", oauthClient: "spaces", spacesCapable: true };
  const mode = (nv: "public" | "friends" | "private") => ({ noteVisibility: nv, verified: true });
  const fr = (access: FriendsRoute["access"]): FriendsRoute => ({ spaceUri: FRIENDS, access });
  const route = (nv: "public" | "friends" | "private", access: FriendsRoute["access"], tok: object = spacesTok) =>
    repoNotesRoute(mode(nv), tok, DIARY, fr(access)) as NotesRoute;

  check("friends default + access: new note to the friends space", newNoteSpace(route("friends", "ok"), PUBLIC_REPO, undefined) === FRIENDS);
  check("public default, Friends chosen + access: friends space", newNoteSpace(route("public", "ok"), PUBLIC_REPO, "friends") === FRIENDS);
  check("friends default, Public chosen: inline", newNoteSpace(route("friends", "reauth"), PUBLIC_REPO, "public") === null);
  check("friends default, Private chosen (spaces token): diary space", newNoteSpace(route("friends", "ok"), PUBLIC_REPO, "private") === DIARY);
  const r1 = (await caught(() => newNoteSpace(route("public", "reauth"), PUBLIC_REPO, "friends"))) as PrivateNoteError;
  check("Friends without the grant: refused 409, reauth offered", r1 instanceof PrivateNoteError && r1.status === 409 && r1.reauth === "friends" && r1.message === FRIENDS_NOT_AVAILABLE);
  const r2 = (await caught(() => newNoteSpace(route("public", "unavailable"), PUBLIC_REPO, "friends"))) as PrivateNoteError;
  check("Friends unavailable: refused 409, no reauth", r2 instanceof PrivateNoteError && r2.status === 409 && !r2.reauth && r2.message === FRIENDS_UNAVAILABLE_HERE);
  const r3 = (await caught(() => newNoteSpace(route("friends", "reauth"), PUBLIC_REPO, undefined))) as PrivateNoteError;
  check("friends DEFAULT without the grant, no choice sent: refused, never public", r3 instanceof PrivateNoteError && r3.status === 409);
  const r4 = (await caught(() => newNoteSpace(route("friends", "ok", { method: "oauth", oauthClient: "default" }), PUBLIC_REPO, "private"))) as PrivateNoteError;
  check("Private without a diary-space token: refused (not friends instead)", r4 instanceof PrivateNoteError && r4.status === 409);
  check("whole diary in a space: friends ignored (note inside the space log)", newNoteSpace({ write: "inline", spaceUri: null, friends: fr("ok") }, { kind: "space", spaceUri: DIARY }, "friends") === null);

  check("access: friends grant -> ok", accessFromScope(SPACES_FRIENDS_SCOPE(), OWNER, { method: "oauth" }) === "ok");
  check("access: the old spaces grant (diary + watchlist only) -> reauth", accessFromScope(OLD_SPACES_GRANT, OWNER, { method: "oauth" }) === "reauth");
  check("access: a default-client token -> reauth", accessFromScope(OAUTH_SCOPE, OWNER, { method: "oauth" }) === "reauth");
  check("access: asked within the day and still missing -> unavailable (no loop)", accessFromScope(OLD_SPACES_GRANT, OWNER, { method: "oauth", friendsGrantMissingAt: 1000 }, 1000 + GRANT_MISSING_QUIET_MS - 1) === "unavailable" && accessFromScope(OLD_SPACES_GRANT, OWNER, { method: "oauth", friendsGrantMissingAt: 1000 }, 1000 + GRANT_MISSING_QUIET_MS) === "reauth");
  check("access: app password -> probe; unknown method -> unavailable", accessFromScope(undefined, OWNER, { method: "app_password" }) === "probe" && accessFromScope(undefined, OWNER, {}) === "unavailable");
}

// --- the write ordering across three homes ---------------------------------------

type Rec = Record<string, unknown>;
function fakePds(fail: { put?: string; delete?: string; repoPut?: boolean; noFriendsSpace?: boolean } = {}) {
  const data = new Map<string, Map<string, Rec>>();
  const coll = (scope: string, c: string) => {
    const k = `${scope}|${c}`;
    if (!data.has(k)) data.set(k, new Map());
    return data.get(k)!;
  };
  const ops: string[] = [];
  const tag = (space: string) => (space === FRIENDS ? "friends" : space === DIARY ? "diary" : "other");
  const boom = () => Object.assign(new Error("down"), { status: 502, error: "UpstreamFailure" });
  const agent = {
    did: OWNER,
    com: {
      atproto: {
        repo: {
          getRecord: async (p: { repo: string; collection: string; rkey: string }) => {
            const v = coll("repo", p.collection).get(p.rkey);
            if (!v) throw Object.assign(new Error("nf"), { status: 400, error: "RecordNotFound" });
            return { data: { uri: `at://${p.repo}/${p.collection}/${p.rkey}`, cid: "c", value: v } };
          },
          putRecord: async (p: { repo: string; collection: string; rkey: string; record: Rec }) => {
            ops.push(`repo.put`);
            if (fail.repoPut) throw boom();
            coll("repo", p.collection).set(p.rkey, p.record);
            return { data: { uri: `at://${p.repo}/${p.collection}/${p.rkey}`, cid: "c" } };
          },
          createRecord: async (p: { repo: string; collection: string; rkey: string; record: Rec }) => {
            ops.push(`repo.create`);
            coll("repo", p.collection).set(p.rkey, p.record);
            return { data: { uri: `at://${p.repo}/${p.collection}/${p.rkey}`, cid: "c" } };
          },
        },
        space: {
          getRecord: async (p: { space: string; collection: string; rkey: string }) => {
            if (fail.noFriendsSpace && p.space === FRIENDS) throw Object.assign(new Error("no space"), { status: 400, error: "RepoNotFound" });
            const v = coll(p.space, p.collection).get(p.rkey);
            if (!v) throw Object.assign(new Error("nf"), { status: 400, error: "RecordNotFound" });
            return { data: { cid: "c", value: v } };
          },
          putRecord: async (p: { space: string; repo: string; collection: string; rkey: string; record: Rec }) => {
            ops.push(`${tag(p.space)}.put`);
            if (fail.put === tag(p.space)) throw boom();
            coll(p.space, p.collection).set(p.rkey, p.record);
            return { data: { uri: `${p.space}/${p.repo}/${p.collection}/${p.rkey}`, cid: "c" } };
          },
          deleteRecord: async (p: { space: string; collection: string; rkey: string }) => {
            ops.push(`${tag(p.space)}.delete`);
            if (fail.delete === tag(p.space)) throw boom();
            coll(p.space, p.collection).delete(p.rkey);
            return { data: {} };
          },
        },
      },
    },
  };
  return { agent: agent as never, coll, ops };
}

const ROUTE: NotesRoute = { write: "inline", spaceUri: DIARY, choice: true, friends: { spaceUri: FRIENDS, access: "ok" } };
const NO_FRIENDS: NotesRoute = { write: "inline", spaceUri: DIARY, choice: true, friends: { spaceUri: FRIENDS, access: "reauth" } };

console.log("write ordering: create");
{
  const pds = fakePds();
  const meta: (Rec | null)[] = [];
  await createWithPrivateNote({
    agent: pds.agent,
    did: OWNER,
    spaceUri: FRIENDS,
    rkey: "3f1",
    text: "for friends",
    log: { tmdbId: "1399", mediaType: "tv", season: 1, episode: 1 },
    writePublic: async () => {
      pds.ops.push("public");
      return null;
    },
    onRecord: (_k, v) => meta.push(v),
  });
  check("friends note written before anything public", pds.ops.join() === "friends.put,public", pds.ops);
  check("the note record carries show/season/episode for the metadata index", noteMeta(meta[0])?.tmdbId === "1399" && noteMeta(meta[0])?.season === 1 && noteMeta(meta[0])?.episode === 1);
  const pds2 = fakePds({ put: "friends" });
  let publicRan = false;
  const e = await caught(() =>
    createWithPrivateNote({ agent: pds2.agent, did: OWNER, spaceUri: FRIENDS, rkey: "3f2", text: "x", log: { tmdbId: "1" }, writePublic: async () => (publicRan = true) }),
  );
  check("friends write fails: nothing public written", e !== null && !publicRan);
}

console.log("write ordering: edit across homes");
{
  const seed = (pds: ReturnType<typeof fakePds>, home: "public" | "friends" | "private", text = "old") => {
    const log: Rec = { $type: LOG_COLLECTION, tmdbId: "1399", mediaType: "tv", season: 1, episode: 2, createdAt: "2026-12-01T00:00:00Z" };
    if (home === "public") log.note = text;
    pds.coll("repo", LOG_COLLECTION).set("3k1", log);
    if (home !== "public") pds.coll(home === "friends" ? FRIENDS : DIARY, NOTE_COLLECTION).set("3k1", { text, tmdbId: "1399", createdAt: "2026-12-01T00:00:00Z" });
  };
  const log = (pds: ReturnType<typeof fakePds>) => pds.coll("repo", LOG_COLLECTION).get("3k1")!;
  const has = (pds: ReturnType<typeof fakePds>, s: string) => pds.coll(s, NOTE_COLLECTION).has("3k1");
  const edit = (pds: ReturnType<typeof fakePds>, note: string, visibility?: "public" | "friends" | "private", notes: NotesRoute = ROUTE) =>
    editLog({ agent: pds.agent, did: OWNER, diary: PUBLIC_REPO, notes, rkey: "3k1", edit: { note, visibility } });

  let p = fakePds();
  seed(p, "public");
  let r = await edit(p, "now friends", "friends");
  check("public -> friends: friends written, then the public note dropped", p.ops.join() === "friends.put,repo.put" && !("note" in log(p)) && has(p, FRIENDS) && r.noteFriends && !r.notePrivate, p.ops);

  p = fakePds();
  seed(p, "friends");
  r = await edit(p, "now private", "private");
  check("friends -> private: private first, then the friends copy deleted", p.ops.join() === "diary.put,friends.delete" && has(p, DIARY) && !has(p, FRIENDS) && r.notePrivate, p.ops);

  p = fakePds();
  seed(p, "private");
  r = await edit(p, "share it", "friends");
  check("private -> friends: friends written, private deleted", p.ops.join() === "friends.put,diary.delete" && has(p, FRIENDS) && !has(p, DIARY) && r.noteFriends, p.ops);

  p = fakePds();
  seed(p, "friends");
  r = await edit(p, "everyone", "public");
  check("friends -> public: friends copy deleted BEFORE the public write", p.ops.join() === "friends.delete,repo.put" && log(p).note === "everyone" && !has(p, FRIENDS), p.ops);

  p = fakePds();
  seed(p, "friends");
  r = await edit(p, "edited");
  check("friends note edited without a choice: stays friends, no public write", p.ops.join() === "friends.put" && r.noteFriends && (p.coll(FRIENDS, NOTE_COLLECTION).get("3k1")!.createdAt === "2026-12-01T00:00:00Z"), p.ops);

  p = fakePds();
  seed(p, "friends");
  r = await edit(p, "");
  check("clear a friends note: deleted, nothing public written", p.ops.join() === "friends.delete" && !has(p, FRIENDS) && r.note === null, p.ops);

  p = fakePds({ put: "diary" });
  seed(p, "friends");
  let e = await caught(() => edit(p, "private please", "private"));
  check("friends -> private, private write fails: friends copy untouched", e !== null && has(p, FRIENDS) && !p.ops.includes("friends.delete"), p.ops);

  p = fakePds({ delete: "friends" });
  seed(p, "friends");
  e = await caught(() => edit(p, "private please", "private"));
  check("friends -> private, friends delete fails: private write undone, refused", e instanceof PrivateNoteError && (e as Error).message === MOVE_FAILED && !has(p, DIARY) && has(p, FRIENDS), p.ops);

  p = fakePds({ repoPut: true });
  seed(p, "friends", "orig");
  e = await caught(() => edit(p, "everyone", "public"));
  check("friends -> public, public write fails: the friends note is put back", e !== null && p.coll(FRIENDS, NOTE_COLLECTION).get("3k1")?.text === "orig", p.ops);

  p = fakePds();
  seed(p, "public");
  e = await caught(() => edit(p, "friends please", "friends", NO_FRIENDS));
  check("Friends without the grant on edit: refused, nothing written", e instanceof PrivateNoteError && (e as PrivateNoteError).reauth === "friends" && p.ops.length === 0 && log(p).note === "old", p.ops);

  p = fakePds();
  seed(p, "public");
  const noAccess: NotesRoute = { write: "friends", spaceUri: null, friends: { spaceUri: FRIENDS, access: "unavailable" } };
  r = await edit(p, "kept public", undefined, noAccess);
  check("friends default without access: an already-public note is edited in place", log(p).note === "kept public" && !r.noteFriends);
  p = fakePds();
  p.coll("repo", LOG_COLLECTION).set("3k1", { $type: LOG_COLLECTION, tmdbId: "1", createdAt: "2026-12-01T00:00:00Z" });
  e = await caught(() => edit(p, "new words", undefined, noAccess));
  check("friends default without access: a NEW note on a log is refused, not made public", e instanceof PrivateNoteError && p.ops.length === 0 && !("note" in log(p)));

  p = fakePds({ noFriendsSpace: true });
  seed(p, "public");
  r = await edit(p, "edited, still public");
  check("no friends space yet (never wrote one): edits still work", log(p).note === "edited, still public" && !r.noteFriends, p.ops);

  p = fakePds({ put: "friends" });
  seed(p, "public");
  e = await caught(() => edit(p, "to friends", "friends"));
  check("friends write fails: says friends-only space, nothing public changed", e instanceof PrivateNoteError && /friends-only space/.test((e as Error).message) && log(p).note === "old", p.ops);

  p = fakePds();
  seed(p, "friends");
  const gone: string[] = [];
  await deleteNoteAfterLog({ agent: p.agent, did: OWNER, notes: ROUTE, diary: PUBLIC_REPO, rkey: "3k1", onFriendsNote: (k, v) => v === null && gone.push(k) });
  check("log deleted: its friends note goes too, the index told", !has(p, FRIENDS) && gone.join() === "3k1");
}

console.log("overlay");
{
  const items = [{ rkey: "a", note: "pub" }, { rkey: "b" }, { rkey: "c" }];
  const f = overlayFriendsNotes(items, new Map([["b", "for friends"], ["c", "both"]]));
  const both = overlayNotes(f, new Map([["c", "private"]]));
  check("friends overlay marks noteFriends", f[1].note === "for friends" && f[1].noteFriends === true && !f[0].noteFriends);
  check("private wins over friends", both[2].note === "private" && both[2].notePrivate === true);
}

// --- the metadata index ------------------------------------------------------------

console.log("metadata index, render-time mutual check, no text in SQLite");
{
  const st = openStore(":memory:");
  const V = did(1), A = did(2), B = did(3), C = did(4);
  const follow = (from: string, to: string) =>
    st.applyUpsert(from, "at.stim.tv.follow", to, `c-${from}-${to}`, "repo", { $type: "at.stim.tv.follow", subject: to, createdAt: "2026-12-07T00:00:00Z" });
  const unfollow = (from: string, to: string) => st.applyDelete(from, "at.stim.tv.follow", to);
  follow(V, A); follow(A, V); // mutual
  follow(V, B); // one way
  follow(C, V); follow(V, C); // mutual
  const meta = (tmdbId: string, s: number, e: number, ms: number) => ({ tmdbId, season: s, episode: e, updatedMs: ms });
  st.setFriendNote(A, "a1", meta("1399", 1, 1, 100));
  st.setFriendNote(A, "a2", meta("1399", 1, 2, 300));
  st.setFriendNote(B, "b1", meta("1399", 1, 1, 200));
  st.setFriendNote(C, "c1", meta("1399", 2, 1, 400));
  st.setFriendNote(V, "v1", meta("1399", 1, 1, 500));
  const ep = st.friendNotesForViewer(V, { tmdbId: "1399", season: 1, episode: 1 }, 10);
  check("episode: mutuals only (not the one-way follow, not the viewer)", ep.map((r) => r.rkey).join() === "a1", ep);
  const show = st.friendNotesForViewer(V, { tmdbId: "1399" }, 10);
  check("show: newest first across mutuals", show.map((r) => r.rkey).join() === "c1,a2,a1", show);
  check("season filter", st.friendNotesForViewer(V, { tmdbId: "1399", season: 2 }, 10).map((r) => r.rkey).join() === "c1");
  check("tvMutual both ways", st.tvMutual(V, A) && st.tvMutual(A, V) && !st.tvMutual(V, B));
  check("desired members = mutuals", st.tvMutualsAll(V, 100).sort().join() === [A, C].sort().join());
  unfollow(A, V);
  check("A unfollows V: A's notes hidden from the next query", st.friendNotesForViewer(V, { tmdbId: "1399" }, 10).map((r) => r.rkey).join() === "c1" && !st.tvMutual(V, A));
  unfollow(V, C);
  check("V unfollows C: hidden too", st.friendNotesForViewer(V, { tmdbId: "1399" }, 10).length === 0);
  st.replaceFriendNotes(A, [{ rkey: "a3", tmdbId: "5", season: 1, episode: 1, updatedMs: 1 }], new Set(["a2"]), 999);
  const left = (st as unknown as { friendNotesForViewer: typeof st.friendNotesForViewer });
  void left;
  follow(A, V);
  const after = st.friendNotesForViewer(V, { tmdbId: "1399" }, 10).map((r) => r.rkey);
  check("re-list replaces an author's rows, keeping ones written meanwhile", after.join() === "a2" && st.friendNotesForViewer(V, { tmdbId: "5" }, 10).length === 1, after);
  st.setFriendNote(A, "a2", null);
  check("write-through delete", st.friendNotesForViewer(V, { tmdbId: "1399" }, 10).length === 0);
  st.setFriendSpace(A, { createdAt: 5, members: 2, syncedAt: 6 });
  st.setFriendSpace(A, { createdAt: 9, pendingSince: 7 });
  const fs1 = st.friendSpace(A);
  check("space state: createdAt kept from the first time; pending set", fs1?.createdAt === 5 && fs1.members === 2 && fs1.pendingSince === 7);
  check("counts", JSON.stringify(st.friendSpaceCounts()) === JSON.stringify({ spaces: 1, pending: 1, notes: 4 }));

  // No text column anywhere in the friends tables (schema, not just usage).
  const db = (st as unknown as { file: string }).file;
  void db;
  const store = src("src/lib/appview/store.ts");
  const mig = store.slice(store.indexOf("CREATE TABLE friend_notes"), store.indexOf("CREATE TABLE friend_spaces") + 400);
  const cols = [...mig.matchAll(/^\s+([a-z_]+) (TEXT|INTEGER)/gm)].map((m) => m[1]);
  check("friend_notes / friend_spaces columns hold no text", cols.length >= 10 && !cols.some((c) => /text|note$|body|content/.test(c)), cols);
  check("setFriendNote takes metadata only (no text parameter)", /setFriendNote\(\s*did: string,\s*rkey: string,\s*meta: \{ tmdbId: string; season: number \| null; episode: number \| null; updatedMs: number \} \| null/.test(src("src/lib/appview/friendNotesStore.ts")));
  const server = src("src/lib/friendsNotes/server.ts");
  check("a friends note whose log is gone is kept off pages and out of the re-list", /!st\.hasWatch\(r\.did, r\.rkey\)\) continue;/.test(server) && /rows\.filter\(\(r\) => st\.hasWatch\(did, r\.rkey\)\)/.test(server) && /recordFriendsNoteWrite\(did, rkey, null\)/.test(src("src/app/api/log/watch/route.ts")));
  check("server.ts never hands note text to the store", !/setFriendNote\([^)]*text/.test(server) && !/replaceFriendNotes\([^)]*texts/.test(server));
  check("noteMeta carries no text", !("text" in (noteMeta({ text: "secret", tmdbId: "1", createdAt: "2026-01-01T00:00:00Z" }) ?? {})));
  check("noteMeta: no text, nothing to index", noteMeta({ tmdbId: "1" }) === null && noteTextOf({ text: "  " }) === null);
  check("logs carry error names only (no DIDs, no text)", !/console\.(warn|error|info)\([^)]*(viewer|author|text|did)\b/.test(server.replace(/\/\/.*$/gm, "")));
}

// --- render selection ----------------------------------------------------------------

console.log("render selection");
{
  const rows = Array.from({ length: 20 }, (_, i) => ({ did: did(i % 8), rkey: `r${i}`, season: 1, episode: 1, updatedMs: 100 - i }));
  const sel = selectForRender(rows, { viewer: did(99), isMutual: (d) => d !== did(3), cached: (d) => d === did(0) });
  check("≤ 5 authors fetched per render (cached ones free)", sel.fetch.length === 5 && !sel.fetch.includes(did(0)), sel.fetch);
  check("unmutual author dropped at render time", !sel.rows.some((r) => r.did === did(3)));
  check("rows only from cached or fetched authors, ≤ 10, more flagged", sel.rows.length === 10 && sel.rows.every((r) => r.did === did(0) || sel.fetch.includes(r.did)) && sel.more, sel.rows.length);
  const own = selectForRender([{ did: did(99), rkey: "x", season: 1, episode: 1, updatedMs: 1 }], { viewer: did(99), isMutual: () => true, cached: () => true });
  check("the viewer's own rows never come back as a friend's", own.rows.length === 0);
  const gate = createGate(2);
  let peak = 0;
  await Promise.all(Array.from({ length: 6 }, () => gate.run(async () => { peak = Math.max(peak, gate.active); await new Promise((r) => setTimeout(r, 5)); })));
  check("concurrency gate holds", peak === 2);
  check("budgets: 1.5 s render, text ≤ 10 min, ≤ 5 authors", LIMITS.renderBudgetMs === 1500 && LIMITS.textTtlMs <= 10 * 60_000 && LIMITS.ownTextTtlMs <= 10 * 60_000 && LIMITS.fetchAuthorsPerRender === 5);
}

// --- scopes and lexicons ---------------------------------------------------------------

function SPACES_FRIENDS_SCOPE(): string {
  return [
    "atproto",
    "space:at.stim.tv.diary?authority=*&skey=diary&collection=at.stim.tv.log&collection=at.stim.tv.note&manage=create&manage=update&manage=delete",
    `space:${FRIENDS_SPACE_TYPE}?authority=*&skey=${FRIENDS_SPACE_KEY}&collection=${NOTE_COLLECTION_NSID}&manage=create&manage=update&manage=delete`,
    "repo:at.stim.tv.log",
  ].join(" ");
}
console.log("scopes: friends grant, against @atproto/oauth-scopes");
{
  check("a token with the friends entry has the grant", scopeHasFriendsGrant(SPACES_FRIENDS_SCOPE(), OWNER));
  check("the grant tvlog holds today (diary + watchlist) does not", !scopeHasFriendsGrant(OLD_SPACES_GRANT, OWNER));
  check("transition:generic does", scopeHasFriendsGrant("atproto transition:generic", OWNER));
  check("default client never does", !scopeHasFriendsGrant(OAUTH_SCOPE, OWNER));
  // Compare the hand-written matcher with the library on a grid of targets.
  const tokens = [
    SPACES_FRIENDS_SCOPE().split(" ")[2],
    `space:${FRIENDS_SPACE_TYPE}?authority=${OWNER}&skey=friends&collection=${NOTE_COLLECTION_NSID}&action=read`,
    `space:${FRIENDS_SPACE_TYPE}?skey=friends&collection=*`,
    `space:*?authority=*&manage=update`,
    `space:${FRIENDS_SPACE_TYPE}?authority=*&skey=other&collection=${NOTE_COLLECTION_NSID}`,
  ];
  let agree = 0, total = 0;
  const bad: unknown[] = [];
  for (const tok of tokens) {
    const lib = SpacePermission.fromString(tok);
    for (const authority of [OWNER, did(5)]) {
      for (const skey of ["friends", "other"]) {
        const targets = [
          { action: "read" as const },
          { action: "create" as const, collection: NOTE_COLLECTION_NSID },
          { action: "delete" as const, collection: "at.stim.tv.log" },
          { manage: "update" as const },
          { manage: "create" as const },
        ];
        for (const t of targets) {
          const target = { spaceType: FRIENDS_SPACE_TYPE, authority, skey, ...t };
          const mine = scopeAllowsSpace(tok, target as never);
          const theirs = lib ? lib.matches(target as never) : false;
          total++;
          if (mine === theirs) agree++;
          else bad.push({ tok, target, mine, theirs });
        }
      }
    }
  }
  check(`scopeAllowsSpace agrees with SpacePermission.matches (${agree}/${total})`, agree === total, bad.slice(0, 3));

  const perms = JSON.parse(src("lexicons/at.stim.tv.permissions.json"));
  const entry = perms.defs.main.permissions.find((p: { spaceType?: string }) => p.spaceType === FRIENDS_SPACE_TYPE);
  // The list collections joined later (per-list visibility, scripts/list-visibility-check.ts), then likes (scripts/likes-check.ts), then replies (scripts/replies-check.ts).
  check("permission set: friends entry (any authority, skey friends, note (+ lists, likes, replies), read/create/update/delete, manage c/u/d)",
    entry && entry.resource === "space" && entry.authority === "*" && entry.skey === "friends" && entry.collection.join() === `${NOTE_COLLECTION_NSID},at.stim.tv.list,at.stim.tv.listItem,at.stim.tv.like,at.stim.tv.reply` &&
      entry.action.join() === "read,create,update,delete" && entry.manage.join() === "create,update,delete", entry);
  check("permission set: diary and watchlist entries unchanged", perms.defs.main.permissions.some((p: { spaceType?: string }) => p.spaceType === "at.stim.tv.diary") && perms.defs.main.permissions.some((p: { spaceType?: string }) => p.spaceType === "at.stim.tv.watchlist"));
  const lex = JSON.parse(src("lexicons/at.stim.tv.friends.json"));
  check("at.stim.tv.friends: a space type, key literal:friends, holds at.stim.tv.note (and the friends lists, likes, replies)", lex.id === FRIENDS_SPACE_TYPE && lex.defs.main.type === "space" && lex.defs.main.key === "literal:friends" && lex.defs.main.collections.join() === `${NOTE_COLLECTION_NSID},at.stim.tv.list,at.stim.tv.listItem,at.stim.tv.like,at.stim.tv.reply`);
  const settings = JSON.parse(src("lexicons/at.stim.tv.settings.json"));
  check("settings: noteVisibility knows friends", settings.defs.main.record.properties.noteVisibility.knownValues.join() === "public,friends,private");
  // Sign-in is untouched by the new entry: the client strings are the same.
  check("no client scope string changed (the include carries the new entry)", SPACES_OAUTH_SCOPE.includes("include:at.stim.tv.permissions") && clientScopes("spaces").fallbacks.includes(PREVIOUS_SPACES_OAUTH_SCOPE) && !SPACES_OAUTH_SCOPE.includes(FRIENDS_SPACE_TYPE));
  check("NOTE_COLLECTION matches", NOTE_COLLECTION === NOTE_COLLECTION_NSID);
}

console.log("wiring (source)");
{
  const reader = src("src/lib/friendsNotes/server.ts");
  check("reads use the viewer's own session + safeFetch transport, never the author's", /SpaceCredentialManager\.create\(viewerAgent, viewer, transport\)/.test(reader) && /guardedRequestJson/.test(reader) && !/agentForDid\(opts\.viewer\)|agentForDid\(author\)/.test(reader));
  check("the read re-checks mutuality after fetching", (reader.match(/isMutual\(r\.did\)/g) ?? []).length >= 1 && /tvMutual\(opts\.viewer, did\)/.test(reader));
  check("a viewer without access sees none (needsGrant), no author-session read", /if \(opts\.access !== "ok"\) return \{ \.\.\.EMPTY, needsGrant: opts\.access === "reauth" \}/.test(reader));
  const pages = ["src/app/show/[tmdbId]/page.tsx", "src/app/show/[tmdbId]/season/[season]/page.tsx", "src/app/show/[tmdbId]/season/[season]/episode/[episode]/page.tsx"];
  check("show/season/episode pages render their Notes section (friends' notes inside, a hard budget) in its own null-fallback Suspense", pages.every((p) => /<Suspense fallback=\{null\}>\s*<NotesHere /.test(src(p))));
  const svc = src("src/lib/appview/service.ts");
  check("follow changes (stream + write-through) reach the member sync", (svc.match(/followChanged\(/g) ?? []).length >= 4);
  check("POST /api/log ensures the friends space before writing", /ensureFriendsSpaceFor\(agent, did\)/.test(src("src/app/api/log/route.ts")));
  // The routes answer a PrivateNoteError through src/lib/route.ts errorResponse.
  const routeLib = src("src/lib/route.ts").replace(/\/\/.*$/gm, "");
  check("routes pass reauth in the body, never the global X-Tvlog-Reauth header", !/X-Tvlog-Reauth|REAUTH_HEADER/i.test(routeLib) && /reauth: err\.reauth/.test(routeLib) && ["src/app/api/log/route.ts", "src/app/api/log/note/route.ts", "src/app/api/log/watch/route.ts"].every((p) => !/X-Tvlog-Reauth/i.test(src(p).replace(/\/\/.*$/gm, "")) && /errorResponse\(err, \[PrivateNoteError\]\)/.test(src(p))));
}

console.error = realError;
if (failures > 0) {
  console.log(`\n${failures} check(s) FAILED`);
  process.exit(1);
}
console.log("\nall friends-notes checks passed");
