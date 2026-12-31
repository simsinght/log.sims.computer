/**
 * Standalone checks for in-app notifications (src/lib/notifications): one
 * per (recipient, kind, actor, subject), undo retracts and redo revives the
 * same row (no spam), seen / unread, retention and caps, recipients must be
 * signed in here, the per-actor rate cap, paging, the network socket's
 * follows, and the wiring in the source. No network, no accounts. Run with
 * `node scripts/notifications-check.ts` (Node >= 22.18).
 */
import fs from "node:fs";
import path from "node:path";
import { openStore, type Store } from "../src/lib/appview/store.ts";
import { NOTIFY_LIMITS, decodeCursor, encodeCursor, isUnread, subjectFor } from "../src/lib/notifications/core.ts";
import { notifyFollow, notifyLike, retractFollow, retractLike } from "../src/lib/notifications/record.ts";
import { createFriends } from "../src/lib/friends/core.ts";
import { buildFollowRecord, followRkey } from "../src/lib/follows.ts";
import type { JetEvent } from "../src/lib/appview/jetstream.ts";
import { PTR_MIN_SPIN_MS, PTR_THRESHOLD_PX, pullDistance, pullIntent } from "../src/lib/client/pullToRefresh.ts";
import { BELL_MIN_GAP_MS, refreshWouldDisturb } from "../src/lib/client/notifyStamp.ts";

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

const A = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa"; // recipient, signed in here
const B = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
const C = "did:plc:cccccccccccccccccccccccc";
const X = "did:plc:xxxxxxxxxxxxxxxxxxxxxxxx"; // not signed in here
const LOG = "3lzaaaaaaaaa2";
const T0 = Date.parse("2026-12-10T12:00:00Z");
const DAY = 86_400_000;

function fresh(): Store {
  const s = openStore(":memory:");
  s.upsertAccount({ did: A, handle: "a.test", pds: null, routing: "public", diarySpace: null, watchlistSpace: null });
  return s;
}
const live = (s: Store, r = A) => s.notificationsPage(r, null, 1000);
const line = (s: Store, r = A) => live(s, r).map((n) => `${n.kind}:${n.actor}:${n.subject}`).join(",");

console.log("dedupe: one per (recipient, kind, actor, subject)");
{
  const s = fresh();
  notifyFollow(s, B, A, T0);
  notifyFollow(s, B, A, T0 + 1);
  check("follow twice: one notification", line(s) === `follow:${B}:`);
  notifyLike(s, B, A, LOG, T0 + 2);
  notifyLike(s, B, A, LOG, T0 + 3);
  notifyLike(s, B, A, "3lzaaaaaaaaa3", T0 + 4);
  check("a like per note, each once", live(s).length === 3);
  check("subjects: '' for a follow, the log rkey for a like", subjectFor("follow", "x") === "" && subjectFor("like", LOG) === LOG);
}

console.log("undo retracts; redo revives the same row (follow → unfollow → follow can't spam)");
{
  const s = fresh();
  notifyFollow(s, B, A, T0);
  s.markNotificationsSeen(A, T0 + 10);
  retractFollow(s, B, A, T0 + 20);
  check("unfollow: hidden at once", live(s).length === 0);
  notifyFollow(s, B, A, T0 + 30);
  const rows = live(s);
  check("follow again: the same row, its first date", rows.length === 1 && rows[0].createdMs === T0, rows);
  check("...and still seen (no new dot)", !s.hasUnreadNotifications(A));
  for (let i = 0; i < 50; i++) {
    retractFollow(s, B, A, T0 + 100 + i);
    notifyFollow(s, B, A, T0 + 100 + i);
  }
  check("fifty more toggles: still one row, still seen", live(s).length === 1 && !s.hasUnreadNotifications(A));
  notifyLike(s, C, A, LOG, T0 + 200);
  retractLike(s, C, A, LOG, T0 + 201);
  check("unlike retracts the like notification", line(s) === `follow:${B}:`);
  // A tombstone lasts a week; after it, a redo is a new notification.
  s.pruneNotifications(T0 + 201 + NOTIFY_LIMITS.tombstoneMs + 1);
  notifyLike(s, C, A, LOG, T0 + 202 + NOTIFY_LIMITS.tombstoneMs);
  check("after the tombstone's week: a new one", live(s).some((n) => n.kind === "like" && n.createdMs === T0 + 202 + NOTIFY_LIMITS.tombstoneMs));
}

