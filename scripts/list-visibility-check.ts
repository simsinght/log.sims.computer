/**
 * Offline checks for per-list visibility (src/lib/listHomes.ts,
 * src/lib/atproto/listMove.ts, the list grants in src/lib/atproto/scopes.ts,
 * src/lib/ownLists.ts, and the appview's write-through guard):
 *
 *  - home resolution: one list per rkey, the narrower home when a list is
 *    in two, strays from a cut-short move folded in (one per show) and
 *    reported for repair;
 *  - scope detection: the list collections in the friends / diary space
 *    entries; grants from before them read as "sign in again", or as
 *    unavailable for a day after a sign-in that came back without them;
 *  - the move: every pair of homes; then a failure at EVERY step of it, and
 *    after each the state is repaired: the list ends up in exactly one home,
 *    the old or the new one (the old when it failed before the new list
 *    record was written), with every item, and nothing anywhere else;
 *  - limits across homes (50 lists, 500 shows);
 *  - who sees what: owner / mutual / follower-only / stranger / signed-out
 *    x public / friends / private;
 *  - the public index: a list or item written to a space never reaches the
 *    appview's tables (the real write-through, on a temp store), and the
 *    owner's / viewers' space-list modules never write to the store.
 *
 * No network, no accounts. Run: node scripts/list-visibility-check.ts
 */
import "./app-loader.ts";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail).slice(0, 800)}`}`);
  }
}

const LH = await import("../src/lib/listHomes.ts");
const M = await import("../src/lib/atproto/listMove.ts");
const L = await import("../src/lib/lists.ts");
const scopes = await import("../src/lib/atproto/scopes.ts");

type Home = "public" | "friends" | "private";
const HOMES: Home[] = ["public", "friends", "private"];
const DID = "did:plc:listvischeck";
const OTHER = "did:plc:someoneelse";
const listUri = (rkey: string) => L.listUriFor(DID, rkey);
const item = (rkey: string, tmdbId: number) => ({
  uri: `at://${DID}/${L.LIST_ITEM_COLLECTION}/${L.customItemRkey(rkey, tmdbId)}`,
  value: L.customListItemRecord(listUri(rkey), { tmdbId, title: `Show ${tmdbId}` }, `2026-12-0${(tmdbId % 9) + 1}T00:00:00.000Z`),
});
const list = (rkey: string, name: string) => ({ uri: listUri(rkey), value: L.customListRecord(name, "2026-12-01T00:00:00.000Z") });

// ===============================================================================
console.log("home resolution");
{
  const r = LH.resolveHomes([
    { home: "public", lists: [list("3maaaaaaaaaaa", "Pub")], items: [item("3maaaaaaaaaaa", 1)] },
    { home: "friends", lists: [list("3mbbbbbbbbbbb", "Fr")], items: [item("3mbbbbbbbbbbb", 2), item("3mbbbbbbbbbbb", 3)] },
    { home: "private", lists: [list("3mccccccccccc", "Pr")], items: [] },
  ]);
  const by = new Map(r.lists.map((l) => [l.rkey, l]));
  check("one list per home, each in its home", by.get("3maaaaaaaaaaa")?.home === "public" && by.get("3mbbbbbbbbbbb")?.home === "friends" && by.get("3mccccccccccc")?.home === "private");
  check("items stay with their list", by.get("3mbbbbbbbbbbb")?.items.length === 2 && by.get("3maaaaaaaaaaa")?.items.length === 1);
  check("no anomalies", r.anomalies.length === 0);

  // A move public -> private cut short after the copy (both hold the list).
  const dup = LH.resolveHomes([
    { home: "public", lists: [list("3mddddddddddd", "D")], items: [item("3mddddddddddd", 1), item("3mddddddddddd", 2)] },
    { home: "private", lists: [list("3mddddddddddd", "D")], items: [item("3mddddddddddd", 1)] },
  ]);
  check("a list in two homes shows once", dup.lists.length === 1);
  check("... in the narrower home (never wider than the owner had it)", dup.lists[0]?.home === "private");
  check("... with every show once (union, deduped)", dup.lists[0]?.items.length === 2);
  check("... reported for repair", dup.anomalies[0]?.extraLists.join() === "public");

  // A move cut short before the list record: strays in the new home.
  const stray = LH.resolveHomes([
    { home: "friends", lists: [list("3meeeeeeeeeee", "E")], items: [item("3meeeeeeeeeee", 1)] },
    { home: "public", lists: [], items: [item("3meeeeeeeeeee", 1), item("3meeeeeeeeeee", 5)] },
  ]);
  check("stray items folded into the list (no duplicates)", stray.lists[0]?.home === "friends" && stray.lists[0].items.length === 2);
  check("... and reported", stray.anomalies[0]?.strayItems.join() === "public");

  const shelf = LH.resolveHomes([
    { home: "public", lists: [{ uri: listUri("tv_show_watchlist"), value: L.shelfListRecord("tv_show_watchlist", "2026-01-01T00:00:00.000Z") }], items: [] },
  ]);
  check("a shelf is never a custom list (no home choice)", shelf.lists.length === 0);

  const shown = LH.customListsOf(r.lists);
  check("readers label each list with its home", shown.map((l) => `${l.name}:${l.home}`).join() === "Fr:friends,Pr:private,Pub:public", shown);
  const m = LH.membershipsOf(r.lists, 2);
  check("add-to-list sheet: every home, the show's lists ticked", m.filter((x) => x.has).map((x) => x.rkey).join() === "3mbbbbbbbbbbb" && m.length === 3);
  check("parseListHome", LH.parseListHome("friends").ok && !LH.parseListHome("everyone").ok && LH.parseListHome(undefined).ok);
}

