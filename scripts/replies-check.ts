/**
 * Standalone checks for replies on notes (at.stim.tv.reply): the record and
 * its validation (hostile input, control characters, length caps), where a
 * reply goes (public repo vs the replier's friends space; never a public
 * record for a friends-only note's reply), who reads which reply (author /
 * mutual of both / mutual of the author only / mutual of the replier only /
 * stranger, on public and friends replies), that no friends reply text ever
 * reaches SQLite (by schema and through the write path), the per-note and
 * per-replier caps, the delete cascade, the per-replier rate limits,
 * notification dedupe and burst collapse, the network socket, the scopes,
 * who may open a note's page (author / mutual friend / non-friend, on public
 * and friends-only notes; the same not-found for unreadable and missing)
 * (PREVIOUS_* = what production requests today), and the wiring in the
 * source. No network, no accounts. Run with `node scripts/replies-check.ts`
 * (Node >= 22.18). Exits non-zero on any failed check.
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  MAX_REPLY_GRAPHEMES,
  REPLY_COLLECTION,
  REPLY_LIMITS,
  buildReplyRecord,
  cleanReplyText,
  createReplyLimiter,
  isReplyRkey,
  parseReplySubject,
  parseReplyText,
  replyHome,
  replyVisible,
  toReply,
} from "../src/lib/replies.ts";
import { logUri } from "../src/lib/likes.ts";
import { createReply, deleteReply, replyDest } from "../src/lib/atproto/replies.ts";
import { PUBLIC_REPO } from "../src/lib/atproto/write.ts";
import {
  OAUTH_SCOPE,
  PREVIOUS_OAUTH_SCOPE,
  PREVIOUS_SPACES_OAUTH_SCOPE,
  PUBLIC_REPO_COLLECTIONS,
  REPLY_SCOPE_COLLECTION,
  SPACES_OAUTH_SCOPE,
  scopeCanReply,
  scopeCanReplyInFriends,
} from "../src/lib/atproto/scopes.ts";
import { openStore, SCHEMA_VERSION } from "../src/lib/appview/store.ts";
import { notifyReply, retractReply } from "../src/lib/notifications/record.ts";
import { parseReplyNotificationSubject, replySubject } from "../src/lib/notifications/core.ts";
import { createFriends } from "../src/lib/friends/core.ts";
import { resolveNote } from "../src/lib/notePageCore.ts";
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

const A = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa"; // the note's author
const R = "did:plc:rrrrrrrrrrrrrrrrrrrrrrrr"; // a replier (a mutual of A)
const V = "did:plc:vvvvvvvvvvvvvvvvvvvvvvvv"; // another viewer
const LOG = "3lzaaaaaaaaa2";
const RK = "3lzbbbbbbbbb2"; // a reply key (TID)
const RK2 = "3lzbbbbbbbbb3";
const CID = "bafyreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku";
const T0 = Date.parse("2026-12-10T12:00:00Z");
const MIN = 60_000;

console.log("record shape and validation (hostile input)");
{
  const rec = buildReplyRecord({ uri: logUri(A, LOG), cid: CID }, "Same.", new Date(T0));
  check(
    "record: $type, subject (strongRef to the log), text, createdAt",
    JSON.stringify(rec) === JSON.stringify({ $type: REPLY_COLLECTION, subject: { uri: logUri(A, LOG), cid: CID }, text: "Same.", createdAt: new Date(T0).toISOString() }),
  );
  check("a reply reads back", JSON.stringify(toReply(RK, rec, T0)) === JSON.stringify({ author: A, rkey: LOG, text: "Same.", createdMs: T0 }));
  check("keys are TIDs", isReplyRkey(RK) && !isReplyRkey("self") && !isReplyRkey("../x") && !isReplyRkey(RK + "a"));
  for (const [label, rkey, value] of [
    ["a non-TID key", "abc", rec],
    ["no subject", RK, { text: "x", createdAt: "x" }],
    ["a subject in another collection", RK, { ...rec, subject: { uri: `at://${A}/app.bsky.feed.post/${LOG}`, cid: CID } }],
    ["a bad CID", RK, { ...rec, subject: { uri: logUri(A, LOG), cid: "<x>" } }],
    ["no text", RK, { ...rec, text: undefined }],
    ["blank text", RK, { ...rec, text: " \n\u0000 " }],
    ["text over the limit", RK, { ...rec, text: "x".repeat(MAX_REPLY_GRAPHEMES + 1) }],
    ["text not a string", RK, { ...rec, text: { $markup: "<b>" } }],
    ["an array", RK, [rec]],
    ["null", RK, null],
  ] as const) {
    check(`refused: ${label}`, toReply(rkey, value, T0) === null);
  }
  check("a future createdAt is clamped to when it was seen", toReply(RK, buildReplyRecord({ uri: logUri(A, LOG), cid: CID }, "x", new Date(T0 + 86_400_000)), T0)?.createdMs === T0);
  check("control characters and bidi overrides stripped; line breaks kept", cleanReplyText("a\u0000b‮c\r\nd e\u0007") === "abc\nde");
  check("runs of blank lines squeezed, text trimmed", cleanReplyText("  a\n\n\n\n\n\nb  ") === "a\n\n\nb");
  check("markup stays text (nothing parsed)", parseReplyText("<script>x</script>").ok && (parseReplyText("<script>x</script>") as { text: string }).text === "<script>x</script>");
  check("1000 characters: fine", parseReplyText("x".repeat(1000)).ok);
  check("1001: refused", !parseReplyText("x".repeat(1001)).ok);
  check("graphemes, not code units (1000 flags fit)", parseReplyText("\u{1F1EF}\u{1F1F5}".repeat(1000)).ok);
  check("empty / whitespace: refused", !parseReplyText("").ok && !parseReplyText("   \n ").ok && !parseReplyText(42).ok);
  check("the API's note: author, rkey, audience (own note allowed)", parseReplySubject({ author: A, rkey: LOG, audience: "public" }).ok && parseReplySubject({ author: A, rkey: LOG, audience: "friends" }).ok);
  check("never a private note, never a bad DID/rkey", !parseReplySubject({ author: A, rkey: LOG, audience: "private" }).ok && !parseReplySubject({ author: "x", rkey: LOG, audience: "public" }).ok && !parseReplySubject({ author: A, rkey: "../x", audience: "public" }).ok);
  const lex = JSON.parse(src("lexicons/at.stim.tv.reply.json"));
  check(
    "lexicon: a tid-keyed record, subject strongRef + text (1-1000 graphemes) + createdAt",
    lex.id === REPLY_COLLECTION && lex.defs.main.key === "tid" && lex.defs.main.record.required.join() === "subject,text,createdAt" &&
      lex.defs.main.record.properties.subject.ref === "com.atproto.repo.strongRef" && lex.defs.main.record.properties.text.maxGraphemes === MAX_REPLY_GRAPHEMES,
  );
}

console.log("where a reply goes: public repo vs the replier's friends space");
{
  check("a public note's reply: the public repo", replyHome("public") === "public" && replyDest(R, "public") === PUBLIC_REPO);
  const d = replyDest(R, "friends");
  check("a friends-only note's reply: the REPLIER's own friends space", replyHome("friends") === "friends" && d.kind === "space" && d.spaceUri === `at:space/${R}/at.stim.tv.friends/friends`, d);
  const calls: string[] = [];
  const ok = (uri: string) => ({ data: { uri, cid: CID }, headers: {} });
  const agent = {
    com: {
      atproto: {
        repo: {
          createRecord: async (p: { repo: string; collection: string; rkey: string }) => (calls.push(`repo.create ${p.repo} ${p.collection}`), ok(`at://${p.repo}/${p.collection}/${p.rkey}`)),
          putRecord: async () => (calls.push("repo.put"), ok("x")),
          deleteRecord: async (p: { repo: string; collection: string }) => (calls.push(`repo.delete ${p.repo} ${p.collection}`), { data: {}, headers: {} }),
        },
        space: {
          createRecord: async (p: { space: string; repo: string; collection: string; rkey: string }) => (calls.push(`space.create ${p.space} ${p.repo} ${p.collection}`), ok(`${p.space}/${p.repo}/${p.collection}/${p.rkey}`)),
          putRecord: async () => (calls.push("space.put"), ok("x")),
          deleteRecord: async (p: { space: string; repo: string; collection: string }) => (calls.push(`space.delete ${p.space} ${p.repo} ${p.collection}`), { data: {}, headers: {} }),
        },
      },
    },
  } as never;
  const made = await createReply(agent, R, "friends", { author: A, rkey: LOG, cid: CID }, "hi", new Date(T0));
  await deleteReply(agent, R, "friends", made.rkey);
  check(
    "a friends-only note's reply is created and deleted in the friends space only (never the public repo)",
    calls.join("|") === [`space.create at:space/${R}/at.stim.tv.friends/friends ${R} ${REPLY_COLLECTION}`, `space.delete at:space/${R}/at.stim.tv.friends/friends ${R} ${REPLY_COLLECTION}`].join("|"),
    calls,
  );
  check("its key is a TID", isReplyRkey(made.rkey), made.rkey);
  calls.length = 0;
  await createReply(agent, R, "public", { author: A, rkey: LOG, cid: CID }, "hi", new Date(T0));
  check("a public note's reply: the replier's public repo", calls.join("|") === `repo.create ${R} ${REPLY_COLLECTION}`, calls);
  const server = src("src/lib/repliesServer.ts");
  check("server: the home is replyHome(audience)", /const home = replyHome\(note\.audience\)/.test(server));
  check("server: refuses without the grant, never falls back to the other home", /throw new ReplyError\(REPLY_REAUTH_MESSAGE, 403/.test(server) && !/replyDest\([^)]*"public"/.test(server));
  check("server: a friends-only note must be readable with the viewer's own credential", /friendNoteReadable\(agent, viewer, note\.author, note\.rkey\)/.test(server));
  check("server: a reply the index doesn't know (orphaned by a deleted note) is deleted from both homes", /const homes: ReplyVisibility\[\] = known \? \[known\.visibility\] : \["public", "friends"\]/.test(server));
  check("server: text indexed only for a public reply", /text: home === "public" \? text : null/.test(server));
  check(
    "only atproto/replies.ts writes the collection",
    walk("src").filter((f) => /createRecord|putRecord|deleteRecord/.test(src(f)) && /REPLY_COLLECTION/.test(src(f))).join() === path.join("src", "lib", "atproto", "replies.ts"),
  );
}

console.log("who reads which reply");
{
  // Mutual pairs: A-R (always, a friends reply needs it), plus per case.
  const AUTH = A;
  const BOTH = "did:plc:bothbothbothbothbothboth"; // mutual of author and replier
  const AONLY = "did:plc:aonlyaonlyaonlyaonlyaonl"; // mutual of the author only
  const RONLY = "did:plc:ronlyronlyronlyronlyronl"; // mutual of the replier only
  const STRANGER = "did:plc:strangerstrangerstrangers";
  const pairs = new Set([`${A} ${R}`, `${BOTH} ${A}`, `${BOTH} ${R}`, `${AONLY} ${A}`, `${RONLY} ${R}`]);
  const isMutual = (a: string, b: string) => pairs.has(`${a} ${b}`) || pairs.has(`${b} ${a}`);
  const pub = { replier: R, visibility: "public" as const };
  const fr = { replier: R, visibility: "friends" as const };
  const matrix: [string, string, boolean, boolean][] = [
    ["the author", AUTH, true, true],
    ["a mutual of both", BOTH, true, true],
    ["a mutual of the author only", AONLY, true, false],
    ["a mutual of the replier only", RONLY, true, false],
    ["a stranger", STRANGER, true, false],
    ["the replier", R, true, true],
  ];
  for (const [label, viewer, seesPublic, seesFriends] of matrix) {
    check(`${label}: public reply ${seesPublic ? "seen" : "hidden"}, friends reply ${seesFriends ? "seen" : "hidden"}`, replyVisible(viewer, A, pub, isMutual) === seesPublic && replyVisible(viewer, A, fr, isMutual) === seesFriends);
  }
  check("the author after unfollowing the replier: their friends reply hidden at once", !replyVisible(A, A, fr, () => false));
  const thread = src("src/lib/repliesServer.ts");
  check("threads filter by replyVisible before any text is fetched", /repliesThread\(note\.author, note\.rkey\)\.filter\(\(r\) => replyVisible\(viewer, note\.author, r, isMutual\)\)/.test(thread));
  check("friends text read with the VIEWER's credential", /readFriendsSpaceAs\(agent, viewer, replier, REPLY_COLLECTION/.test(thread));
  check("a thread needs the note readable by the viewer", /if \(!\(await readableNote\(agent, viewer, note\)\)\) throw new ReplyError\(NOT_FOUND, 404\)/.test(thread));
}

console.log("the index: no friends reply text in SQLite, caps, cascade");
{
  check("schema v15 or later (replies)", SCHEMA_VERSION >= 15);
  const s = openStore(":memory:");
  check(
    "replyUpsert drops a friends reply's text whatever the caller passed",
    s.replyUpsert({ replier: R, visibility: "friends", replyRkey: RK, author: A, rkey: LOG, text: "secret", createdMs: T0, now: T0 }) === "inserted" &&
      s.repliesThread(A, LOG)[0]?.text === null,
  );
  check("schema: text is NULL unless public (the CHECK in the migration)", /text TEXT CHECK \(text IS NULL OR \(visibility = 'public'/.test(src("src/lib/appview/repliesStore.ts")));
  // Through SQLite directly: the CHECK holds even for code that skips replyUpsert.
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
  const db = new DatabaseSync(":memory:");
  const mig = /export const REPLIES_MIGRATION = `([\s\S]*?)`;/.exec(src("src/lib/appview/repliesStore.ts"))?.[1].replace("${MAX_REPLY_CHARS}", "10000") ?? "";
  db.exec(mig);
  check(
    "raw SQL: a friends row with text is refused",
    throws(() => db.prepare("INSERT INTO note_replies VALUES (?, 'friends', ?, ?, ?, 'secret', 1, 1)").run(R, RK, A, LOG)),
  );
  check("raw SQL: a public row with text is fine", !throws(() => db.prepare("INSERT INTO note_replies VALUES (?, 'public', ?, ?, ?, 'hi', 1, 1)").run(R, RK, A, LOG)));
  s.replyUpsert({ replier: V, visibility: "public", replyRkey: RK2, author: A, rkey: LOG, text: "public words", createdMs: T0 + 1, now: T0 });
  const t = s.repliesThread(A, LOG);
  check("thread: oldest first, public text kept", t.map((r) => `${r.replier}:${r.text}`).join() === `${R}:null,${V}:public words`);
  check("replyOf finds the home", s.replyOf(R, RK)?.visibility === "friends" && s.replyOf(V, RK2)?.visibility === "public");
  // The per-note cap.
  const s2 = openStore(":memory:");
  let refused = 0;
  for (let i = 0; i < REPLY_LIMITS.perNote + 3; i++) {
    const r = s2.replyUpsert({ replier: `did:plc:x${String(i).padStart(23, "0")}`, visibility: "public", replyRkey: RK, author: A, rkey: LOG, text: "x", createdMs: T0 + i, now: T0 });
    if (r === "refused") refused++;
  }
  check(`at most ${REPLY_LIMITS.perNote} replies kept per note`, refused === 3 && s2.repliesThread(A, LOG).length === REPLY_LIMITS.perNote);
  check("the per-replier network bound is in place", REPLY_LIMITS.networkPerReplier === 2_000);
  // A friends re-read replaces only the replier's friends rows.
  s.replyUpsert({ replier: R, visibility: "public", replyRkey: "3lzccccccccc2", author: A, rkey: LOG, text: "pub", createdMs: T0, now: T0 });
  s.replaceFriendsReplies(R, [{ replyRkey: "3lzdddddddd22", author: V, rkey: LOG, createdMs: T0 }], T0);
  check(
    "a friends-space re-read: exactly what the space holds, public replies untouched",
    s.replyOf(R, RK) === null && s.replyOf(R, "3lzdddddddd22")?.visibility === "friends" && s.replyOf(R, "3lzccccccccc2")?.visibility === "public",
  );
  // Cascade.
  s.upsertAccount({ did: A, handle: null, pds: null, routing: "public", diarySpace: null, watchlistSpace: null });
  notifyReply(s, V, A, LOG, RK2, T0);
  check("a reply notification exists", s.notificationsPage(A, null, 10).length === 1);
  const before = s.repliesThread(A, LOG).length;
  check("deleting the note (or log) removes its replies", s.repliesDeleteSubject(A, LOG) === before && s.repliesThread(A, LOG).length === 0);
  check("...and the reply notifications about it", s.notificationsPage(A, null, 10).length === 0);
  check("...and nothing else", s.replyOf(R, "3lzdddddddd22") !== null);
  check("a reply deleted by its replier leaves the index", s.replyDelete(R, "friends", "3lzdddddddd22")?.author === V && s.replyOf(R, "3lzdddddddd22") === null);
}

console.log("rate limits (per replier)");
{
  const lim = createReplyLimiter();
  const note = `${A}/${LOG}`;
  let t = T0;
  for (let i = 0; i < REPLY_LIMITS.perNotePerHour; i++) lim.record(R, note, t++);
  check(`${REPLY_LIMITS.perNotePerHour} on one note in an hour: the next refused`, lim.check(R, note, t) !== null);
  check("...another note is fine", lim.check(R, `${A}/3lzaaaaaaaaa3`, t) === null);
  check("...someone else is fine", lim.check(V, note, t) === null);
  for (let i = 0; i < REPLY_LIMITS.perReplierPerHour; i++) lim.record(V, `${A}/n${i}`, t++);
  check(`${REPLY_LIMITS.perReplierPerHour} an hour overall: the next refused`, lim.check(V, `${A}/other`, t) !== null);
  check("an hour later: allowed again", lim.check(V, `${A}/other`, t + 61 * MIN) === null && lim.check(R, note, t + 61 * MIN) === null);
  check("the API applies it before writing", /S\.limiter\.check\(viewer, noteKey/.test(src("src/lib/repliesServer.ts")) && /throw new ReplyError\(limited, 429\)/.test(src("src/lib/repliesServer.ts")));
}

console.log("notifications: one per reply, a burst collapses, author only");
{
  const s = openStore(":memory:");
  s.upsertAccount({ did: A, handle: null, pds: null, routing: "public", diarySpace: null, watchlistSpace: null });
  check("subject = <note>/<reply>", replySubject(LOG, RK) === `${LOG}/${RK}` && JSON.stringify(parseReplyNotificationSubject(`${LOG}/${RK}`)) === JSON.stringify({ noteRkey: LOG, replyRkey: RK }));
  const add = (actor: string, note: string, reply: string, at: number) => {
    s.replyUpsert({ replier: actor, visibility: "public", replyRkey: reply, author: A, rkey: note, text: "x", createdMs: at, now: at });
    notifyReply(s, actor, A, note, reply, at);
  };
  add(R, LOG, RK, T0);
  add(R, LOG, RK2, T0 + 3 * MIN);
  let page = s.notificationsPage(A, null, 10);
  check("two replies by one person within ten minutes: one row", page.length === 1 && page[0].kind === "reply", page);
  check("...its time moved to the latest (unread again)", page[0].createdMs === T0 + 3 * MIN);
  s.markNotificationsSeen(A, T0 + 4 * MIN);
  add(R, LOG, "3lzbbbbbbbbb4", T0 + 20 * MIN);
  page = s.notificationsPage(A, null, 10);
  check("a later reply (past the burst): its own row, unread", page.length === 2 && s.hasUnreadNotifications(A));
  add(V, LOG, "3lzbbbbbbbbb5", T0 + 21 * MIN);
  check("another person: their own row", s.notificationsPage(A, null, 10).length === 3);
  add(R, "3lzaaaaaaaaa3", "3lzbbbbbbbbb6", T0 + 22 * MIN);
  check("the same person on another note: its own row", s.notificationsPage(A, null, 10).length === 4);
  notifyReply(s, A, A, LOG, "3lzbbbbbbbbb7", T0 + 23 * MIN);
  check("the author's own reply notifies nobody", s.notificationsPage(A, null, 10).length === 4);
  notifyReply(s, R, V, LOG, "3lzbbbbbbbbb8", T0 + 23 * MIN);
  check("a note author not signed in here gets none", s.notificationsPage(V, null, 10).length === 0);
  // Deleting: rows go only when the replier has none left on the note.
  s.replyDelete(V, "public", "3lzbbbbbbbbb5");
  retractReply(s, V, A, LOG, T0 + 24 * MIN);
  check("their only reply deleted: their notification retracted", !s.notificationsPage(A, null, 10).some((n) => n.actor === V));
  s.replyDelete(R, "public", RK);
  retractReply(s, R, A, LOG, T0 + 24 * MIN);
  check("one of several deleted: still true that they replied, rows stay", s.notificationsPage(A, null, 10).filter((n) => n.actor === R).length === 3);
  check("the hourly per-actor cap applies to replies (notifyAdd)", /notifyReply[\s\S]{0,1500}return add\(/.test(src("src/lib/appview/socialStore.ts")));
}

console.log("the network socket: public replies, hostile input");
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
    commit: { did, seq: 0, timeUs: t * 1000, operation: op, collection: REPLY_COLLECTION, rkey, cid: "bafyx", record: (record ?? null) as Record<string, unknown> | null },
  });
  const rec = buildReplyRecord({ uri: logUri(A, LOG), cid: CID }, "from elsewhere", new Date(T0));
  f.onEvent(ev(R, RK, "create", rec));
  check("neither side a member: not stored", s.replyOf(R, RK) === null);
  s.upsertAccount({ did: A, handle: null, pds: null, routing: "public", diarySpace: null, watchlistSpace: null });
  f.onEvent(ev(R, RK, "create", rec));
  check("the author signed in here: stored, public, with its text", s.replyOf(R, RK)?.visibility === "public" && s.repliesThread(A, LOG)[0]?.text === "from elsewhere");
  check("...and the author is notified", s.notificationsPage(A, null, 10).map((n) => `${n.kind} ${n.actor} ${n.subject}`).join() === `reply ${R} ${LOG}/${RK}`);
  f.onEvent(ev(R, RK, "create", rec));
  check("the same commit again: still one row, one notification", s.repliesThread(A, LOG).length === 1 && s.notificationsPage(A, null, 10).length === 1);
  t += MIN;
  f.onEvent(ev(R, RK, "update", { ...rec, text: "edited\u0000" }));
  check("an edit elsewhere updates the text (cleaned)", s.repliesThread(A, LOG)[0]?.text === "edited");
  f.onEvent(ev(R, RK, "delete", null));
  check("a delete removes it and retracts the notification", s.replyOf(R, RK) === null && s.notificationsPage(A, null, 10).length === 0);
  for (const [label, did, rkey, record] of [
    ["a hostile DID", "did:plc:<script>", RK, rec],
    ["a hostile key", R, "../../etc", rec],
    ["a non-TID key", R, "self", rec],
    ["no record", R, RK, null],
    ["oversized text", R, RK, { ...rec, text: "x".repeat(20_000) }],
    ["a subject in another collection", R, RK, { ...rec, subject: { uri: `at://${A}/app.bsky.feed.post/${LOG}`, cid: CID } }],
  ] as const) {
    f.onEvent(ev(did, rkey, "create", record));
    check(`ignored: ${label}`, s.repliesThread(A, LOG).length === 0);
  }
  check("no notification came of any of them", s.notificationsPage(A, null, 10).length === 0);
  s.markBackfillStarted(A, T0);
  s.commitStage(A, [], new Set(), { pages: 0, ms: 0, at: T0 });
  f.onEvent(ev(R, RK, "create", rec));
  check("author's index complete, no such public note: ignored", s.replyOf(R, RK) === null);
  const D = "did:plc:dddddddddddddddddddddddd";
  s.replyUpsert({ replier: R, visibility: "public", replyRkey: RK2, author: D, rkey: LOG, text: "x", createdMs: T0, now: T0 });
  f.onEvent({ kind: "commit", commit: { did: D, seq: 0, timeUs: t * 1000, operation: "delete", collection: "at.stim.tv.log", rkey: LOG, cid: null as never, record: null } });
  check("a log delete on the network removes its replies", s.replyOf(R, RK2) === null);
  check("socket #2 subscribes to at.stim.tv.reply", /collections: \[[^\]]*REPLY_COLLECTION/.test(src("src/lib/friends/server.ts")));
}

console.log("scopes and permissions");
{
  // The release before replies (main 8e8f920: likes, no replies).
  const MAIN_DEFAULT =
    "atproto repo:at.stim.tv.log repo:at.stim.tv.settings repo:at.stim.tv.favorite repo:at.stim.tv.list repo:at.stim.tv.listItem repo:at.stim.tv.follow repo:at.stim.tv.favoriteSeason repo:at.stim.tv.favoriteEpisode repo:at.stim.tv.like";
  const MAIN_SPACES =
    "atproto include:at.stim.tv.permissions repo:at.stim.tv.log repo:at.stim.tv.settings repo:at.stim.tv.favorite repo:at.stim.tv.list repo:at.stim.tv.listItem repo:at.stim.tv.follow repo:at.stim.tv.favoriteSeason repo:at.stim.tv.favoriteEpisode repo:at.stim.tv.like";
  // PREVIOUS_* moved on with ratings (scripts/oauth-scope-check.ts): now main
  // with replies, i.e. the release before plus the reply grant.
  check("PREVIOUS_* = main 8e8f920's strings plus the reply grant", PREVIOUS_OAUTH_SCOPE === `${MAIN_DEFAULT} repo:${REPLY_SCOPE_COLLECTION}` && PREVIOUS_SPACES_OAUTH_SCOPE === `${MAIN_SPACES} repo:${REPLY_SCOPE_COLLECTION}`);
  // When the commit is in this clone, compare with its file too (CI clones may be shallow).
  let mainSrc: string | null = null;
  try {
    mainSrc = execFileSync("git", ["show", "8e8f920:src/lib/atproto/scopes.ts"], { cwd: root, stdio: ["ignore", "pipe", "ignore"] }).toString();
  } catch {
    mainSrc = null;
  }
  if (mainSrc) {
    const cols = /PUBLIC_REPO_COLLECTIONS = \[([\s\S]*?)\] as const/.exec(mainSrc)?.[1].match(/"[^"]+"/g)?.map((x) => `repo:${x.slice(1, -1)}`) ?? [];
    check("...and that is main 8e8f920's OAUTH_SCOPE / SPACES_OAUTH_SCOPE, read from git", ["atproto", ...cols].join(" ") === MAIN_DEFAULT && ["atproto", "include:at.stim.tv.permissions", ...cols].join(" ") === MAIN_SPACES);
  } else console.log("  skip main 8e8f920 not in this clone");
  check("the reply collection is granted (both clients)", (PUBLIC_REPO_COLLECTIONS as readonly string[]).includes(REPLY_SCOPE_COLLECTION) && REPLY_SCOPE_COLLECTION === REPLY_COLLECTION);
  check("new sessions may reply", scopeCanReply(OAUTH_SCOPE) && scopeCanReply(SPACES_OAUTH_SCOPE));
  check("sessions from before replies may not (asked at the composer only)", !scopeCanReply(MAIN_DEFAULT) && !scopeCanReply(MAIN_SPACES));
  check("today's production sessions may", scopeCanReply(PREVIOUS_OAUTH_SCOPE) && scopeCanReply(PREVIOUS_SPACES_OAUTH_SCOPE));
  check("transition:generic may", scopeCanReply("atproto transition:generic") && scopeCanReplyInFriends("atproto transition:generic", R));
  const perms = JSON.parse(src("lexicons/at.stim.tv.permissions.json"));
  const friends = perms.defs.main.permissions.find((p: { spaceType: string }) => p.spaceType === "at.stim.tv.friends");
  check("the friends entry carries at.stim.tv.reply", friends.collection.includes(REPLY_COLLECTION));
  const tokenOf = (collections: string[]) =>
    `space:${friends.spaceType}?authority=*&skey=friends&${collections.map((c) => `collection=${c}`).join("&")}&action=read&action=create&action=update&action=delete&manage=create&manage=update&manage=delete`;
  check("a token from the new set may reply on friends-only notes", scopeCanReplyInFriends(`atproto ${tokenOf(friends.collection)}`, R));
  check("a token from before (likes, no replies) may not", !scopeCanReplyInFriends(`atproto ${tokenOf(friends.collection.filter((c: string) => c !== REPLY_COLLECTION))}`, R));
  check("a public-repo grant alone may not reply on friends-only notes", !scopeCanReplyInFriends(OAUTH_SCOPE, R));
  check("the friends space type lists at.stim.tv.reply", JSON.parse(src("lexicons/at.stim.tv.friends.json")).defs.main.collections.includes(REPLY_COLLECTION));
  check("authApp grants at.stim.tv.reply", JSON.parse(src("lexicons/at.stim.tv.authApp.json")).defs.main.permissions[0].collection.includes(REPLY_COLLECTION));
}

console.log("the note page: who reads which note");
{
  // A world: A's public note on LOG, A's friends-only note on LOG2 (its
  // public log has no note), A's private note on LOG3 (only in A's own
  // diary space: no other source has it), and no log at all on LOG4. R is
  // A's mutual friend, V isn't.
  const LOG2 = "3lzaaaaaaaaa3";
  const LOG3 = "3lzaaaaaaaaa4";
  const LOG4 = "3lzaaaaaaaaa5";
  const logOf = (note?: string) => ({ mediaType: "tv", tmdbId: 1399, season: 1, episode: 2, watchedAt: "2026-12-01T20:00:00Z", ...(note ? { note } : {}) });
  const publicLogs: Record<string, Record<string, unknown>> = { [LOG]: logOf("Public words."), [LOG2]: logOf(), [LOG3]: logOf() };
  const friendsNotes: Record<string, string> = { [LOG2]: "Friends words." };
  // A's own notes as their own session reads them (ownNotes.ownNote: every home; only logs that exist).
  const ownOfA: Record<string, { audience: "public" | "friends" | "private"; text: string }> = {
    [LOG]: { audience: "public", text: "Public words." },
    [LOG2]: { audience: "friends", text: "Friends words." },
    [LOG3]: { audience: "private", text: "Private words." },
  };
  const mutual = (a: string, b: string) => [a, b].sort().join() === [A, R].sort().join();
  const asked: string[] = [];
  const open = (viewer: string, rkey: string, author = A) =>
    resolveNote(viewer, author, rkey, {
      own: async () => {
        asked.push(`own ${viewer}`);
        const o = viewer === A ? ownOfA[rkey] : undefined;
        return o ? { ...o, tmdbId: 1399, season: 1, episode: 2, at: "2026-12-01T20:00:00Z" } : null;
      },
      hasFriendsNote: rkey in friendsNotes,
      // friendNoteText's rule: a current mutual's, read with the viewer's own credential.
      friendsText: async () => (asked.push(`friends ${viewer}`), mutual(viewer, author) ? (friendsNotes[rkey] ?? null) : null),
      publicLog: async () => (asked.push(`public ${viewer}`), publicLogs[rkey] ?? null),
    });
  const seen = async (viewer: string, rkey: string) => {
    const n = await open(viewer, rkey);
    return n ? `${n.audience}:${n.text}${n.own ? ":own" : ""}` : "not found";
  };
  for (const [label, viewer, pub, fr, priv] of [
    ["the author", A, "public:Public words.:own", "friends:Friends words.:own", "private:Private words.:own"],
    ["a mutual friend", R, "public:Public words.", "friends:Friends words.", "not found"],
    ["a non-friend", V, "public:Public words.", "not found", "not found"],
  ] as const) {
    const got = [await seen(viewer, LOG), await seen(viewer, LOG2), await seen(viewer, LOG3)];
    check(
      `${label}: public note ${got[0] === "not found" ? "not found" : "shown"}, friends-only ${got[1] === "not found" ? "not found" : "shown"}, private ${got[2] === "not found" ? "not found" : "shown"}`,
      got[0] === pub && got[1] === fr && got[2] === priv,
      got,
    );
  }
  check("the author's note is read with their own session only, others' never through it", asked.filter((x) => x.startsWith(`friends ${A}`) || x.startsWith(`public ${A}`)).length === 0 && !asked.includes(`own ${R}`) && !asked.includes(`own ${V}`));
  check("a friends-only note a non-friend can't read is never shown as public (its public log has no note)", (await open(V, LOG2)) === null);
  check("someone else's private note: not found, mutual friend or not", (await open(R, LOG3)) === null && (await open(V, LOG3)) === null);
  check("no log: not found, the same answer as unreadable", (await open(A, LOG4)) === null && (await open(V, LOG4)) === null);
  friendsNotes[LOG4] = "Orphaned friends words.";
  check("a friends-only note whose log is gone: not found", (await open(A, LOG4)) === null && (await open(R, LOG4)) === null);
  check("bad author or key: not found", (await open(A, LOG, "x")) === null && (await open(A, "../x")) === null);
  publicLogs[LOG] = { ...logOf("Movie words."), mediaType: "movie" };
  check("someone else's note on a log that isn't TV: not found", (await open(R, LOG)) === null);
  const page = src("src/app/note/[author]/[rkey]/page.tsx");
  check("the page: signed in only (requireAgent), notFound() when there's nothing to show", /await requireAgent\(\)/.test(page) && /if \(!note\) notFound\(\)/.test(page));
  const { isPublicPath } = await import("../src/lib/authGate.ts");
  const { previewTargetForPath } = await import("../src/lib/preview/targets.ts");
  const notePath = `/note/${A}/${LOG}`;
  // Signed out, a note link gets the link-preview shell (a public note's text
  // clamped; anything else the generic card); the page itself stays signed-in only.
  check("the page is not public: the sign-in gate, and a link preview target (public notes only)", !isPublicPath(notePath) && previewTargetForPath(notePath)?.kind === "note");
  const wire = src("src/lib/notePage.ts");
  check("the page's friends source is friendNoteText (mutual + index + the viewer's credential)", /friendsText: \(\) => friendNoteText\(agent, viewer, author, rkey\)/.test(wire) && /!st\.tvMutual\(viewer, author\) \|\| !st\.hasFriendsNote\(author, rkey\)\) return null/.test(src("src/lib/friendsNotes/server.ts")));
  check("the page's thread is threadFor (the same per-reply rule; a 404 there is the page's not-found)", /threadFor\(agent, viewer, social\)/.test(wire) && /if \(!thread\) return null/.test(wire));
  {
    const own = src("src/lib/ownNotes.ts");
    check("the author's own season- or show-level note opens too: ownNote looks the single log up when the episode list hasn't it", /if \(c\) \{[\s\S]*?return ownLogNote\(agent, routing, rkey\);/.test(own) && /recordValue\(did, LOG_COLLECTION, rkey\)/.test(own) && /getRecord\(agent, routing\.diary, \{ repo: did, collection: LOG_COLLECTION, rkey \}\)/.test(own) && /home: "private", text: priv\.trim\(\)/.test(own) && /home: "friends", text: fr\.trim\(\)/.test(own));
  }
  check("the author's own note comes from ownNote (their own session, every home)", /own: async \(\) => \{\s*const o = await ownNote\(/.test(wire));
  check("a private note gets no likes or replies (none read, none shown)", /const social = audience !== "private"/.test(wire) && /like: social \?/.test(wire));
  const view = src("src/components/NotePage.tsx");
  check("the page: likes, replies and the composer only on a public or friends note", /const social = note\.audience !== "private"/.test(view) && /\{social && note\.like && \([^\n]*\) && \(\s*<div className=\{noteControlsEnd\}/.test(view) && /\{social && \(\s*<div className=\{`mt-3 border-t/.test(view));
  check("the page: editing only on your own note, with the rows' old editor (NoteEditor)", /\{note\.own && !note\.readOnly && \(/.test(view) && /<NoteEditor/.test(view));
}

console.log("wiring (source)");
{
  const route = src("src/app/api/replies/route.ts");
  check("the API answers reauth without the global header", !/REAUTH_HEADER|headers\.set/.test(route) && /errorResponse\(err, \[ReplyError\]\)/.test(route));
  check("the API cleans and bounds the text before anything else", /parseReplyText\(body\.text\)/.test(route));
  for (const f of ["src/app/api/log/note/route.ts", "src/app/api/log/watch/route.ts"]) {
    check(`${f}: an emptied note drops its replies`, /forgetNoteReplies\(did, rkey\)/.test(src(f)));
  }
  check("a deleted log drops its replies (write-through and stream)", /collection === WATCH && change === "deleted"[\s\S]{0,120}repliesDeleteSubject/.test(src("src/lib/appview/service.ts")));
  check("the friends reconcile re-reads the account's own friends replies (metadata only)", /relistOwnReplies\(agent, did, dest\)/.test(src("src/lib/friendsNotes/server.ts")) && /replaceFriendsReplies\(did, rows, now\)/.test(src("src/lib/friendsNotes/server.ts")));
  // Lists of notes: each row is one link to the note's page, nothing else to tap.
  const lists = ["src/components/ActivityFeed.tsx", "src/components/DiaryNotes.tsx", "src/components/OwnNotesList.tsx", "src/components/ShowNotes.tsx"];
  for (const f of lists) {
    const code = src(f);
    check(`${f}: no heart, reply count or edit control on note rows`, !/<NoteLike\b|NoteReplyLink|replyCount|data-note-replies|data-note-like|aria-label=\{`Edit note/.test(code));
  }
  check("note rows say nothing about where a note is kept (Friends / Private are on the note's page; own notes keep only the filter)", !/"Friends"|"Private"|PrivateMark|noteHomeLabel|note\.friends/.test(src("src/components/ActivityFeed.tsx") + src("src/components/DiaryNotes.tsx")) && !/noteHomeLabel|entry\.home/.test(src("src/components/OwnNotesList.tsx")) && /value: "private", label: "Private"/.test(src("src/components/OwnNotesList.tsx")));
  const own = src("src/components/OwnNotesList.tsx");
  check("own notes: all four filters whenever there are notes; an empty home says so", /\{FILTERS\.map\(\(f\) =>/.test(own) && /counts\.all > 0/.test(own) && /`No \$\{filter\} notes\.`/.test(own) && /value: "private", label: "Private"/.test(own));
  check("own notes: no end line, no History link under the list (History keeps its own)", /endLine=\{false\}/.test(own) && !/Search notes in History|href="\/history"/.test(own) && /endLine = true/.test(src("src/components/HistoryPaging.tsx")));
  const { tagLine } = await import("../src/lib/tags.ts");
  check("tags: one quiet line, the import marker left out, nothing when none", tagLine(["sydney", "trakt-import", "anh"]) === "sydney · anh" && tagLine(["trakt-import"]) === null && tagLine(undefined) === null);
  check("tags on your own note rows (show/season/episode Notes, your notes), and on every note page (the log's tags)", /tags=\{w\.tags\}/.test(src("src/components/DiaryNotes.tsx")) && /tags=\{it\.tags\}/.test(src("src/components/NotesTabs.tsx")) && /w\.tags && w\.tags\.length > 0 \? \{ tags: w\.tags \}/.test(src("src/lib/notesHere.ts")) && !/tags:/.test(src("src/lib/notesHere.ts").slice(src("src/lib/notesHere.ts").indexOf("export async function publicNotesHere"), src("src/lib/notesHere.ts").indexOf("export async function ownAsAuthor"))) && /tagLine\(entry\.tags\)/.test(src("src/components/OwnNotesList.tsx")) && /<NoteTags\s+tags=\{note\.tags\}/.test(src("src/components/NotePage.tsx")) && /\.filter\(isOwnTag\)/.test(src("src/components/NotePage.tsx")) && /\.\.\.\(resolved\.tags \?/.test(src("src/lib/notePage.ts")));
  check("someone else's tags: never in Friends' notes or Activity; their note page reads them from their public log record only", !/tags/.test(src("src/components/ActivityFeed.tsx")) && !/tags/.test(src("src/lib/friends/server.ts").slice(src("src/lib/friends/server.ts").indexOf("export interface ActivityNote"), src("src/lib/friends/server.ts").indexOf("export type ActivityItem"))) && !/tags/.test(src("src/components/ShowNotes.tsx").slice(src("src/components/ShowNotes.tsx").indexOf("export async function FriendNotes"))) && (src("src/lib/notePageCore.ts").slice(src("src/lib/notePageCore.ts").indexOf("const logP")).match(/tags/g) ?? []).length === 3 && /const tags = log \? publicLogTags\(log\) : \[\];/.test(src("src/lib/notePageCore.ts")));
  {
    const v = src("src/components/NotePage.tsx");
    const at = (needle: string) => v.indexOf(needle);
    // The head (still, author, what it is on, watched) is NoteHead, shared with the signed-out page.
    const head = v.slice(v.indexOf("export function NoteHead"));
    const hat = (needle: string) => head.indexOf(needle);
    check("note page order: still, author, what it is on, watched, note text, tags, actions (tags never above the author)", hat("data-note-art") < hat("profileHref(note.author") && hat("profileHref(note.author") < hat("data-note-episode") && hat("data-note-episode") < hat("data-note-watched") && at("<NoteHead note={note}") < at("data-note-text") && at("data-note-text") < at("<NoteTags") && at("<NoteTags") < at("data-note-edit\n"));
    check("note page header: the still in a fixed 16:9 box (no shift), the poster beside the block, a precision-aware watched line", /data-note-art/.test(v) && /aspect-video/.test(v) && /data-note-poster/.test(v) && /aspect-\[2\/3\]/.test(v) && /\{rewatch \? "Rewatched" : "Watched"\}/.test(v) && /precision === "month"/.test(v) && /stillUrl: tmdbImageUrl\(ep\?\.stillPath/.test(src("src/lib/notePage.ts")));
    check("note page: the episode's name is the title (text-xl); \"S2E4\" (or \"Season 2\") is small grey meta with the show above it", /data-note-episode-code/.test(v) && /\{epName \?\? `Episode \$\{note\.episode\}`\}/.test(v) && /const epName = ep \? shownEpisodeTitle\(note\.episodeTitle, note\.episode\) : null;/.test(v) && /text-xl font-bold leading-snug/.test(v) && !/text-2xl/.test(v) && /episodeTitle: ep\?\.name/.test(src("src/lib/notePage.ts")));
    check("note page says each thing once: a season note's title is the season's name (not the show's again), a show note has no small line, a stand-in episode name puts the season in the small line", /\) : note\.season !== null \? \(\s*<Link href=\{seasonHref\(note\.tmdbId, note\.season\)\}[^>]*data-note-season>\s*\{season\}/.test(v) && /\{note\.season !== null && \(\s*<p className="mt-3 text-sm text-gray-400">/.test(v) && /: \{ text: season as string, href: seasonHref\(note\.tmdbId, note\.season\), code: false \}/.test(v) && /const plain = season === 0 \? "Specials" : `Season \$\{season\}`;/.test(v) && /seasonRepeatsShow\(showTitle, name\) \? plain : name/.test(v) && (src("src/lib/notePage.ts").match(/seasonName: seasonInfo\?\.name\?\.trim\(\) \|\| null/g) ?? []).length === 2 && /seasonName: seasonInfo\?\.name/.test(src("src/lib/signedOut.ts")) && /seasonName: note\.seasonName/.test(src("src/components/PublicViews.tsx")));
    check("note page poster: the season's for an episode or season note (when TMDB has one), else the show's", /resolved\.season !== null\s*\?\s*\(show\?\.seasons\.find/.test(src("src/lib/notePage.ts")) && /tmdbImageUrl\(seasonPoster \?\? show\?\.posterPath/.test(src("src/lib/notePage.ts")));
    check("note page tags are tag-shaped links to History filtered by that tag (one list; yours: /history), with a pressed state", /<Link href=\{hrefFor\(t\)\}[^>]*data-note-tag-link>\s*<span className="note-tag">/.test(v) && /note\.tagLinks === "own"\s*\?\s*tagHistoryHref/.test(v) && /export function tagHistoryHref\(tag: string\)[\s\S]{0,120}\/history\?\$\{new URLSearchParams\(\{ tag:/.test(src("src/lib/routes.ts")) && /\.note-tag-link:active \.note-tag/.test(src("src/app/globals.css")) && /params\.getAll\("tag"\)/.test(src("src/lib/historyFilter.ts")) && /\.note-tag \{[\s\S]*clip-path: polygon/.test(src("src/app/globals.css")) && /\.note-tag::before/.test(src("src/app/globals.css")));
  }
  {
    const ui = src("src/components/NoteReplies.tsx");
    check("a reply you may delete shows three dots (a labelled menu button), Delete only inside its menu", /\{item\.own && !item\.pending && <ReplyMenu onDelete=\{onDelete\} \/>\}/.test(ui) && /aria-haspopup="menu"[\s\S]{0,80}aria-expanded=\{open\}[\s\S]{0,120}aria-label="Reply options"/.test(ui) && /role="menuitem"/.test(ui) && (ui.match(/>\s*Delete\s*</g) ?? []).length === 1);
  }
  check("every list of notes clamps with NoteText (six lines, no \"more\"); the note page shows it all", ["src/components/ActivityFeed.tsx", "src/components/DiaryNotes.tsx", "src/components/OwnNotesList.tsx"].every((f) => /<NoteText /.test(src(f)) && !/line-clamp-4|ClampedText/.test(src(f))) && !/NoteText|note-clamp|line-clamp/.test(src("src/components/NotePage.tsx")));
  check("note page: no reply icon or count in the action row (the pinned composer is the way to reply)", !/ReplyIcon|data-note-replies|thread\.current\?\.focus|NoteThreadHandle/.test(src("src/components/NotePage.tsx") + src("src/components/NoteReplies.tsx")) && !fs.existsSync(path.join(root, "src/components/ui/icons/ReplyIcon.tsx")));
  {
    const v = src("src/components/NotePage.tsx");
    const sheet = src("src/components/LogDialog.tsx");
    {
    const v = src("src/components/NotePage.tsx");
    check("note page: a Share button (the shared control) for public and friends-only notes, never a private one; link + short title, no note text", /const shareable = note\.audience !== "private";/.test(v) && /\{shareable && \(\s*<ShareButton\s+title=\{shareTitle\}\s+path=\{noteHref\(note\.author\.did, note\.rkey\)\}/.test(v) && /const shareTitle = `\$\{note\.author\.name\} on \$\{note\.title \?\? "tvlog"\}\$\{ep \? ` \$\{ep\}` : ""\}`;/.test(v) && !/text=\{note\.text/.test(v));
  }
  check("note page: your own episode note is edited in the log sheet opened on its log (no refresh race: the page refreshes or leaves itself)", /onClick=\{\(\) => \(ep \? setSheet\(true\) : setEditing\(true\)\)\}/.test(v) && /<LogDialog[\s\S]{0,400}editRkey=\{note\.rkey\}[\s\S]{0,40}refreshAfter=\{false\}/.test(v) && /if \(deleted \|\| noteRemoved\) leave\(\);\s*else router\.refresh\(\);/.test(v));
    check("log sheet opened on one log: loads it, Back closes, a save sends only what changed, an emptied note says it will be removed", /const one = watches\.find\(\(w\) => w\.rkey === editRkey\)/.test(sheet) && /if \(editRkey\) \{\s*onClose\(\);/.test(sheet) && /function editChanges\(watch: ExistingWatch\)/.test(sheet) && /tagEditBetween\(watch\.tags, tags\)/.test(sheet) && /Saving removes the note\. The log stays\./.test(sheet) && /noteRemoved: changes\.note === ""/.test(sheet));
  }
  check("the note page says where its note is kept, once", /const home = note\.audience === "friends" \? "Friends" : note\.audience === "private" \? "Private" : null/.test(src("src/components/NotePage.tsx")));
  check("note rows link to the note's page (show/season/episode notes, friends' notes, your notes, Activity)", /href=\{noteHref\(author, w\.rkey\)\}/.test(src("src/components/DiaryNotes.tsx")) && /href=\{noteHref\(it\.author, it\.rkey\)\}/.test(src("src/components/NotesTabs.tsx")) && /href=\{noteHref\(entry\.author, entry\.rkey\)\}/.test(src("src/components/OwnNotesList.tsx")) && /href=\{noteHref\(author, note\.rkey\)\}/.test(src("src/components/ActivityFeed.tsx")));
  const feed = src("src/components/ActivityFeed.tsx");
  check("Activity: every note shows inline, no spoiler gating (no \"Note\" placeholder, no watched lookup)", !/note\.watched|data-note-row=\{?"hidden"|>\s*Note\s*</.test(feed) && !/hasWatchedEpisode/.test(src("src/lib/friends/server.ts")));
  // Lists come back fresh after a note is edited or deleted on its page.
  const settle = src("src/components/RouterSettle.tsx");
  check("RouterSettle is mounted for every page", /<RouterSettle \/>/.test(src("src/app/layout.tsx")));
  check("RouterSettle wakes a refresh and every back/forward (a state update after each), and puts the scroll back", /r\.refresh = \(\) => \{\s*original\(\);\s*nudge\(\);/.test(settle) && /addEventListener\("popstate", onPopState\)/.test(settle) && /setTick\(\(n\) => n \+ 1\)/.test(settle) && /window\.scrollTo\(0, y\)/.test(settle));
  const notePage = src("src/components/NotePage.tsx");
  check("deleting on the note page goes back and refreshes that page in place (no reload)", /refreshOnReturn\(\);\s*router\.back\(\);/.test(notePage) && !/location\.reload/.test(notePage) && /refresh=\{false\}/.test(notePage));
  check("an edit on the note page refreshes the router (the lists' cached copies go)", /setEditing\(false\);\s*router\.refresh\(\);/.test(notePage));
  check("Activity's feed is keyed on its first page, so a refresh replaces its state", /<ActivityFeed key=\{feedKey\(first\.items\)\}/.test(src("src/app/activity/page.tsx")));
  check("own notes: a diary kept in a space lists its notes as Private, as the note page does", /repo \? cands : cands\.map\(\(c\) => \(\{ \.\.\.c, home: "private" as const \}\)\)/.test(src("src/lib/ownNotes.ts")));
  check("the editor lives on the note page only", walk("src").filter((f) => /<NoteEditor\b/.test(src(f))).sort().join() === [path.join("src", "components", "DiaryNotes.tsx"), path.join("src", "components", "NotePage.tsx")].join());
  const ui = src("src/components/NoteReplies.tsx");
  check("replies render as text only (no innerHTML, no auto-linking)", !/dangerouslySetInnerHTML|linkify|autolink/i.test(ui + src("src/components/NotePage.tsx")) && /whitespace-pre-wrap/.test(ui));
  check("no thread inline anywhere: only the note page renders one", walk("src").filter((f) => /<NoteThread\b/.test(src(f))).join() === path.join("src", "components", "NotePage.tsx"));
  check("a reply notification links to the note's page", /r\.kind === "reply" && noteRkey\s*\?\s*noteHref\(viewer, noteRkey\)/.test(src("src/lib/notifications/server.ts")));
}

function throws(fn: () => unknown): boolean {
  try {
    fn();
    return false;
  } catch {
    return true;
  }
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

console.log(failures === 0 ? "\nall replies checks passed" : `\n${failures} check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