console.log("seen and unread");
{
  const s = fresh();
  check("nothing: no dot", !s.hasUnreadNotifications(A));
  notifyFollow(s, B, A, T0);
  check("a new one: the dot", s.hasUnreadNotifications(A) && isUnread(T0, s.notificationsSeenAt(A)));
  s.markNotificationsSeen(A, T0 + 5);
  check("opened You: no dot", !s.hasUnreadNotifications(A) && !isUnread(T0, s.notificationsSeenAt(A)));
  s.markNotificationsSeen(A, T0 - 100);
  check("seen never moves back", s.notificationsSeenAt(A) === T0 + 5);
  notifyLike(s, C, A, LOG, T0 + 10);
  check("a newer one: the dot again", s.hasUnreadNotifications(A));
  retractLike(s, C, A, LOG, T0 + 11);
  check("...and it goes when that one is retracted", !s.hasUnreadNotifications(A));
  check("never seen: everything unread", isUnread(1, null));
}

console.log("recipients: signed in here only; never yourself");
{
  const s = fresh();
  notifyFollow(s, B, X, T0);
  check("a recipient not signed in here gets nothing", live(s, X).length === 0);
  check("the outcome says so", s.notifyAdd({ recipient: X, kind: "follow", actor: B, subject: "", now: T0 }) === "notLocal");
  check("never about yourself", s.notifyAdd({ recipient: A, kind: "like", actor: A, subject: LOG, now: T0 }) === "self" && live(s).length === 0);
  notifyFollow(s, B, A, T0);
  s.pruneNotifications(T0 + 1);
  check("pruning keeps a signed-in recipient's", live(s).length === 1);
}

console.log("rate cap: an actor creates at most perActorPerHour an hour");
{
  const s = fresh();
  const recips = Array.from({ length: NOTIFY_LIMITS.perActorPerHour + 10 }, (_, i) => `did:plc:r${String(i).padStart(23, "0")}`);
  for (const r of recips) s.upsertAccount({ did: r, handle: null, pds: null, routing: "public", diarySpace: null, watchlistSpace: null });
  const outcomes = recips.map((r, i) => s.notifyAdd({ recipient: r, kind: "follow", actor: B, subject: "", now: T0 + i }));
  check(`the first ${NOTIFY_LIMITS.perActorPerHour} go in, the rest are refused`, outcomes.filter((o) => o === "added").length === NOTIFY_LIMITS.perActorPerHour && outcomes.filter((o) => o === "rateLimited").length === 10, outcomes);
  check("another actor is unaffected", s.notifyAdd({ recipient: A, kind: "follow", actor: C, subject: "", now: T0 }) === "added");
  check("an hour later the actor may again", s.notifyAdd({ recipient: recips[recips.length - 1], kind: "follow", actor: B, subject: "", now: T0 + 60 * 60_000 + 100 }) === "added");
  // Reviving a retracted one is not a new one (no cap spent, no spam).
  check("a revive is not counted against the cap", s.notifyRetract({ recipient: recips[0], kind: "follow", actor: B, subject: "", now: T0 + 50 }) && s.notifyAdd({ recipient: recips[0], kind: "follow", actor: B, subject: "", now: T0 + 51 }) === "revived");
}