// ===============================================================================
console.log("scope detection");
{
  const perms = JSON.parse(fs.readFileSync(new URL("../lexicons/at.stim.tv.permissions.json", import.meta.url), "utf8"));
  type Perm = { spaceType: string; authority: string; skey: string; collection: string[]; action: string[]; manage: string[] };
  const entries: Perm[] = perms.defs.main.permissions;
  const token = (p: Perm, drop: string[] = []) => {
    const q = new URLSearchParams();
    q.set("authority", p.authority);
    q.set("skey", p.skey);
    for (const c of p.collection) if (!drop.includes(c)) q.append("collection", c);
    for (const a of p.action) q.append("action", a);
    for (const m of p.manage) q.append("manage", m);
    return `space:${p.spaceType}?${q.toString()}`;
  };
  for (const t of ["at.stim.tv.friends", "at.stim.tv.diary"]) {
    const e = entries.find((p) => p.spaceType === t);
    check(`permission set: ${t} entry has both list collections`, !!e && ["at.stim.tv.list", "at.stim.tv.listItem"].every((c) => e.collection.includes(c)), e);
  }
  const now = `atproto ${entries.map((p) => token(p)).join(" ")} repo:at.stim.tv.list repo:at.stim.tv.listItem`;
  const old = `atproto ${entries.map((p) => token(p, ["at.stim.tv.list", "at.stim.tv.listItem"])).join(" ")} repo:at.stim.tv.list`;
  check("a token from the republished set can keep Friends lists", scopes.scopeCanKeepListsIn(now, DID, "friends"));
  check("... and Private lists", scopes.scopeCanKeepListsIn(now, DID, "private"));
  check("a token from before (notes only): no Friends lists", !scopes.scopeCanKeepListsIn(old, DID, "friends"));
  check("... no Private lists", !scopes.scopeCanKeepListsIn(old, DID, "private"));
  check("the default client's scope: neither", !scopes.scopeCanKeepListsIn(scopes.OAUTH_SCOPE, DID, "friends") && !scopes.scopeCanKeepListsIn(scopes.OAUTH_SCOPE, DID, "private"));
  check("transition:generic: both", scopes.scopeCanKeepListsIn("atproto transition:generic", DID, "friends") && scopes.scopeCanKeepListsIn("atproto transition:generic", DID, "private"));
  check("a grant on someone else's space only: no", !scopes.scopeCanKeepListsIn(now.replaceAll("authority=*", `authority=${encodeURIComponent(OTHER)}`), DID, "private"));
  check("the clients' scope strings are unchanged (the grant rides in the include)", scopes.SPACES_OAUTH_SCOPE.includes("include:at.stim.tv.permissions"));

  const own = await import("../src/lib/ownLists.ts");
  const T = Date.parse("2026-12-09T12:00:00Z");
  check("access: with the grant, ok", own.homeAccessFromScope(now, DID, "friends", { method: "oauth" }, T) === "ok");
  check("access: without it, sign in again", own.homeAccessFromScope(old, DID, "private", { method: "oauth" }, T) === "reauth");
  check(
    "access: a sign-in for it came back without it < a day ago: unavailable (published after deploy)",
    own.homeAccessFromScope(old, DID, "friends", { method: "oauth", listsGrantMissingAt: T - 3_600_000 }, T) === "unavailable",
  );
  check(
    "access: ... a day later, offered again",
    own.homeAccessFromScope(old, DID, "friends", { method: "oauth", listsGrantMissingAt: T - 25 * 3_600_000 }, T) === "reauth",
  );
  check("access: an app password: the PDS decides (probe)", own.homeAccessFromScope(undefined, DID, "friends", { method: "app_password" }, T) === "probe");
  check("access: no sign-in method: unavailable", own.homeAccessFromScope(now, DID, "friends", {}, T) === "unavailable");
}

