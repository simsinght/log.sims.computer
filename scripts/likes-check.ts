/**
 * Standalone checks for likes on notes (at.stim.tv.like): the record key
 * (deterministic from the subject), record validation, where a like goes
 * (public repo vs the liker's friends space; never a public record for a
 * friends-only note), who sees which counts and likers, unlike and the
 * delete cascade in the index, hostile input on the network socket, and the
 * wiring in the source. No network, no accounts. Run with
 * `node scripts/likes-check.ts` (Node >= 22.18). Exits non-zero on any
 * failed check.
 */
import fs from "node:fs";
import path from "node:path";
import {
  LIKE_COLLECTION,
  NETWORK_LIKES_PER_LIKER,
  buildLikeRecord,
  likeHome,
  likeRkey,
  likeRkeyFor,
  likeView,
  logUri,
  parseLikeSubject,
  parseLogUri,
  toLike,
  type LikeRow,
} from "../src/lib/likes.ts";
import { deleteLike, likeDest, putLike } from "../src/lib/atproto/likes.ts";
import { PUBLIC_REPO } from "../src/lib/atproto/write.ts";
import { openStore, type Store } from "../src/lib/appview/store.ts";
import { createFriends } from "../src/lib/friends/core.ts";
import type { JetEvent } from "../src/lib/appview/jetstream.ts";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

const root = new URL("../", import.meta.url).pathname;
const src = (p: string) => fs.readFileSync(path.join(root, p), "utf8");

const RKEY_RE = /^[A-Za-z0-9._:~-]{1,512}$/;
const A = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa"; // author
const B = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb"; // liker (a mutual)
const C = "did:plc:cccccccccccccccccccccccc"; // another viewer
const D = "did:plc:dddddddddddddddddddddddd";
const WEB = "did:web:tv.example.com";
const LOG = "3lzaaaaaaaaa2";
const CID = "bafyreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku";
const T0 = Date.parse("2026-12-10T12:00:00Z");

console.log("record key: deterministic from the subject");
{
  const k = likeRkeyFor(A, LOG);
  check("26 characters, in the record-key grammar", k.length === 26 && RKEY_RE.test(k) && /^[a-z2-7]+$/.test(k), k);
  check("the same subject, the same key (liking is an idempotent put)", likeRkeyFor(A, LOG) === k && likeRkey(logUri(A, LOG)) === k);
  check("a fixed vector (the key never drifts between releases)", likeRkey("at://did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/at.stim.tv.log/3lzaaaaaaaaa2") === k && k === "mpcbaab23c2zhnz72yayfwepq4", k);
  const keys = new Set([likeRkeyFor(A, LOG), likeRkeyFor(B, LOG), likeRkeyFor(A, "3lzaaaaaaaaa3"), likeRkeyFor(WEB, LOG)]);
  check("distinct subjects, distinct keys", keys.size === 4);
  check("the subject's at-uri", logUri(A, LOG) === `at://${A}/at.stim.tv.log/${LOG}`);
  check("parseLogUri round-trips", JSON.stringify(parseLogUri(logUri(A, LOG))) === JSON.stringify({ author: A, rkey: LOG }));
  for (const bad of [
    `at://${A}/at.stim.tv.note/${LOG}`,
    `at://${A}/at.stim.tv.log/${LOG}/x`,
    `at://not-a-did/at.stim.tv.log/${LOG}`,
    `at:space/${A}/at.stim.tv.friends/friends/${A}/at.stim.tv.note/${LOG}`,
    `https://${A}/at.stim.tv.log/${LOG}`,
    `at://${A}/at.stim.tv.log/..`,
    42,
    null,
  ]) {
    check(`parseLogUri refuses ${JSON.stringify(bad)}`, parseLogUri(bad) === null);
  }
}