console.log("retention: 90 days, ≤ 500 per recipient");
{
  const s = fresh();
  for (let i = 0; i < NOTIFY_LIMITS.perRecipient + 25; i++) {
    // Many actors (each under its own rate cap).
    s.notifyAdd({ recipient: A, kind: "follow", actor: `did:plc:a${String(i).padStart(23, "0")}`, subject: "", now: T0 + i * 1000 });
  }
  const rows = live(s);
  check(`capped at ${NOTIFY_LIMITS.perRecipient}, oldest dropped`, rows.length === NOTIFY_LIMITS.perRecipient && rows[rows.length - 1].createdMs === T0 + 25 * 1000, rows.length);
  s.notifyAdd({ recipient: A, kind: "like", actor: B, subject: LOG, now: T0 - 91 * DAY });
  s.pruneNotifications(T0 + 1000 * 600);
  check("older than 90 days: gone", !live(s).some((n) => n.createdMs < T0 - 90 * DAY));
  check("retention constants", NOTIFY_LIMITS.retentionMs === 90 * DAY && NOTIFY_LIMITS.perRecipient === 500);
}

console.log("paging");
{
  const s = fresh();
  for (let i = 0; i < 7; i++) s.notifyAdd({ recipient: A, kind: "like", actor: `did:plc:p${String(i).padStart(23, "0")}`, subject: LOG, now: T0 + (i % 3) });
  const seen: string[] = [];
  let cursor: ReturnType<typeof decodeCursor> = null;
  for (let page = 0; page < 10; page++) {
    const rows = s.notificationsPage(A, cursor, 3);
    for (const r of rows) seen.push(`${r.kind}:${r.actor}`);
    if (rows.length < 3) break;
    cursor = decodeCursor(encodeCursor(rows[rows.length - 1]));
  }
  check("pages cover every row once, ties included", seen.length === 7 && new Set(seen).size === 7, seen);
  check("a bad cursor is no cursor", decodeCursor("x") === null && decodeCursor(42) === null && decodeCursor("1:".padEnd(1000, "x")) === null);
}

console.log("the network socket: follows notify, unfollows retract");
{
  const s = fresh();
  const f = createFriends({
    store: s,
    now: () => T0,
    sleep: async () => {},
    log: () => {},
    listRecentLogs: async () => ({ records: [], complete: true }),
    fetchFollowsPage: async () => ({ dids: [] }),
    fetchProfiles: async () => [],
  });
  const ev = (did: string, subject: string, op: "create" | "delete"): JetEvent => ({
    kind: "commit",
    commit: { did, seq: 0, timeUs: T0 * 1000, operation: op, collection: "at.stim.tv.follow", rkey: followRkey(subject), cid: "bafyx", record: op === "delete" ? null : buildFollowRecord(subject, new Date(T0)) },
  });
  f.onEvent(ev(X, A, "create"));
  check("someone not signed in here follows A: A is notified", line(s) === `follow:${X}:`);
  f.onEvent(ev(X, A, "create"));
  check("the same commit again: still one", live(s).length === 1);
  f.onEvent(ev(X, A, "delete"));
  check("their unfollow retracts it", live(s).length === 0);
  f.onEvent(ev(X, C, "create"));
  check("a follow of someone not signed in here: nobody to notify", live(s, C).length === 0);
  f.onEvent({ kind: "commit", commit: { did: X, seq: 0, timeUs: T0 * 1000, operation: "create", collection: "at.stim.tv.follow", rkey: followRkey(A), cid: "bafyx", record: { subject: B } } });
  check("a follow whose key isn't its subject: no notification", live(s).length === 0);
}