// ===============================================================================
// An in-memory set of homes behind HomeIO, with a failure switch.
class World {
  recs = new Map<Home, Map<string, Map<string, Record<string, unknown>>>>(HOMES.map((h) => [h, new Map()]));
  calls = 0;
  failAt = -1;
  failOnly: "create" | "remove" | "read" | null = null;
  // Also fail the first write after the injected failure (the undo).
  failUndo = false;
  failed = false;
  undoFailed = false;
  log: string[] = [];
  coll(h: Home, c: string) {
    const m = this.recs.get(h)!;
    let x = m.get(c);
    if (!x) m.set(c, (x = new Map()));
    return x;
  }
  tick(kind: "create" | "remove" | "read") {
    const n = this.calls++;
    if (this.failAt >= 0 && !this.failed && n >= this.failAt && (!this.failOnly || this.failOnly === kind)) {
      this.failed = true;
      throw new Error(`injected failure at call ${n} (${kind})`);
    }
    if (this.failed && this.failUndo && !this.undoFailed && kind !== "read") {
      this.undoFailed = true;
      throw new Error(`injected failure of the undo at call ${n} (${kind})`);
    }
  }
  io(): import("../src/lib/atproto/listMove.ts").HomeIO {
    return {
      getList: async (h, rkey) => {
        this.tick("read");
        return this.coll(h, M.LIST_COLLECTION).get(rkey) ?? null;
      },
      items: async (h, rkey) => {
        this.tick("read");
        return [...this.coll(h, M.LIST_ITEM_COLLECTION)]
          .filter(([, v]) => LH.itemListRkey(v) === rkey)
          .map(([k, v]) => ({ rkey: k, value: v }));
      },
      create: async (h, writes) => {
        this.tick("create");
        for (const w of writes) this.coll(h, w.collection).set(w.rkey, w.value);
        this.log.push(`create ${h} ${writes.length}`);
      },
      remove: async (h, writes) => {
        this.tick("remove");
        for (const w of writes) this.coll(h, w.collection).delete(w.rkey);
        this.log.push(`remove ${h} ${writes.length}`);
      },
    };
  }
  homes(): import("../src/lib/listHomes.ts").HomeRecords[] {
    return HOMES.map((h) => ({
      home: h,
      lists: [...this.coll(h, M.LIST_COLLECTION)].map(([k, v]) => ({ uri: listUri(k), value: v })),
      items: [...this.coll(h, M.LIST_ITEM_COLLECTION)].map(([k, v]) => ({ uri: `at://${DID}/${M.LIST_ITEM_COLLECTION}/${k}`, value: v })),
    }));
  }
  where(rkey: string): Home[] {
    return HOMES.filter((h) => this.coll(h, M.LIST_COLLECTION).has(rkey));
  }
  itemHomes(rkey: string): Home[] {
    return HOMES.filter((h) => [...this.coll(h, M.LIST_ITEM_COLLECTION).values()].some((v) => LH.itemListRkey(v) === rkey));
  }
}

