/**
 * Standalone checks for follows on tvlog (at.stim.tv.follow): the record key
 * (a DID made rkey-safe, reversible, idempotent), record validation, the
 * API's subject rule (no self-follow) and its answer to a session without
 * the grant (403 reauth WITHOUT the global-card header), relation and mutual
 * computation (pure and in the index), the appview's derive/backfill/stream
 * wiring, and the index migration (v7 -> v8). No network, no accounts. Run
 * with `node scripts/follow-check.ts` (Node >= 22.18). Exits non-zero on any
 * failed check.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  FOLLOW_COLLECTION,
  buildFollowRecord,
  didFromFollowRkey,
  followRkey,
  mutuals,
  parseFollowSubject,
  relation,
  toFollow,
} from "../src/lib/follows.ts";
import { REAUTH_FOLLOW_MESSAGE, followErrorResponse } from "../src/lib/followApi.ts";
import { REAUTH_HEADER } from "../src/lib/apiErrors.ts";
import { FOLLOW_SCOPE_COLLECTION, PREVIOUS_OAUTH_SCOPE, OAUTH_SCOPE, ReauthRequiredError, scopeCanFollow } from "../src/lib/atproto/scopes.ts";
import * as derive from "../src/lib/appview/derive.ts";
import { openStore } from "../src/lib/appview/store.ts";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

const RKEY_RE = /^[A-Za-z0-9._:~-]{1,512}$/;
const A = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const B = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
const C = "did:plc:cccccccccccccccccccccccc";
const D = "did:plc:dddddddddddddddddddddddd";
const WEB = "did:web:tv.example.com";
const WEB_PORT = "did:web:localhost%3A8443";

console.log("record key: the subject's DID, rkey-safe and reversible");
{
  check("did:plc is its own key", followRkey(A) === A && RKEY_RE.test(followRkey(A)));
  check("did:web is its own key", followRkey(WEB) === WEB && RKEY_RE.test(followRkey(WEB)));
  check("'%' becomes '~' (a did:web port)", followRkey(WEB_PORT) === "did:web:localhost~3A8443" && RKEY_RE.test(followRkey(WEB_PORT)));
  for (const d of [A, B, WEB, WEB_PORT]) check(`round trip ${d}`, didFromFollowRkey(followRkey(d)) === d);
  check("deterministic: the same subject, the same key (follow is an idempotent put)", followRkey(B) === followRkey(B));
  check("distinct subjects, distinct keys", new Set([A, B, WEB, WEB_PORT].map(followRkey)).size === 4);
  let threw = false;
  try {
    followRkey("not a did");
  } catch {
    threw = true;
  }
  check("not a DID: no key", threw);
  check("a key that isn't a DID decodes to null", didFromFollowRkey("3m2abc") === null && didFromFollowRkey("did:plc:short") === null);
  check("a key with '%' is not ours", didFromFollowRkey("did:web:localhost%3A8443") === null);
  check("'.' and '..' are never keys", didFromFollowRkey(".") === null && didFromFollowRkey("..") === null);
}

console.log("record shape and validation");
{
  const now = new Date("2026-12-08T12:00:00Z");
  const r = buildFollowRecord(B, now);
  check("record: $type, subject, createdAt only", JSON.stringify(r) === JSON.stringify({ $type: FOLLOW_COLLECTION, subject: B, createdAt: now.toISOString() }));
  const f = toFollow(followRkey(B), r);
  check("read back", f?.subject === B && f.createdMs === now.getTime());
  check("key must match the subject", toFollow(followRkey(C), r) === null);
  check("no subject / not a DID: ignored", toFollow(followRkey(B), { createdAt: now.toISOString() }) === null && toFollow(followRkey(B), { subject: "bob", createdAt: "x" }) === null);
  check("no createdAt: kept, dated 0", toFollow(followRkey(B), { subject: B })?.createdMs === 0);
  check("not an object: ignored", toFollow(followRkey(B), null) === null && toFollow(followRkey(B), [B]) === null);
  check("the collection is tvlog's own, never app.bsky.graph.follow", FOLLOW_COLLECTION === "at.stim.tv.follow" && FOLLOW_SCOPE_COLLECTION === FOLLOW_COLLECTION);
  const lex = JSON.parse(fs.readFileSync(new URL("../lexicons/at.stim.tv.follow.json", import.meta.url), "utf8"));
  check("lexicon: key any, subject did, createdAt datetime", lex.defs.main.key === "any" && lex.defs.main.record.properties.subject.format === "did" && lex.defs.main.record.properties.createdAt.format === "datetime");
}

console.log("API subject rule");
{
  check("a DID is accepted", JSON.stringify(parseFollowSubject(B, A)) === JSON.stringify({ ok: true, did: B }));
  check("yourself is refused", !parseFollowSubject(A, A).ok);
  check("a handle / junk / missing is refused", !parseFollowSubject("bob.bsky.social", A).ok && !parseFollowSubject("", A).ok && !parseFollowSubject(undefined, A).ok && !parseFollowSubject(42, A).ok);
}

console.log("scope handling: an old session is asked only at the button");
{
  // PREVIOUS_OAUTH_SCOPE is now the release after follows (it lacks only
  // the season/episode favorite grants).
  const beforeFollows = PREVIOUS_OAUTH_SCOPE.replace(" repo:at.stim.tv.follow", "");
  check("the release before follows can't follow; later ones can", !scopeCanFollow(beforeFollows) && scopeCanFollow(PREVIOUS_OAUTH_SCOPE) && scopeCanFollow(OAUTH_SCOPE));
  for (const [label, err] of [
    ["tvlog's own refusal (ReauthRequiredError)", new ReauthRequiredError()],
    ["the PDS's missing-scope refusal", Object.assign(new Error(`Missing required scope "repo:${FOLLOW_COLLECTION}?action=create"`), { status: 403 })],
  ] as const) {
    const res = followErrorResponse(err);
    const body = (await res.json()) as { reauth?: boolean; error?: string };
    check(`${label}: 403 { reauth: true }`, res.status === 403 && body.reauth === true && body.error === REAUTH_FOLLOW_MESSAGE);
    check(`${label}: no ${REAUTH_HEADER} header (no global "tvlog was updated" card)`, res.headers.get(REAUTH_HEADER) === null);
  }
  const other = followErrorResponse(new Error("boom"));
  check("anything else: the usual 503, not a reauth", other.status === 503 && ((await other.json()) as { reauth?: boolean }).reauth === undefined);
  const route = fs.readFileSync(new URL("../src/app/api/follow/route.ts", import.meta.url), "utf8");
  check("the route answers refusals through followErrorResponse only", route.includes("followErrorResponse(err)") && !route.includes("upstreamError("));
  const scopeRoute = fs.readFileSync(new URL("../src/app/api/auth/scope/route.ts", import.meta.url), "utf8");
  check("the global card's check (/api/auth/scope) doesn't ask about follows", !/[Ff]ollow/.test(scopeRoute));
  const button = fs.readFileSync(new URL("../src/components/FollowButton.tsx", import.meta.url), "utf8");
  check("the button resumes from session storage, never from the URL", button.includes("sessionStorage") && !button.includes("searchParams"));
}

console.log("relation and mutuals (pure)");
{
  check("relations", relation(false, false) === "none" && relation(true, false) === "following" && relation(false, true) === "followsYou" && relation(true, true) === "friends");
  check("mutuals keep the following order", JSON.stringify(mutuals([D, B, C], [C, A, D])) === JSON.stringify([D, C]));
  check("no mutuals", mutuals([B], [C]).length === 0 && mutuals([], [A]).length === 0);
}

console.log("the index: derive, backfill plan, stream, write-through, queries");
{
  check("indexed collection", derive.isIndexedCollection(FOLLOW_COLLECTION));
  check("on the DID-filtered stream (PUBLIC_COLLECTIONS)", (derive.PUBLIC_COLLECTIONS as readonly string[]).includes(FOLLOW_COLLECTION));
  const { planFor } = await import("../src/lib/appview/backfill.ts").catch(() => ({ planFor: null }));
  if (planFor) {
    const base = {
      did: A, handle: null, pds: "https://pds.example", diarySpace: null, watchlistSpace: null, addedAt: 0,
      backfillState: "complete" as const, backfillStartedAt: null, backfillCompletedAt: null, backfillError: null,
      backfillPages: null, backfillMs: null, lastReconcileAt: null, favoritesIndexedAt: null, followsIndexedAt: null,
    settingsIndexedAt: null, ratingsIndexedAt: null,
    };
    for (const routing of ["public", "space"] as const) {
      const item = planFor({ ...base, routing, diarySpace: routing === "space" ? `at:space/${A}/at.stim.tv.diary/diary` : null }).find((p: { collection: string }) => p.collection === FOLLOW_COLLECTION);
      check(`${routing} account: follows read from the public repo`, item?.dest.kind === "publicRepo" && item.source === "repo");
    }
  } else {
    // backfill.ts uses "@/..." imports: check its source instead.
    const src = fs.readFileSync(new URL("../src/lib/appview/backfill.ts", import.meta.url), "utf8");
    check("backfill plan reads follows from the public repo", /\{ collection: FOLLOW, dest: PUBLIC_REPO, source: "repo" \}/.test(src));
  }
  const s = openStore(":memory:");
  const put = (who: string, subject: string, rkey = followRkey(subject)) =>
    s.applyUpsert(who, FOLLOW_COLLECTION, rkey, `bafy-${who.slice(-3)}-${subject.slice(-3)}`, "repo", buildFollowRecord(subject, new Date(Date.parse("2026-12-08T00:00:00Z") + s.tvFollowTotal() * 1000)));
  for (const d of [A, B, C, D]) s.upsertAccount({ did: d, handle: null, pds: null, routing: "public", diarySpace: null, watchlistSpace: null });
  put(A, B);
  put(A, C);
  put(B, A);
  put(C, D);
  put(D, A);
  put(A, A); // a self-follow record from another client: not a follow
  put(B, C, followRkey(D)); // key doesn't match the subject: ignored
  check("rows for usable records only", s.tvFollowTotal() === 5, s.tvFollowTotal());
  check("A follows B and C (newest first)", JSON.stringify(s.tvFollowing(A, 10).map((f) => f.did)) === JSON.stringify([C, B]));
  check("A's followers: B and D", s.tvFollowers(A, 10).map((f) => f.did).sort().join() === [B, D].sort().join());
  check("A's mutuals: B only", JSON.stringify(s.tvMutuals(A, 10)) === JSON.stringify([B]));
  check("counts", JSON.stringify(s.tvFollowCounts(A)) === JSON.stringify({ following: 2, followers: 2, mutuals: 1 }));
  check("does B follow A? one indexed lookup", s.tvFollows(B, A) && !s.tvFollows(C, A));
  check("index mutuals = the pure rule", JSON.stringify(s.tvMutuals(A, 10)) === JSON.stringify(mutuals(s.tvFollowing(A, 10).map((f) => f.did), s.tvFollowers(A, 10).map((f) => f.did))));
  const again = put(A, B);
  check("re-following is idempotent (same key, same cid: unchanged)", again === "unchanged" && s.tvFollowTotal() === 5);
  s.applyDelete(A, FOLLOW_COLLECTION, followRkey(B));
  check("unfollow: the row goes, the mutual too", !s.tvFollows(A, B) && s.tvMutuals(A, 10).length === 0 && s.tvFollowCounts(A).mutuals === 0);
  // Backfill: staged follows swap in, and the account is marked as read.
  s.stagePage(C, [{ collection: FOLLOW_COLLECTION, rkey: followRkey(B), cid: "bafy-c-b", source: "repo", value: buildFollowRecord(B) }]);
  s.commitStage(C, [FOLLOW_COLLECTION], new Set(), { pages: 1, ms: 1, at: 1234 });
  check("a backfill that read follows sets followsIndexedAt and replaces the rows", s.getAccount(C)?.followsIndexedAt === 1234 && s.tvFollows(C, B) && !s.tvFollows(C, D));
  check("an account never read has followsIndexedAt null", s.getAccount(D)?.followsIndexedAt === null);
  check("table counts carry follows (metrics)", s.tableCounts().follows === s.tvFollowTotal());
  // The Activity row's follow set: tvlog follows only (v11). A Bluesky
  // list is stored only for a viewer who turned suggestions on, apart.
  const V = "did:plc:viewerzzzzzzzzzzzzzzzzzz";
  check("a Bluesky list without opting in is not stored", s.replaceFollows(V, [B], false, 1) === false && s.followList(V) === null);
  s.setBskySuggest(V, true, 1);
  check("opted in: stored apart from the row's set", s.replaceFollows(V, [B], false, 1) === true && s.blueskyFollowsOnTvlog(V, 10).includes(B) && !s.hasRowFollows(V));
  s.setTvlogRowFollows(V, [C, D]);
  check("tvlog follows are the row's set", s.hasRowFollows(V) && s.friendsCandidates(V, 0, 10).length === 0);
  s.setBskySuggest(V, false, 2);
  check("opted out: the Bluesky list is gone, tvlog follows stay", s.followList(V) === null && s.blueskyFollowsOnTvlog(V, 10).length === 0 && s.hasRowFollows(V));
  s.setTvlogRowFollows(V, []);
  check("tvlog follows emptied: nothing", !s.hasRowFollows(V));
  s.close();
}

console.log("migration v7 -> v8");
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "follow-mig-"));
  const file = path.join(dir, "appview.sqlite");
  const s = openStore(file);
  s.upsertAccount({ did: A, handle: null, pds: null, routing: "public", diarySpace: null, watchlistSpace: null });
  s.stagePage(A, []);
  s.commitStage(A, [], new Set(), { pages: 0, ms: 0, at: 99 });
  s.close();
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
  const raw = new DatabaseSync(file);
  raw.exec("ALTER TABLE network_profiles DROP COLUMN tv_display_name; ALTER TABLE network_profiles DROP COLUMN tv_checked_at; ALTER TABLE network_profiles DROP COLUMN name_lc; ALTER TABLE network_profiles DROP COLUMN tv_name_lc; ALTER TABLE network_accounts DROP COLUMN logs_seen; ALTER TABLE accounts DROP COLUMN settings_indexed_at;");
  raw.exec("DROP INDEX list_items_by_position; ALTER TABLE list_items DROP COLUMN position; DROP TABLE favorites; CREATE TABLE favorites (did TEXT NOT NULL, rkey TEXT NOT NULL, tmdb_id INTEGER NOT NULL, season INTEGER, episode INTEGER, title TEXT, poster_url TEXT, created_at TEXT NOT NULL, created_ms INTEGER NOT NULL, PRIMARY KEY (did, rkey)) WITHOUT ROWID; CREATE INDEX favorites_by_time ON favorites (did, created_ms DESC); DROP TABLE tv_follows; ALTER TABLE accounts DROP COLUMN follows_indexed_at; ALTER TABLE follows DROP COLUMN via; DROP TABLE friend_notes; DROP TABLE friend_spaces; DROP TABLE bsky_follows; DROP TABLE suggest_prefs; DROP TABLE suggest_dismissed; ALTER TABLE network_logs DROP COLUMN note; ALTER TABLE network_logs DROP COLUMN rewatch; DROP TABLE network_events; DROP TABLE note_likes; DROP TABLE notifications; DROP TABLE notifications_seen; DROP TABLE note_replies; DROP TABLE show_meta; DROP TABLE show_genres; DROP TABLE genre_names; DROP TABLE ratings; ALTER TABLE accounts DROP COLUMN ratings_indexed_at; PRAGMA user_version = 7;");
  raw.prepare("INSERT INTO follows (viewer, did) VALUES (?, ?)").run(A, B);
  raw.prepare("INSERT INTO follow_lists (viewer, fetched_at, follows, truncated) VALUES (?, 1, 1, 0)").run(A);
  check("set up: a v7 file with a reconciled account and a Bluesky follow", (raw.prepare("SELECT last_reconcile_at AS t FROM accounts").get() as { t: number }).t === 99);
  raw.close();
  const m = openStore(file);
  check("opens at v19 (the ladder end)", m.schemaVersion() === 19);
  check("v8 made existing follow rows Bluesky follows; v11 deleted them (nobody had opted in)", !m.isFollowed(B) && m.followList(A) === null);
  check("every account re-reads (last_reconcile_at cleared) and has no follows read yet", m.getAccount(A)?.lastReconcileAt === null && m.getAccount(A)?.followsIndexedAt === null);
  check("tv_follows usable", m.tvFollowTotal() === 0);
  m.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log("Follow all (the home's question): members only, skips followed and self, idempotent, capped");
{
  const { followAllTargets, FOLLOW_ALL_MAX } = await import("../src/lib/follows.ts");
  const s = openStore(":memory:");
  const V = "did:plc:viewerzzzzzzzzzzzzzzzzzz";
  const [M1, M2, NM, F] = [A, B, C, D];
  // M1, M2, F are members (signed in here); NM is not on tvlog.
  for (const d of [M1, M2, F]) s.upsertAccount({ did: d, handle: null, pds: null, routing: "public", diarySpace: null, watchlistSpace: null });
  check("before a tap nothing is stored or read (no list, not opted in)", s.followList(V) === null && s.bskySuggest(V) === null);
  s.setBskySuggest(V, true, 1);
  s.replaceFollows(V, [M1, M2, NM, F, V], false, 1);
  const members = s.blueskyFollowsOnTvlog(V, 500);
  check("candidates are members only (not NM), never the viewer", members.length === 3 && !members.includes(NM) && !members.includes(V), members);
  const first = followAllTargets(members, new Set([F]), V);
  check("skips the already-followed (F)", first.dids.length === 2 && !first.dids.includes(F) && !first.capped, first);
  const again = followAllTargets(members, new Set([F, ...first.dids]), V);
  check("idempotent: a second tap follows no one", again.dids.length === 0);
  const many = Array.from({ length: 150 }, (_, i) => `did:plc:${String(i).padStart(24, "a")}`);
  const capped = followAllTargets([...many, ...many], new Set(), V);
  check("capped per tap (and says so), de-duplicated", capped.dids.length === FOLLOW_ALL_MAX && capped.capped && new Set(capped.dids).size === capped.dids.length);
  const src = fs.readFileSync(new URL("../src/lib/followAll.ts", import.meta.url), "utf8");
  check("writes go through putFollow (write seam, budget) and stop at the first refusal", /await putFollow\(agent, viewer, did\)/.test(src) && /stopped = true;\s*break;/.test(src) && /isReauthError\(err\) && done\.length === 0/.test(src));
  s.close();
}

console.log("never written: app.bsky.*, social.popfeed.*, movies");
{
  const files = ["src/lib/atproto/follows.ts", "src/app/api/follow/route.ts", "src/lib/social/follow.ts", "src/lib/social/person.ts", "src/lib/social/remote.ts"];
  for (const f of files) {
    const t = fs.readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
    check(`${f}: no app.bsky / popfeed collection named`, !/app\.bsky\.graph\.follow|social\.popfeed/.test(t));
  }
  const remote = fs.readFileSync(new URL("../src/lib/social/remote.ts", import.meta.url), "utf8");
  check("someone else's PDS is only fetched through safeFetch (guardedGetJson)", remote.includes("guardedGetJson") && !/\bfetch\(/.test(remote));
  const follow = fs.readFileSync(new URL("../src/lib/social/follow.ts", import.meta.url), "utf8");
  check("'does X follow me' reads X's follows list, never a getRecord at the viewer's key", !follow.includes("getPublicRecord") && follow.includes("listPublicRecords"));
}

console.log(failures === 0 ? "\nall checks passed" : `\n${failures} check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