console.log("wiring (source)");
{
  const svc = src("src/lib/appview/service.ts");
  check("write-through and stream: a new follow notifies (live only)", /liveSocial\(store, e\.did, e\.collection, e\.rkey, r === "inserted"/.test(svc) && /liveSocial\(store, c\.did, c\.collection, c\.rkey, r === "inserted"/.test(svc));
  check("a deleted follow retracts", /else retractFollow\(store, did, subject\)/.test(svc));
  check("backfill never notifies (commitStage is not hooked)", !/commitStage[\s\S]{0,200}notify/.test(svc));
  const store = src("src/lib/appview/store.ts");
  check("v14 adds the tables (v15: replies; later steps after)", /SOCIAL_MIGRATION,[\s\S]{0,200}REPLIES_MIGRATION,/.test(store) && /SHOW_META_MIGRATION,[\s\S]{0,200}RATINGS_MIGRATION,[\s\S]{0,200}RATINGS_OPTIONAL_MIGRATION,[\s\S]{0,400}POPFEED_MIGRATION,\s*\];/.test(store));
  const sql = src("src/lib/appview/socialStore.ts");
  check("notifications hold no text (DIDs, kind, the log rkey, times)", /CREATE TABLE notifications \(\s*recipient TEXT NOT NULL,\s*kind TEXT NOT NULL,\s*actor TEXT NOT NULL,\s*subject TEXT NOT NULL DEFAULT '',\s*created_ms INTEGER NOT NULL,\s*retracted_ms INTEGER,/.test(sql));
  const page = src("src/app/notifications/page.tsx");
  check("/notifications lists them (title Notifications)", /<PageTitle>Notifications<\/PageTitle>/.test(page) && /NotificationsList/.test(page));
  check("Activity is the feed again: no view switch", !/view=you|NotificationsList/.test(src("src/app/activity/page.tsx")));
  check("opening /notifications marks seen (POST /api/notifications/seen)", /\/api\/notifications\/seen/.test(src("src/components/NotificationsList.tsx")));
  const header = src("src/components/AppHeader.tsx");
  check("the bell is in the header: phones on home only, desktop everywhere", /<NotificationsBell className=\{`[^`]*\$\{pathname === "\/" \? "flex" : "hidden sm:flex"\}`\}/.test(header));
  const bell = src("src/components/NotificationsBell.tsx");
  check("the bell's dot comes from /api/notifications/unread, no number", /\/api\/notifications\/unread/.test(bell) && /data-unread-dot/.test(bell) && !/\{count\}/.test(bell));
  check("no dot on the home's Activity row any more", !/data-unread-dot|unread/.test(src("src/components/FriendsRow.tsx")) && !/hasUnreadNotifications/.test(src("src/app/page.tsx")));
  check("the hidden-suggestions list is not used as a block list", !/dismissedSuggestions|suggest_dismissed/.test(sql + src("src/lib/notifications/server.ts") + src("src/lib/notifications/record.ts")));
}

console.log("the home follows the bell: stamp, refresh rules");
{
  const s = fresh();
  const seen = new Set<string>();
  const step = (name: string) => {
    const st = s.notificationsStamp(A);
    check(name, !seen.has(st), st);
    seen.add(st);
  };
  step("a stamp with none");
  notifyFollow(s, B, A, T0);
  step("a follow changes the stamp");
  notifyLike(s, C, A, LOG, T0 + 5_000);
  step("a like changes it again");
  retractFollow(s, B, A, T0 + 9_000);
  step("an unfollow (retraction) changes it");
  notifyFollow(s, B, A, T0 + 12_000);
  step("a re-follow (the row revived with its old date) changes it");
  check("…per recipient", s.notificationsStamp(B) === "0.0.0.0");
  const before = s.notificationsStamp(A);
  s.markNotificationsSeen(A, T0 + 20_000);
  check("marking seen does not change it (the page's data did not change)", s.notificationsStamp(A) === before);
  s.close();

  // The app's own follow by an account the index doesn't hold yet: the edge is there
  // as soon as the notification, so the followed person's "Follows you" tile can show.
  const t = fresh();
  check("before: no edge for an unregistered follower", t.tvFollowers(A, 10).length === 0);
  check("ownFollowApply adds the edge", t.ownFollowApply(B, followRkey(A), A, T0) && t.tvFollowers(A, 10).map((f) => f.did).join() === B);
  check("…idempotent", !t.ownFollowApply(B, followRkey(A), A, T0 + 1) && t.tvFollowers(A, 10).length === 1);
  check("…and the unfollow removes it", t.ownFollowApply(B, followRkey(A), null, 0) && t.tvFollowers(A, 10).length === 0);
  t.close();
  const route = src("src/app/api/follow/route.ts");
  check("/api/follow: the edge before the notification", route.indexOf("ownFollowApply(agent.did, rkey, parsed.did") > 0 && route.indexOf("ownFollowApply(agent.did, rkey, parsed.did") < route.indexOf("notifyFollow(store, agent.did, parsed.did)"));

  const doc = (dialog: boolean, active: { tagName: string; isContentEditable?: boolean } | null) =>
    ({ querySelector: () => (dialog ? ({} as Element) : null), activeElement: active }) as unknown as Pick<Document, "querySelector" | "activeElement">;
  check("refresh may run: nothing open, nothing focused", !refreshWouldDisturb(doc(false, null)) && !refreshWouldDisturb(doc(false, { tagName: "A" })));
  check("…not while a sheet or dialog is open", refreshWouldDisturb(doc(true, null)));
  {
    const asked: string[] = [];
    refreshWouldDisturb({ querySelector: (q: string) => (asked.push(q), null), activeElement: null } as unknown as Pick<Document, "querySelector" | "activeElement">);
    check("…nor while a hold menu is open (HoldMenu's [data-hold-menu])", asked.some((q) => q.includes("[data-hold-menu]")));
  }
  check("…not while typing", ["INPUT", "TEXTAREA", "SELECT"].every((t) => refreshWouldDisturb(doc(false, { tagName: t }))) && refreshWouldDisturb(doc(false, { tagName: "DIV", isContentEditable: true })));
  check("timing: the bell asks at most every 60 s on return to the foreground", BELL_MIN_GAP_MS === 60_000);

  const bell = src("src/components/NotificationsBell.tsx");
  check("the bell asks on route change and on return to the foreground (no polling), and publishes", /\[onNotifications, pathname\]/.test(bell) && /visibilitychange/.test(bell) && /pageshow/.test(bell) && !/setInterval\(/.test(bell) && /publishNotifyState\(/.test(bell));
  const page = src("src/app/page.tsx");
  check("the home reads the stamp before its rows and renders HomeFreshness with it", page.indexOf("notificationsStamp(session.did)") > 0 && page.indexOf("notificationsStamp(session.did)") < page.indexOf("friendsRowFor(session.did)") && /<HomeFreshness stamp=\{notifyStamp\} renderedAt=\{renderedAt\} sourcesPending=\{sourcesPending\} \/>/.test(page));
  const hf = src("src/components/HomeFreshness.tsx");
  check("HomeFreshness: router.refresh, guarded, only on a different stamp (also for a cached home shown again)", /router\.refresh\(\)/.test(hf) && /refreshWouldDisturb\(document\)/.test(hf) && /s\.stamp === p\.stamp/.test(hf) && /lastNotifyState\(\)/.test(hf));
  // The one other refresh (src/lib/client/homeAge.ts): on return to the
  // foreground, only for a home past HOME_REFRESH_MS; never polling.
  // Two one-shot timers: the mount-time look, and the pending-sources
  // refresh (once per mounted page, SOURCES_PENDING_REFRESH_MS).
  check("…no pageshow, interval or retry timer; visibility only for a home past its age", !/pageshow|setInterval/.test(hf) && (hf.match(/setTimeout\(/g) ?? []).length === 2 && /homeIsStale\(/.test(hf) && (hf.match(/visibilitychange/g) ?? []).length === 2);
  check("…the pending-sources refresh fires once per mount (a ref, never reset)", /pendingFired\.current = true/.test(hf) && !/pendingFired\.current = false/.test(hf) && /if \(!sourcesPending \|\| pendingFired\.current\) return;/.test(hf));
  check("…only for a bell answer read after the page was rendered", /s\.at <= p\.renderedAt/.test(hf));
  const ps = openStore(":memory:");
  const plan = ps.explain(
    `SELECT COALESCE(MAX(created_ms), 0) AS c, COALESCE(MAX(retracted_ms), 0) AS r,
           SUM(retracted_ms IS NULL) AS live FROM notifications WHERE recipient = ?`,
    A,
  ).join(" | ");
  check("the home's stamp read is one indexed range read (the recipient's rows only)", /SEARCH notifications USING/.test(plan) && !/SCAN notifications/.test(plan), plan);
  check("…and notificationsStamp runs exactly that statement", src("src/lib/appview/socialStore.ts").includes("SUM(retracted_ms IS NULL) AS live FROM notifications WHERE recipient = ?"));
  ps.close();
  const unreadRoute = src("src/app/api/notifications/unread/route.ts");
  check("the stamp rides on the existing unread call (one request, no new route)", /stamp: notificationsStamp\(agent\.did\)/.test(unreadRoute) && /unread: hasUnreadNotifications/.test(unreadRoute));
  check("no polling anywhere in the bell", !/setInterval|setTimeout/.test(bell));
}

console.log("the home's pull to refresh");
{
  check("small moves don't decide", pullIntent(3, 4, 0) === "wait");
  check("a downward drag at the very top is a pull", pullIntent(2, 20, 0) === "pull");
  check("a sideways swipe (a row scrolling) is not", pullIntent(30, 10, 0) === "none" && pullIntent(-30, 12, 0) === "none");
  check("a diagonal that isn't mostly downward is not", pullIntent(15, 18, 0) === "none");
  check("upward is not", pullIntent(0, -20, 0) === "none");
  check("scrolled down at all: not", pullIntent(0, 40, 1) === "none");
  check("resistance: the content moves less than the finger, and never past 140", pullDistance(100) < 100 && pullDistance(5000) <= 140 && pullDistance(-10) === 0);
  const travel = (() => { let d = 0; while (pullDistance(d) < PTR_THRESHOLD_PX) d++; return d; })();
  check(`threshold ${PTR_THRESHOLD_PX}pt of stretch is about 120pt of finger travel (${travel})`, travel > 100 && travel < 140, travel);
  check("minimum spin 400 ms", PTR_MIN_SPIN_MS === 400);
  const ptr = src("src/components/PullToRefresh.tsx");
  check("touchstart/touchend passive; only touchmove is not", /"touchstart", onStart, \{ passive: true \}/.test(ptr) && /"touchend", onEnd, \{ passive: true \}/.test(ptr) && /"touchmove", onMove, \{ passive: false \}/.test(ptr));
  check("preventDefault only once the gesture is a pull", /if \(mode === "none" \|\| !start\) return;[\s\S]*mode = intent;\s*if \(mode === "none"\) return;\s*\}\s*if \(e\.cancelable\) e\.preventDefault\(\);/.test(ptr));
  check("not with a sheet open or while typing, not while one is in flight", /refreshWouldDisturb\(document\)/.test(ptr) && /busy\.current \|\|/.test(ptr));
  check("one user-initiated router.refresh plus one bell check; no timer-driven refresh", /startTransition\(\(\) => router\.refresh\(\)\)/.test(ptr) && /BELL_ASK_EVENT/.test(ptr) && !/setInterval/.test(ptr));
  check("the browser's own pull-to-refresh is contained on the home", /overscrollBehaviorY = "contain"/.test(ptr));
  check("no transform at rest (fixed sheets keep their anchor)", /dist > 0 \? `translate3d/.test(ptr));
  check("reduced motion: no stretch", /prefers-reduced-motion: reduce/.test(ptr));
  check("the home is wrapped in it", /<PullToRefresh>/.test(src("src/app/page.tsx")));
}

console.log(failures === 0 ? "\nall notifications checks passed" : `\n${failures} check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