const RK = "3mmmmmmmmmmmm";
function seed(home: Home, n: number): World {
  const w = new World();
  w.coll(home, M.LIST_COLLECTION).set(RK, L.customListRecord("Moving", "2026-12-01T00:00:00.000Z"));
  for (let i = 1; i <= n; i++) {
    const it = item(RK, 1000 + i);
    w.coll(home, M.LIST_ITEM_COLLECTION).set(L.customItemRkey(RK, 1000 + i), it.value);
  }
  return w;
}
function settled(w: World, n: number): { home: Home | null; ok: boolean; detail: unknown } {
  const homes = w.where(RK);
  const itemHomes = w.itemHomes(RK);
  const home = homes.length === 1 ? homes[0] : null;
  const count = home ? [...w.coll(home, M.LIST_ITEM_COLLECTION).values()].filter((v) => LH.itemListRkey(v) === RK).length : -1;
  const ok = !!home && count === n && itemHomes.every((h) => h === home);
  return { home, ok, detail: { homes, itemHomes, count } };
}

console.log("the move: every pair of homes");
for (const from of HOMES) {
  for (const to of HOMES) {
    if (from === to) continue;
    const w = seed(from, 230);
    const progress: string[] = [];
    const r = await M.moveList(w.io(), { rkey: RK, from, to, onProgress: (p) => progress.push(p.phase) });
    const s = settled(w, 230);
    check(`${from} -> ${to}: moved, every item, nothing left behind`, r.status === "moved" && s.ok && s.home === to, s.detail);
    check(`  batched (<= ${M.MOVE_BATCH} records a call)`, w.log.every((l) => Number(l.split(" ")[2]) <= M.MOVE_BATCH), w.log);
    check(`  progress reported`, progress.includes("copying") && progress.includes("removing"));
    const again = await M.moveList(w.io(), { rkey: RK, from, to });
    check(`  repeating it changes nothing`, again.status === "already" && settled(w, 230).home === to);
  }
}

console.log("the move, interrupted at every step, then the next visit's repair");
{
  const N = 150;
  for (const [from, to] of [
    ["public", "private"],
    ["private", "public"],
    ["public", "friends"],
    ["friends", "private"],
  ] as [Home, Home][]) {
    // How many I/O calls a clean move makes.
    const clean = seed(from, N);
    await M.moveList(clean.io(), { rkey: RK, from, to });
    const total = clean.calls;
    let allOk = true;
    let undone = 0;
    let finished = 0;
    for (let at = 0; at < total; at++) {
      for (const twice of [false, true]) {
        const w = seed(from, N);
        // `twice`: the undo fails too (the first write call after the failure).
        w.failAt = at;
        w.failUndo = twice;
        let threw = false;
        try {
          await M.moveList(w.io(), { rkey: RK, from, to });
        } catch {
          threw = true;
        }
        void threw;
        // What every reader shows right now: the list once, with every item, never wider than the owner had it.
        const view = LH.resolveHomes(w.homes());
        const shownOk =
          view.lists.length === 1 &&
          view.lists[0].items.length === N &&
          (view.lists[0].home === from || view.lists[0].home === to);
        // The next visit's repair (failures off).
        w.failAt = -1;
        w.failUndo = false;
        for (const a of view.anomalies) await M.repairList(w.io(), a);
        const s = settled(w, N);
        const ok = shownOk && s.ok && (s.home === from || s.home === to);
        if (!ok) {
          allOk = false;
          console.log(`    at call ${at}${twice ? " (undo cut short)" : ""}:`, JSON.stringify({ shownOk, ...s }));
        }
        if (s.home === from) undone++;
        else finished++;
      }
    }
    check(`${from} -> ${to}: a failure at any of ${total} steps never loses an item, never doubles the list, ends in one home`, allOk);
    check(`  (rolled back ${undone} times, finished ${finished} times)`, undone > 0 && finished > 0);
  }

  // A failure before the new home's list record: always the old home.
  const w = seed("public", 10);
  w.failAt = 0;
  w.failOnly = "create";
  let threw = false;
  try {
    await M.moveList(w.io(), { rkey: RK, from: "public", to: "private" });
  } catch (err) {
    threw = err instanceof M.ListMoveError;
  }
  const s = settled(w, 10);
  check("a copy that fails: the new copy is undone, the list stays where it was", threw && s.ok && s.home === "public", s.detail);

  // Wider-home moves cut short after the copy are rolled back by the repair, not finished.
  const v = seed("private", 5);
  const io = v.io();
  // Copy by hand to public (items + list record), as a move cut short before the old list was deleted.
  for (const [k, val] of v.coll("private", M.LIST_ITEM_COLLECTION)) v.coll("public", M.LIST_ITEM_COLLECTION).set(k, val);
  v.coll("public", M.LIST_COLLECTION).set(RK, v.coll("private", M.LIST_COLLECTION).get(RK)!);
  const view = LH.resolveHomes(v.homes());
  check("private -> public cut short: shown as private meanwhile", view.lists[0].home === "private");
  for (const a of view.anomalies) await M.repairList(io, a);
  check("... and the repair keeps it private (never widens on its own)", settled(v, 5).home === "private");
}

