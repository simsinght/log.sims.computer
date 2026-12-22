/**
 * Offline checks for user-controlled order (src/lib/ordering.ts, the order
 * routes, the appview's position columns):
 *  - the sort rule: positioned first (ascending; ties newest, then key),
 *    then unpositioned in today's order; favorites and list items alike;
 *    hostile `position` values (charset, length, type) ignored;
 *  - first reorder: positioning only the moved item when it lands at the
 *    top or in the ordered prefix; batching the tail above the drop point
 *    otherwise, never more than MAX_WRITES_PER_MOVE; "too-far" beyond;
 *  - stale neighbours: the server re-anchors on `after`, then `before`;
 *    refuses when both are gone;
 *  - writes: one putRecord for one record, one applyWrites of updates for a
 *    batch, only `position` changed, to the right home (public repo, the
 *    friends space, the diary space) and the record's own collection;
 *  - the appview: migration v13 fills positions from stored JSON (invalid
 *    ones NULL) and kinds; the index orders favorites per kind;
 *  - a 1,500-favorite account: the per-kind query pages, the profile's top
 *    12 shows are right whatever the episodes, every move stays bounded.
 * Run: node scripts/ordering-check.ts. Exits non-zero on failure.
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
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

const ord = await import("../src/lib/ordering.ts");
const fav = await import("../src/lib/favorites.ts");
const lists = await import("../src/lib/lists.ts");
const { MAX_WRITES_PER_MOVE, planMove, applyPlan, positionedCount, maxDropIndex } = ord;

console.log("the sort rule");
{
  const f = (rkey: string, createdAt: string, position?: unknown) =>
    fav.toFavorite(rkey, { tmdbId: rkey, createdAt, ...(position === undefined ? {} : { position }) })!;
  const all = [
    f("1", "2026-12-01T00:00:00Z"),
    f("2", "2026-12-05T00:00:00Z"),
    f("3", "2026-12-03T00:00:00Z", "V"),
    f("4", "2026-12-02T00:00:00Z", "G"),
    f("5", "2026-12-04T00:00:00Z", "V"), // tie with 3: newer first
    f("6", "2026-12-06T00:00:00Z", "no spaces"),
    f("7", "2026-12-07T00:00:00Z", "x".repeat(65)),
    f("8", "2026-12-08T00:00:00Z", 42),
    f("9", "2026-12-09T00:00:00Z", "é"),
  ];
  const got = [...all].sort(fav.byOrder).map((x) => x.rkey).join();
  check("favorites: positioned first, ascending, ties newest; then the rest newest first; hostile ignored", got === "4,5,3,9,8,7,6,2,1", got);
  check("no positions at all: today's order (newest first)", [...all.slice(0, 2)].sort(fav.byOrder).map((x) => x.rkey).join() === "2,1");

  const uri = "at://did:plc:x/at.stim.tv.list/3l";
  const item = (id: number, addedAt: string, position?: unknown) => ({
    uri: `at://did:plc:x/at.stim.tv.listItem/3l-${id}`,
    value: { identifiers: { tmdbId: String(id) }, creativeWorkType: "tv_show", listUri: uri, title: `S${id}`, addedAt, ...(position === undefined ? {} : { position }) },
  });
  const shows = lists.listShowsOf(
    [item(1, "2026-12-01"), item(2, "2026-12-02"), item(3, "2026-12-03", "a"), item(4, "2026-12-04", "Z"), item(5, "2026-12-05", "a-b")],
    uri,
  );
  check("list items: positioned first, then newest add first; hostile ignored", shows.map((s) => s.tmdbId).join() === "4,3,5,2,1", shows.map((s) => s.tmdbId));
  check("list items carry their record key", shows[0].rkey === "3l-4");
}

const E = (key: string, position: string | null = null) => ({ key, position });

console.log("first reorder");
{
  const tail = ["a", "b", "c", "d", "e", "f"].map((k) => E(k));
  const top = planMove(tail, { key: "e", after: null, before: "a" });
  check("to the very top among unpositioned: one write (the moved item)", top.ok && top.writes.length === 1 && top.writes[0].key === "e" && top.order.join() === "e,a,b,c,d,f", top);
  const mid = planMove(tail, { key: "f", after: "b", before: "c" });
  check("between two unpositioned: a,b and the moved item, one batch", mid.ok && mid.writes.map((w) => w.key).join() === "a,b,f" && mid.order.join() === "a,b,f,c,d,e", mid);
  if (mid.ok) {
    const after = applyPlan(tail, mid);
    check("…their visible order holds, positions ascending", after[0].position! < after[1].position! && after[1].position! < after[2].position! && positionedCount(after) === 3);
    const sorted = [...after].sort(ord.byPosition((x: { key: string; position: string | null }) => x.position, (p, q) => tail.findIndex((t) => t.key === p.key) - tail.findIndex((t) => t.key === q.key)));
    check("…and readers sort it the same", sorted.map((x) => x.key).join() === mid.order.join());
    // Retry of the same move (a client resend): nothing more.
    const again = planMove(after, { key: "f", after: "b", before: "c" });
    check("retrying the same move: no writes (idempotent)", again.ok && again.writes.length === 0);
  }
  const prefix = [E("p1", "G"), E("p2", "V"), E("u1"), E("u2")];
  const into = planMove(prefix, { key: "u2", after: "p1", before: "p2" });
  check("into the ordered prefix: one write", into.ok && into.writes.length === 1 && into.writes[0].position > "G" && into.writes[0].position < "V");
  const end = planMove(prefix, { key: "u2", after: "p2", before: "u1" });
  check("at the end of the prefix: one write", end.ok && end.writes.length === 1 && end.writes[0].position > "V");
  const same = planMove(prefix, { key: "u1", after: "p2", before: "u2" });
  check("dropped where it was: nothing written", same.ok && same.writes.length === 0);
}

console.log("bounded batches");
{
  const many = Array.from({ length: 200 }, (_, i) => E(`k${i}`));
  const at = (t: number) => planMove(many, { key: "k199", after: `k${t - 1}`, before: `k${t}` });
  const ok = at(maxDropIndex(0));
  check(`drop at index ${maxDropIndex(0)} (P=0): ${MAX_WRITES_PER_MOVE} writes`, ok.ok && ok.writes.length === MAX_WRITES_PER_MOVE, ok.ok && ok.writes.length);
  const far = at(maxDropIndex(0) + 1);
  check("one further: refused (too-far)", !far.ok && far.reason === "too-far");
  const toTop = planMove(many, { key: "k150", after: null });
  check("move to top from deep in the tail: one write", toTop.ok && toTop.writes.length === 1);
}

console.log("stale neighbours (concurrent changes)");
{
  const cur = [E("a", "1"), E("b", "2"), E("c", "3"), E("d", "4")];
  const exact = planMove(cur, { key: "d", after: "a", before: "b" });
  check("fresh neighbours: placed between them, not recomputed", exact.ok && !exact.recomputed && exact.order.join() === "a,d,b,c");
  // The client thought c followed a (b moved elsewhere meanwhile).
  const stale = planMove(cur, { key: "d", after: "a", before: "c" });
  check("stale `before`: anchored after `after`, flagged recomputed", stale.ok && stale.recomputed && stale.order.join() === "a,d,b,c");
  const gone = planMove(cur, { key: "d", after: "zz", before: "c" });
  check("`after` gone: placed before `before`", gone.ok && gone.order.join() === "a,b,d,c");
  const both = planMove(cur, { key: "d", after: "zz", before: "yy" });
  check("both gone: refused (stale)", !both.ok && both.reason === "stale");
  const missing = planMove(cur, { key: "zz", after: "a" });
  check("moved item gone: refused (missing)", !missing.ok && missing.reason === "missing");
  const dup = [E("a", "V"), E("b", "V"), E("c", "W")];
  const between = planMove(dup, { key: "c", after: "a", before: "b" });
  check("equal keys from another client: the neighbourhood is re-spread", between.ok && between.respread && between.order.join() === "a,c,b");
  if (between.ok) {
    const after = applyPlan(dup, between);
    check("…and the result sorts as planned", [...after].sort((p, q) => (p.position! < q.position! ? -1 : 1)).map((x) => x.key).join() === "a,c,b", after);
  }
}

console.log("writes: one record, a batch, every home, the record's own collection");
{
  const { writeMove } = await import("../src/lib/atproto/order.ts");
  const calls: string[] = [];
  const written: Record<string, unknown>[] = [];
  const res = (uri: string) => ({ data: { uri, cid: "c" } });
  const agent = {
    com: {
      atproto: {
        repo: {
          putRecord: async (p: { collection: string; rkey: string; record: Record<string, unknown> }) => {
            calls.push(`repo.put ${p.collection}/${p.rkey}`);
            written.push(p.record);
            return res(`at://d/${p.collection}/${p.rkey}`);
          },
          applyWrites: async (p: { writes: { $type: string; collection: string; rkey: string; value: Record<string, unknown> }[] }) => {
            calls.push(`repo.batch ${p.writes.map((w) => `${w.$type.split("#")[1]} ${w.collection}/${w.rkey}`).join(" | ")}`);
            return { data: { results: p.writes.map((w) => ({ uri: `at://d/${w.collection}/${w.rkey}`, cid: "c" })) } };
          },
        },
        space: {
          putRecord: async (p: { space: string; collection: string; rkey: string; record: Record<string, unknown> }) => {
            calls.push(`space.put ${p.space} ${p.collection}/${p.rkey}`);
            written.push(p.record);
            return res(`x/${p.rkey}`);
          },
          applyWrites: async (p: { space: string; writes: { $type: string; collection: string; rkey: string }[] }) => {
            calls.push(`space.batch ${p.space} ${p.writes.map((w) => `${w.$type.split("#")[1]} ${w.rkey}`).join(" | ")}`);
            return { data: { results: p.writes.map(() => ({ uri: "x", cid: "c" })) } };
          },
        },
      },
    },
  };
  const values: Record<string, Record<string, unknown>> = {
    a: { tmdbId: "1", createdAt: "t", extra: "kept" },
    b: { tmdbId: "2", createdAt: "t" },
    c: { tmdbId: "3", createdAt: "t" },
  };
  const source = (collections?: Record<string, string>) => ({
    entries: ["a", "b", "c"].map((k) => E(k)),
    value: (k: string) => values[k] ?? null,
    ...(collections ? { collectionOf: (k: string) => collections[k] } : {}),
  });
  const DID = "did:plc:order";
  const homes = {
    public: { kind: "publicRepo" as const },
    friends: { kind: "space" as const, spaceUri: `at:space/${DID}/at.stim.tv.friends/friends` },
    private: { kind: "space" as const, spaceUri: `at:space/${DID}/at.stim.tv.diary/diary` },
  };
  for (const [home, dest] of Object.entries(homes)) {
    calls.length = 0;
    written.length = 0;
    const one = await writeMove(agent as never, dest, DID, "at.stim.tv.listItem", source(), { key: "c", after: null });
    check(`${home}: a move to the top is one put to that home`, calls.length === 1 && calls[0].startsWith(home === "public" ? "repo.put" : `space.put`) && (home === "public" || calls[0].includes(home === "friends" ? "friends" : "diary")), calls);
    check(`${home}: only position added, other fields kept`, written[0] && (written[0] as { position?: string }).position !== undefined && (written[0] as { tmdbId?: string }).tmdbId === "3");
    calls.length = 0;
    const batch = await writeMove(agent as never, dest, DID, "at.stim.tv.listItem", source(), { key: "c", after: "a", before: "b" });
    check(`${home}: a first reorder between unpositioned items is ONE applyWrites of updates`, calls.length === 1 && calls[0].includes("batch") && calls[0].split("update").length - 1 === 2 && batch.written === 2, calls);
    check(`${home}: the answer says how many lead with a position`, batch.positioned === 2 && one.positioned === 1);
  }
  let refused = "";
  try {
    await writeMove(agent as never, homes.public, DID, "x", source(), { key: "c", after: "zz", before: "yy" });
  } catch (err) {
    refused = `${(err as { name?: string }).name} ${(err as { status?: number }).status}`;
  }
  check("both neighbours gone: OrderError 409, nothing written", refused === "OrderError 409", refused);
  const { moveFavorite } = await import("../src/lib/atproto/order.ts");
  let kindRefused = "";
  try {
    await moveFavorite(agent as never, DID, { key: "1-s2e3", after: null }, () => null);
  } catch (err) {
    kindRefused = `${(err as { status?: number }).status}`;
  }
  check("seasons and episodes have no manual order: the order route refuses them (400)", kindRefused === "400", kindRefused);
}

console.log("seasons and episodes: grouped by show");
{
  const f = (rkey: string, createdAt: string, extra: Record<string, unknown> = {}) => {
    const s = fav.parseFavoriteRkey(rkey)!;
    return fav.toFavorite(rkey, { tmdbId: String(s.tmdbId), season: s.season ?? undefined, episode: s.episode ?? undefined, createdAt, title: `T${s.tmdbId}`, ...extra }, "at.stim.tv.favoriteEpisode")!;
  };
  check("a position on an episode record is ignored", f("1-s1e1", "2026-12-01T00:00:00Z", { position: "V" }).position === null);
  const eps = [
    f("1-s2e1", "2026-12-01T00:00:00Z"),
    f("1-s1e5", "2026-12-02T00:00:00Z"),
    f("1-s1e2", "2026-12-03T00:00:00Z"),
    f("2-s3e9", "2026-12-05T00:00:00Z"),
    f("3-s1e1", "2026-12-04T00:00:00Z"),
    ...Array.from({ length: 15 }, (_, i) => f(`4-s1e${i + 1}`, "2026-11-01T00:00:00Z")),
  ];
  const all = fav.groupFavorites(eps, { groups: 20, perGroup: 12 });
  check("groups newest first (by their newest favorite)", all.groups.map((g) => g.tmdbId).join() === "2,3,1,4" && all.totalGroups === 4, all.groups.map((g) => g.tmdbId));
  check("a group's episodes in season/episode order", all.groups[2].items.map((x) => x.rkey).join() === "1-s1e2,1-s1e5,1-s2e1");
  check("a big group is cut to perGroup, with its total", all.groups[3].items.length === 12 && all.groups[3].total === 15);
  const expanded = fav.groupFavorites(eps, { groups: 20, perGroup: 12, expand: 4 });
  check("…and shown whole when expanded", expanded.groups[3].items.length === 15);
  const paged = fav.groupFavorites(eps, { groups: 2, perGroup: 12 });
  check("paged by groups", paged.groups.length === 2 && paged.totalGroups === 4);
}

const { openStore, SCHEMA_VERSION } = await import("../src/lib/appview/store.ts");

console.log("appview: migration v13 (positions and kinds from stored JSON)");
{
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ordering-mig-"));
  const file = path.join(dir, "appview.sqlite");
  const D = "did:plc:mig";
  const s = openStore(file);
  s.close();
  const raw = new DatabaseSync(file);
  // Back to v12's shape, with rows a v12 build would have written.
  raw.exec(`DROP TABLE note_likes; DROP TABLE notifications; DROP TABLE notifications_seen; DROP TABLE note_replies; DROP TABLE show_meta; DROP TABLE show_genres; DROP TABLE genre_names; DROP TABLE ratings; ALTER TABLE accounts DROP COLUMN ratings_indexed_at;
    DROP INDEX list_items_by_position; ALTER TABLE list_items DROP COLUMN position; DROP TABLE favorites;
    CREATE TABLE favorites (did TEXT NOT NULL, rkey TEXT NOT NULL, tmdb_id INTEGER NOT NULL, season INTEGER, episode INTEGER, title TEXT, poster_url TEXT, created_at TEXT NOT NULL, created_ms INTEGER NOT NULL, PRIMARY KEY (did, rkey)) WITHOUT ROWID;
    CREATE INDEX favorites_by_time ON favorites (did, created_ms DESC); PRAGMA user_version = 12;`);
  const rec = (c: string, rkey: string, v: Record<string, unknown>) =>
    raw.prepare("INSERT INTO records (did, collection, rkey, cid, source, json, indexed_at) VALUES (?, ?, ?, 'c', 'repo', ?, 0)").run(D, c, rkey, JSON.stringify(v));
  const favRow = (rkey: string, season: number | null, episode: number | null, ms: number) =>
    raw.prepare("INSERT INTO favorites (did, rkey, tmdb_id, season, episode, title, poster_url, created_at, created_ms) VALUES (?, ?, 1, ?, ?, NULL, NULL, 'x', ?)").run(D, rkey, season, episode, ms);
  rec("at.stim.tv.favorite", "1", { tmdbId: "1", createdAt: "x", position: "V" });
  favRow("1", null, null, 1);
  rec("at.stim.tv.favorite", "2", { tmdbId: "2", createdAt: "x", position: "bad key!" });
  favRow("2", null, null, 2);
  rec("at.stim.tv.favorite", "1-s2", { tmdbId: "1", season: 2, createdAt: "x" });
  favRow("1-s2", 2, null, 3);
  rec("at.stim.tv.favorite", "1-s2e3", { tmdbId: "1", season: 2, episode: 3, createdAt: "x", position: "a" });
  favRow("1-s2e3", 2, 3, 4);
  rec("at.stim.tv.listItem", "3l-7", { identifiers: { tmdbId: "7" }, listUri: "u", addedAt: "x", position: "G" });
  raw.prepare("INSERT INTO list_items (did, collection, rkey, kind, list_type, list_uri, creative_work_type, tmdb_id, added_at, added_ms, episode_count) VALUES (?, 'at.stim.tv.listItem', '3l-7', 'list', '', 'u', 'tv_show', '7', 'x', 0, 0)").run(D);
  raw.close();
  const m = openStore(file);
  check(`migrates v12 -> v13 -> v${SCHEMA_VERSION} (19)`, m.schemaVersion() === 19 && SCHEMA_VERSION === 19);
  // The social tables (v14) arrive empty and usable on top of the v13 data.
  check("v14 tables usable after the v12 data migrated", m.likesFor([{ author: D, rkey: "x" }]).get(`${D}/x`)?.length === 0 && !m.hasUnreadNotifications(D) && m.notificationCounts().notifications === 0);
  const rows = m.favorites(D);
  check("positions from JSON; an invalid one is NULL", rows.find((r) => r.rkey === "1")?.position === "V" && rows.find((r) => r.rkey === "2")?.position === null);
  check("kinds from the key's fields", m.favorites(D, { kind: "show" }).length === 2 && m.favorites(D, { kind: "season" }).length === 1 && m.favorites(D, { kind: "episode" }).length === 1 && m.favorites(D, { kind: "episode" })[0].position === null);
  check("old rows sit in at.stim.tv.favorite (legacy for season/episode)", rows.every((r) => r.collection === "at.stim.tv.favorite") && m.hasLegacyFavorites(D));
  const { DatabaseSync: DB2 } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
  m.close();
  const chk = new DB2(file);
  check("list_items.position filled", (chk.prepare("SELECT position FROM list_items WHERE rkey = '3l-7'").get() as { position: string }).position === "G");
  check("the indexes exist", ["favorites_by_kind", "list_items_by_position"].every((n) => chk.prepare("SELECT 1 FROM sqlite_master WHERE name = ?").get(n)));
  chk.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log("a 1,500-favorite account");
{
  const s = openStore(":memory:");
  const D = "did:plc:heavy";
  const day = Date.parse("2026-01-01T00:00:00Z");
  // 30 shows, 120 seasons, 1,350 episodes; the episodes are the NEWEST.
  let n = 0;
  for (let i = 1; i <= 30; i++) s.applyUpsert(D, "at.stim.tv.favorite", String(i), "c", "repo", { tmdbId: String(i), createdAt: new Date(day + i * 60_000).toISOString() });
  for (let i = 1; i <= 120; i++) s.applyUpsert(D, "at.stim.tv.favoriteSeason", `${i}-s1`, "c", "repo", { tmdbId: String(i), season: 1, createdAt: new Date(day + (100 + i) * 60_000).toISOString() });
  for (let i = 1; i <= 1350; i++) {
    const show = 1000 + Math.floor(i / 20);
    s.applyUpsert(D, "at.stim.tv.favoriteEpisode", `${show}-s1e${i % 20}`, "c", "repo", { tmdbId: String(show), season: 1, episode: i % 20, createdAt: new Date(day + (1000 + i) * 60_000).toISOString() });
    n++;
  }
  const counts = s.favoriteCounts(D);
  check("counts by kind", counts.show === 30 && counts.season === 120 && counts.episode === 1350, counts);
  // The user put shows 7, 3, 25 on top (positions), the rest unordered.
  for (const [rkey, pos] of [["7", "G"], ["3", "V"], ["25", "l"]] as const) {
    s.applyUpsert(D, "at.stim.tv.favorite", rkey, "c2", "repo", { tmdbId: rkey, createdAt: new Date(day + Number(rkey) * 60_000).toISOString(), position: pos });
  }
  const t0 = performance.now();
  const top = s.favorites(D, { kind: "show", limit: 13 });
  const ms = performance.now() - t0;
  check("profile row: the user's top shows first, then newest shows; no episode leaks in", top.slice(0, 5).map((f) => f.rkey).join() === "7,3,25,30,29" && top.length === 13 && top.every((f) => f.season === null), top.map((f) => f.rkey));
  check(`…one small query (${ms.toFixed(1)} ms)`, ms < 50);
  const page1 = s.favorites(D, { kind: "episode", limit: 60 });
  const page2 = s.favorites(D, { kind: "episode", limit: 120 });
  check("episodes page: 60, then 120, same prefix, newest first", page1.length === 60 && page2.length === 120 && page2.slice(0, 60).map((f) => f.rkey).join() === page1.map((f) => f.rkey).join());
  // The planner over a 1,350-item order (generic; only shows are reordered
  // in the app) stays within the bound.
  const entries = s.favorites(D, { kind: "episode" }).map((f) => ({ key: f.rkey, position: f.position }));
  let maxWrites = 0;
  let refusedFar = 0;
  for (const [from, to] of [[1349, 0], [1000, 30], [5, 49], [5, 60], [700, 1]]) {
    const rest = entries.filter((_, i) => i !== from);
    const plan = planMove(entries, { key: entries[from].key, after: to > 0 ? rest[to - 1].key : null, before: rest[to]?.key ?? null });
    if (plan.ok) maxWrites = Math.max(maxWrites, plan.writes.length);
    else if (plan.reason === "too-far") refusedFar++;
  }
  check(`bounded: no move writes more than ${MAX_WRITES_PER_MOVE} (max ${maxWrites}); a drop past the bound is refused`, maxWrites <= MAX_WRITES_PER_MOVE && refusedFar === 1, { maxWrites, refusedFar });
  const toTop = planMove(entries, { key: entries[1349].key, after: null });
  check("Move to top from position 1,350: one write", toTop.ok && toTop.writes.length === 1);
  check(`(${n} episodes indexed)`, n === 1350);
}

if (failures > 0) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nall ordering checks passed");