console.log("record shape and validation (hostile input)");
{
  const now = new Date(T0);
  const rec = buildLikeRecord({ uri: logUri(A, LOG), cid: CID }, now);
  check("record: $type, subject (strongRef), createdAt only", JSON.stringify(rec) === JSON.stringify({ $type: LIKE_COLLECTION, subject: { uri: logUri(A, LOG), cid: CID }, createdAt: now.toISOString() }));
  const k = likeRkeyFor(A, LOG);
  check("toLike accepts it", JSON.stringify(toLike(k, rec, T0)) === JSON.stringify({ author: A, rkey: LOG, createdMs: T0 }));
  check("a key that isn't the subject's is ignored", toLike(likeRkeyFor(A, "3lzaaaaaaaaa3"), rec, T0) === null);
  check("a key of the wrong length is ignored", toLike(`${k}x`, rec, T0) === null && toLike(42, rec, T0) === null);
  for (const [label, value] of [
    ["no subject", { createdAt: now.toISOString() }],
    ["subject not an object", { subject: "x" }],
    ["subject an array", { subject: [] }],
    ["no cid", { subject: { uri: logUri(A, LOG) } }],
    ["odd cid", { subject: { uri: logUri(A, LOG), cid: "<script>" } }],
    ["a note's space uri", { subject: { uri: `at:space/${A}/at.stim.tv.friends/friends/${A}/at.stim.tv.note/${LOG}`, cid: CID } }],
    ["another collection", { subject: { uri: `at://${A}/app.bsky.feed.post/${LOG}`, cid: CID } }],
    ["not an object", "like"],
    ["null", null],
  ] as const) {
    check(`toLike refuses: ${label}`, toLike(k, value, T0) === null);
  }
  const future = buildLikeRecord({ uri: logUri(A, LOG), cid: CID }, new Date(T0 + 86_400_000));
  check("a future createdAt is clamped to when it was seen", toLike(k, future, T0)?.createdMs === T0);
  check("no createdAt: dated when seen", toLike(k, { subject: { uri: logUri(A, LOG), cid: CID } }, T0)?.createdMs === T0);
}

console.log("the API's subject");
{
  check("a note: author + rkey + audience", JSON.stringify(parseLikeSubject({ author: A, rkey: LOG, audience: "friends" }, B, true)) === JSON.stringify({ ok: true, author: A, rkey: LOG, audience: "friends" }));
  check("not your own note", !parseLikeSubject({ author: B, rkey: LOG, audience: "public" }, B, true).ok);
  check("a like needs an audience", !parseLikeSubject({ author: A, rkey: LOG }, B, true).ok);
  check("an unlike doesn't", parseLikeSubject({ author: A, rkey: LOG }, B, false).ok);
  check("only public / friends (never private)", !parseLikeSubject({ author: A, rkey: LOG, audience: "private" }, B, true).ok);
  check("a bad DID or rkey", !parseLikeSubject({ author: "x", rkey: LOG, audience: "public" }, B, true).ok && !parseLikeSubject({ author: A, rkey: "../x", audience: "public" }, B, true).ok);
}