// ===============================================================================
console.log("limits across homes");
{
  const lists: { home: Home; rkey: string }[] = [];
  for (let i = 0; i < L.MAX_CUSTOM_LISTS; i++) {
    const home = HOMES[i % 3];
    lists.push({ home, rkey: `3n${String(i).padStart(11, "a")}` });
  }
  const resolved = LH.resolveHomes(
    HOMES.map((h) => ({ home: h, lists: lists.filter((l) => l.home === h).map((l) => list(l.rkey, l.rkey)), items: [] })),
  ).lists;
  check(`${L.MAX_CUSTOM_LISTS} lists spread over three homes: no room for another`, resolved.length === L.MAX_CUSTOM_LISTS && !LH.canAddList(resolved));
  check("one fewer: room", LH.canAddList(resolved.slice(1)));
  const many = { rkey: RK, home: "friends" as Home, list: list(RK, "x"), items: Array.from({ length: L.MAX_LIST_ITEMS }, (_, i) => item(RK, i + 1)) };
  check(`${L.MAX_LIST_ITEMS} shows: full`, !LH.canAddShow(many) && LH.canAddShow({ ...many, items: many.items.slice(1) }));
  check("the move's cost is checked up front (points for 500 shows)", M.movePoints(500) === 501 * 4);
}

// ===============================================================================
console.log("the Trakt import and other homes");
{
  const { computePlan } = await import("../src/lib/import/importer.ts");
  const priv = { kind: "space" as const, spaceUri: `at:space/${DID}/at.stim.tv.diary/diary` };
  const tl = (name: string, ids: number[]) => ({
    traktId: name,
    name,
    privacy: "public",
    shows: ids.map((tmdbId) => ({ tmdbId, title: `Show ${tmdbId}`, listedAt: "2026-01-01T00:00:00.000Z" })),
    movies: 0,
    mappedToShow: 0,
    other: 0,
  });
  const parsed = {
    events: [],
    works: [],
    rewatchFlags: [],
    watchlistEntries: [],
    customLists: [tl("Comfort", [1, 2]), tl("New one", [3])],
    moviesSkipped: { history: 0, watchlist: 0, lists: 0 },
  } as never;
  const plan = await computePlan(null, DID, parsed, {
    otherHomes: [
      {
        dest: priv,
        lists: [{ ...list("3mhhhhhhhhhhh", "comfort"), cid: "" }],
        items: [{ ...item("3mhhhhhhhhhhh", 1), cid: "" }],
      },
    ],
  });
  const comfort = plan.listPlans.find((p) => p.name === "Comfort");
  const fresh = plan.listPlans.find((p) => p.name === "New one");
  check("a Trakt list named like a Private list is matched (not a public duplicate)", comfort?.uri === listUri("3mhhhhhhhhhhh"));
  check("... its new shows go to its own home (the diary space), not the public repo", comfort?.dest?.kind === "space" && comfort.toAdd.map((e) => e.tmdbId).join() === "2");
  check("a new list from the import is public, as before", fresh?.uri === null && fresh.dest === undefined);
}

// ===============================================================================
console.log("who sees what");
{
  const expect: Record<string, Home[]> = {
    owner: ["public", "friends", "private"],
    mutual: ["public", "friends"],
    follower: ["public"],
    stranger: ["public"],
    signedOut: ["public"],
  };
  for (const [rel, homes] of Object.entries(expect)) {
    for (const h of HOMES) {
      const want = homes.includes(h);
      check(`${rel.padEnd(9)} x ${h.padEnd(7)}: ${want ? "sees" : "doesn't"}`, LH.canSeeHome(rel as never, h) === want);
    }
  }
}

// ===============================================================================
console.log("the public index never holds a space list");
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tvlog-lv-"));
  process.env.TVLOG_DATA_DIR = dir;
  const { openStore } = await import("../src/lib/appview/store.ts");
  const seedStore = openStore(path.join(dir, "appview.sqlite"));
  seedStore.upsertAccount({ did: DID, handle: null, pds: "https://pds.example", routing: "public", diarySpace: null, watchlistSpace: null });
  seedStore.close();
  const service = await import("../src/lib/appview/service.ts");
  const { notifyWrite } = await import("../src/lib/atproto/writeObserver.ts");
  const store = service.getStore()!;
  check("store open with the account registered", !!store);
  const space = { kind: "space" as const, spaceUri: `at:space/${DID}/at.stim.tv.friends/friends` };
  const pub = { kind: "publicRepo" as const };
  const li = item("3mfffffffffff", 7);
  notifyWrite({ op: "upsert", did: DID, dest: space, collection: L.LIST_COLLECTION, rkey: "3mfffffffffff", cid: "c1", record: list("3mfffffffffff", "Secret").value });
  notifyWrite({ op: "upsert", did: DID, dest: space, collection: L.LIST_ITEM_COLLECTION, rkey: L.customItemRkey("3mfffffffffff", 7), cid: "c2", record: li.value });
  const leaked = (store as unknown as { listRecordsRaw(d: string): unknown[] }).listRecordsRaw(DID).length + store.customListItemRecords(DID).length;
  check("a friends/private list and item written to a space: nothing in the index", leaked === 0, leaked);
  notifyWrite({ op: "upsert", did: DID, dest: pub, collection: L.LIST_COLLECTION, rkey: "3mggggggggggg", cid: "c3", record: list("3mggggggggggg", "Open").value });
  check("a public list is indexed as before", store.listRecordsRaw(DID).length === 1);
  // A move public -> space deletes the public copy; a move space -> public
  // deletes the space copy at the SAME key, which must not drop the public row.
  notifyWrite({ op: "delete", did: DID, dest: space, collection: L.LIST_COLLECTION, rkey: "3mggggggggggg" });
  check("a space delete at a public list's key leaves the public row", store.listRecordsRaw(DID).length === 1);
  notifyWrite({ op: "delete", did: DID, dest: pub, collection: L.LIST_COLLECTION, rkey: "3mggggggggggg" });
  check("a public delete removes it", store.listRecordsRaw(DID).length === 0);

  // By schema: the list tables carry no audience column, so anything in them
  // is public by construction; and the backfill reads lists from the public repo only.
  const { planFor } = await import("../src/lib/appview/backfill.ts");
  const plan = planFor({ did: DID, routing: "space", diarySpace: "at:space/x/at.stim.tv.diary/diary", watchlistSpace: null } as never);
  check(
    "backfill reads at.stim.tv.list / .listItem from the public repo only",
    plan.filter((p) => p.collection === L.LIST_COLLECTION || p.collection === L.LIST_ITEM_COLLECTION).every((p) => p.dest.kind === "publicRepo"),
  );
  for (const f of ["src/lib/ownLists.ts", "src/lib/friendsLists.ts"]) {
    const src = fs.readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
    check(`${f} never writes to the store (memory only)`, !/\b(applyUpsert|applyDelete|stagePage|commitStage|replace\w*\(|set(Friend|Private)\w*\(|upsertAccount)/.test(src));
  }
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} FAILED` : "\nall ok");
process.exit(failures ? 1 : 0);