console.log("where a like goes: public repo vs the liker's friends space");
{
  check("a public note's like: the public repo", likeHome("public") === "public" && likeDest(B, "public") === PUBLIC_REPO);
  const d = likeDest(B, "friends");
  check(
    "a friends-only note's like: the LIKER's own friends space",
    likeHome("friends") === "friends" && d.kind === "space" && d.spaceUri === `at:space/${B}/at.stim.tv.friends/friends`,
    d,
  );
  // A fake agent: which XRPC method each write used.
  const calls: string[] = [];
  const agent = {
    com: {
      atproto: {
        repo: {
          putRecord: async (p: { repo: string; collection: string; rkey: string }) => {
            calls.push(`repo.put ${p.repo} ${p.collection} ${p.rkey}`);
            return { data: { uri: `at://${p.repo}/${p.collection}/${p.rkey}`, cid: CID }, headers: {} };
          },
          deleteRecord: async (p: { repo: string; collection: string; rkey: string }) => {
            calls.push(`repo.delete ${p.repo} ${p.collection} ${p.rkey}`);
            return { data: {}, headers: {} };
          },
        },
        space: {
          putRecord: async (p: { space: string; repo: string; collection: string; rkey: string }) => {
            calls.push(`space.put ${p.space} ${p.repo} ${p.collection} ${p.rkey}`);
            return { data: { uri: `${p.space}/${p.repo}/${p.collection}/${p.rkey}`, cid: CID }, headers: {} };
          },
          deleteRecord: async (p: { space: string; repo: string; collection: string; rkey: string }) => {
            calls.push(`space.delete ${p.space} ${p.repo} ${p.collection} ${p.rkey}`);
            return { data: {}, headers: {} };
          },
        },
      },
    },
  } as never;
  const k = likeRkeyFor(A, LOG);
  await putLike(agent, B, "friends", { author: A, rkey: LOG, cid: CID }, new Date(T0));
  await deleteLike(agent, B, "friends", { author: A, rkey: LOG });
  check(
    "a friends-only like is written and deleted in the friends space only (never repo.putRecord)",
    calls.join("|") === [`space.put at:space/${B}/at.stim.tv.friends/friends ${B} ${LIKE_COLLECTION} ${k}`, `space.delete at:space/${B}/at.stim.tv.friends/friends ${B} ${LIKE_COLLECTION} ${k}`].join("|"),
    calls,
  );
  calls.length = 0;
  await putLike(agent, B, "public", { author: A, rkey: LOG, cid: CID }, new Date(T0));
  await deleteLike(agent, B, "public", { author: A, rkey: LOG });
  check("a public like: the liker's public repo, same key", calls.join("|") === [`repo.put ${B} ${LIKE_COLLECTION} ${k}`, `repo.delete ${B} ${LIKE_COLLECTION} ${k}`].join("|"), calls);
  // The server: the home comes from the audience the viewer saw, and the
  // friends route is checked before anything is written.
  const server = src("src/lib/likesServer.ts");
  check("likesServer: the home is likeHome(audience)", /const home = likeHome\(subject\.audience\)/.test(server));
  check("likesServer: a like new to the index notifies, whatever indexed it first (the friends-space re-read can race the write)", /if \(prior === null\) notifyLike/.test(server));
  check("likesServer: a friends-only like needs the note readable with the viewer's credential", /friendNoteReadable\(agent, viewer, subject\.author, subject\.rkey\)/.test(server));
  check("likesServer: a public like needs a public note (index or one read of the log)", /publicNoteCid\(subject\.author, subject\.rkey\)/.test(server) && /typeof note === "string" && note\.trim\(\)/.test(server));
  check("likesServer: refuses without the grant, never falls back to the other home", /throw new LikeError\(LIKE_REAUTH_MESSAGE, 403/.test(server) && !/likeDest\(/.test(server));
  check("only atproto/likes.ts writes the collection", walk("src").filter((f) => /putRecord|deleteRecord/.test(src(f)) && src(f).includes("LIKE_COLLECTION")).join() === path.join("src", "lib", "atproto", "likes.ts"));
}

console.log("who sees what (likeView)");
{
  const rows: LikeRow[] = [
    { liker: B, visibility: "friends", createdMs: T0 },
    { liker: C, visibility: "public", createdMs: T0 - 1 },
    { liker: D, visibility: "public", createdMs: T0 - 2 },
  ];
  const author = likeView(A, A, "public", rows);
  check("the author: every like, and who; can't like their own", author.count === 3 && author.canList && !author.canLike && !author.liked);
  check("the author of a friends-only note: every like, and who", likeView(A, A, "friends", rows).count === 3 && likeView(A, A, "friends", rows).canList);
  const c = likeView(C, A, "public", rows);
  check("someone else on a public note: the public count only, not who", c.count === 2 && !c.canList && c.canLike && c.liked);
  const bFriends = likeView(B, A, "friends", rows);
  check("someone else on a friends-only note: only their own heart (no count)", bFriends.count === null && bFriends.liked && !bFriends.canList && bFriends.canLike);
  const dFriends = likeView(D, A, "friends", rows);
  check("a friend who liked publicly still sees no count on a friends-only note", dFriends.count === null && dFriends.liked);
  const e = likeView("did:plc:eeeeeeeeeeeeeeeeeeeeeeee", A, "friends", rows);
  check("a friend who didn't like it: nothing at all about others", e.count === null && !e.liked);
  check("nobody liked it: 0 for the author, no list", likeView(A, A, "public", []).count === 0 && !likeView(A, A, "public", []).canList);
}

console.log("the index: like, unlike, cascade");
{
  const s = openStore(":memory:");
  const k = likeRkeyFor(A, LOG);
  check("a like goes in", s.likeUpsert({ liker: B, author: A, rkey: LOG, visibility: "friends", likeRkey: k, createdMs: T0, now: T0 }) === "inserted");
  check("again: no new row (idempotent)", s.likeUpsert({ liker: B, author: A, rkey: LOG, visibility: "friends", likeRkey: k, createdMs: T0, now: T0 }) === "updated");
  s.likeUpsert({ liker: C, author: A, rkey: LOG, visibility: "public", likeRkey: k, createdMs: T0 + 1, now: T0 });
  check("likeOf says where each lives", s.likeOf(B, A, LOG) === "friends" && s.likeOf(C, A, LOG) === "public" && s.likeOf(D, A, LOG) === null);
  const rows = s.likesFor([{ author: A, rkey: LOG }]).get(`${A}/${LOG}`) ?? [];
  check("likesFor: both, newest first", rows.map((r) => r.liker).join() === [C, B].join());
  check("a friends row holds DIDs, keys and times only (no text column)", tableColumns("note_likes").join() === "author,rkey,liker,visibility,like_rkey,created_ms,indexed_at");
  check("unlike removes it and says where it was", s.likeDelete(B, A, LOG)?.visibility === "friends" && s.likeOf(B, A, LOG) === null);
  check("unlike again: nothing", s.likeDelete(B, A, LOG) === null);
  check("a socket delete by key finds a public like", JSON.stringify(s.likeDeleteByKey(C, k)) === JSON.stringify({ author: A, rkey: LOG }));
  s.likeUpsert({ liker: B, author: A, rkey: LOG, visibility: "friends", likeRkey: k, createdMs: T0, now: T0 });
  check("a socket delete by key never touches a friends-space like", s.likeDeleteByKey(B, k) === null && s.likeOf(B, A, LOG) === "friends");
  s.likeUpsert({ liker: C, author: A, rkey: LOG, visibility: "public", likeRkey: k, createdMs: T0, now: T0 });
  s.likeUpsert({ liker: C, author: A, rkey: "3lzaaaaaaaaa3", visibility: "public", likeRkey: likeRkeyFor(A, "3lzaaaaaaaaa3"), createdMs: T0, now: T0 });
  s.upsertAccount({ did: A, handle: null, pds: null, routing: "public", diarySpace: null, watchlistSpace: null });
  s.notifyAdd({ recipient: A, kind: "like", actor: C, subject: LOG, now: T0 });
  check("deleting the note (or log) removes its likes", s.likesDeleteSubject(A, LOG) === 2 && s.likeOf(B, A, LOG) === null && s.likeOf(C, A, LOG) === null);
  check("...and the like notifications about it", s.notificationsPage(A, null, 10).length === 0);
  check("...and nothing else", s.likeOf(C, A, "3lzaaaaaaaaa3") === "public");
  // A friends-space re-read replaces only the liker's friends rows.
  s.likeUpsert({ liker: B, author: A, rkey: "3lzaaaaaaaaa4", visibility: "friends", likeRkey: "x", createdMs: T0, now: T0 });
  s.likeUpsert({ liker: B, author: D, rkey: LOG, visibility: "public", likeRkey: likeRkeyFor(D, LOG), createdMs: T0, now: T0 });
  s.replaceFriendsLikes(B, [{ author: C, rkey: LOG, likeRkey: likeRkeyFor(C, LOG), createdMs: T0 }], T0);
  check(
    "a friends-space re-read: exactly what the space holds, public likes untouched",
    s.likeOf(B, A, "3lzaaaaaaaaa4") === null && s.likeOf(B, C, LOG) === "friends" && s.likeOf(B, D, LOG) === "public",
  );
}

console.log("the network socket: public likes, hostile input");
{
  const s = openStore(":memory:");
  let t = T0;
  const f = createFriends({
    store: s,
    now: () => t,
    sleep: async () => {},
    log: () => {},
    listRecentLogs: async () => ({ records: [], complete: true }),
    fetchFollowsPage: async () => ({ dids: [] }),
    fetchProfiles: async () => [],
  });
  const ev = (did: string, rkey: string, op: "create" | "update" | "delete", record: unknown): JetEvent => ({
    kind: "commit",
    commit: { did, seq: 0, timeUs: t * 1000, operation: op, collection: LIKE_COLLECTION, rkey, cid: "bafyx", record: (record ?? null) as Record<string, unknown> | null },
  });
  const k = likeRkeyFor(A, LOG);
  const rec = buildLikeRecord({ uri: logUri(A, LOG), cid: CID }, new Date(T0));
  f.onEvent(ev(B, k, "create", rec));
  check("neither side a member: not stored", s.likeOf(B, A, LOG) === null);
  s.upsertAccount({ did: A, handle: null, pds: null, routing: "public", diarySpace: null, watchlistSpace: null });
  f.onEvent(ev(B, k, "create", rec));
  check("the author signed in here (index not complete yet): stored, public", s.likeOf(B, A, LOG) === "public");
  check("...and the author is notified", s.notificationsPage(A, null, 10).map((n) => `${n.kind} ${n.actor} ${n.subject}`).join() === `like ${B} ${LOG}`);
  f.onEvent(ev(B, k, "create", rec));
  check("the same commit again: still one notification", s.notificationsPage(A, null, 10).length === 1);
  f.onEvent(ev(B, k, "delete", null));
  check("a delete removes it and retracts the notification", s.likeOf(B, A, LOG) === null && s.notificationsPage(A, null, 10).length === 0);
  for (const [label, did, rkey, record] of [
    ["a key that isn't the subject's", C, likeRkeyFor(A, "3lzaaaaaaaaa9"), rec],
    ["a hostile DID", "did:plc:<script>", k, rec],
    ["a hostile key", C, "../../etc", rec],
    ["no record", C, k, null],
    ["a self-like", A, k, rec],
    ["a subject in another collection", C, likeRkey(`at://${A}/app.bsky.feed.post/${LOG}`), { subject: { uri: `at://${A}/app.bsky.feed.post/${LOG}`, cid: CID } }],
    ["a giant record", C, k, { subject: { uri: logUri(A, LOG) + "x".repeat(5000), cid: CID } }],
  ] as const) {
    f.onEvent(ev(did, rkey, "create", record));
    check(`ignored: ${label}`, s.likesFor([{ author: A, rkey: LOG }]).get(`${A}/${LOG}`)?.length === 0);
  }
  check("no notification came of any of them", s.notificationsPage(A, null, 10).length === 0);
  // Once the author's index is complete, only a log of theirs with a public note can be liked.
  s.markBackfillStarted(A, T0);
  completeBackfill(s, A);
  f.onEvent(ev(C, k, "create", rec));
  check("author's index complete, no such public note: ignored", s.likeOf(C, A, LOG) === null);
  // A log deleted on the network takes its likes with it.
  s.likeUpsert({ liker: C, author: D, rkey: LOG, visibility: "public", likeRkey: likeRkeyFor(D, LOG), createdMs: T0, now: T0 });
  f.onEvent({ kind: "commit", commit: { did: D, seq: 0, timeUs: t * 1000, operation: "delete", collection: "at.stim.tv.log", rkey: LOG, cid: null as never, record: null } });
  check("a log delete on the network removes its likes", s.likeOf(C, D, LOG) === null);
  // The flood bound for likers not signed in here.
  t += 1;
  check("the per-liker bound is in place", NETWORK_LIKES_PER_LIKER === 5_000 && s.likeUpsert({ liker: "did:plc:floodfloodfloodfloodfloo", author: A, rkey: LOG, visibility: "public", likeRkey: k, createdMs: t, now: t, capped: true }) === "inserted");
  const socket = src("src/lib/friends/server.ts");
  check("socket #2 subscribes to at.stim.tv.like", /collections: \[[^\]]*LIKE_COLLECTION/.test(socket));
}

console.log("wiring (source)");
{
  // Hearts live on the note's page only (src/components/NotePage.tsx), never on a list of notes.
  for (const f of ["src/components/ActivityFeed.tsx", "src/components/DiaryNotes.tsx", "src/components/OwnNotesList.tsx", "src/components/ShowNotes.tsx"]) {
    check(`${f}: no heart on note rows`, !/<NoteLike\b|likeViewsFor/.test(src(f)));
  }
  const page = src("src/components/NotePage.tsx");
  const wire = src("src/lib/notePage.ts");
  check("the note page: a heart with the note's audience, none on a private note", /\{note\.like && \(\s*<NoteLike/.test(page) && /like: social \? \(likeViewsFor\(viewer, \[social\]\)/.test(wire) && /const social = audience !== "private" \? \{ author, rkey, audience \}/.test(wire));
  check("a liked note's heart is the Favorites rose (owner's choice)", /const ON = "text-rose-400"/.test(src("src/components/NoteLike.tsx")));
  const route = src("src/app/api/likes/route.ts");
  check("the API answers reauth without the global header", !/REAUTH_HEADER|headers\.set/.test(route) && /errorResponse\(err, \[LikeError\]\)/.test(route));
  check("GET lists only the caller's own note's likers", /likersOf\(agent\.did, rkey\)/.test(route));
  for (const f of ["src/app/api/log/note/route.ts", "src/app/api/log/watch/route.ts"]) {
    check(`${f}: an emptied note drops its likes`, /forgetNoteLikes\(did, rkey\)/.test(src(f)));
  }
  check("a deleted log drops its likes (write-through and stream)", /collection === WATCH && change === "deleted"[\s\S]{0,80}likesDeleteSubject/.test(src("src/lib/appview/service.ts")));
}

/** A table's columns, from the migration that creates it (the schema is that text). */
function tableColumns(table: string): string[] {
  const m = new RegExp(`CREATE TABLE ${table} \\(([\\s\\S]*?)PRIMARY KEY`).exec(src("src/lib/appview/socialStore.ts"));
  return m ? [...m[1].matchAll(/^\s*([a-z_]+) [A-Z]/gm)].map((x) => x[1]) : [];
}
/** An empty full read of `did`: its index is complete and holds no logs. */
function completeBackfill(s: Store, did: string): void {
  s.commitStage(did, [], new Set(), { pages: 0, ms: 0, at: T0 });
}
function walk(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(rel));
    else if (/\.tsx?$/.test(e.name)) out.push(rel);
  }
  return out;
}

console.log(failures === 0 ? "\nall likes checks passed" : `\n${failures} check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
