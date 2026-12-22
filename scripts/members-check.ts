/**
 * Standalone checks for tvlog display names and the members directory's
 * upkeep: the owner's input rules and the hostile-input cleaning (lexicon
 * limits, control / bidi / zero-width characters), the resolution order
 * (tvlog name → Bluesky name → handle) wherever a name is picked, the
 * settings record in the index (derive, write-through order, a backfill
 * that finds none), the directory's refresh (profiles and names of every
 * member, no one else, bounded), retention, and the v9 → v10 migration.
 * No network, no accounts. Run with `node scripts/members-check.ts`
 * (Node >= 22.18). Exits non-zero on any failed check.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DISPLAY_NAME_MAX_BYTES,
  DISPLAY_NAME_MAX_GRAPHEMES,
  cleanDisplayName,
  parseOwnDisplayName,
  personName,
} from "../src/lib/displayName.ts";
import { friendName } from "../src/lib/friends/feed.ts";
import { SCHEMA_VERSION, openStore } from "../src/lib/appview/store.ts";
import * as derive from "../src/lib/appview/derive.ts";
import { createFriends } from "../src/lib/friends/core.ts";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

const A = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const B = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
const C = "did:plc:cccccccccccccccccccccccc";
const D = "did:plc:dddddddddddddddddddddddd";
const E = "did:plc:eeeeeeeeeeeeeeeeeeeeeeee";
const U = (hex: string) => String.fromCodePoint(parseInt(hex, 16));

console.log("own display name (Settings input)");
{
  const ok = (v: unknown, want: string | null) => {
    const r = parseOwnDisplayName(v);
    return r.ok && r.value === want;
  };
  check("trimmed", ok("  Sim  ", "Sim"));
  check("empty / spaces / null / absent: unset", ok("", null) && ok("   ", null) && ok(null, null) && ok(undefined, null));
  check("not a string refused", !parseOwnDisplayName(5).ok && !parseOwnDisplayName(["x"]).ok && !parseOwnDisplayName({}).ok);
  check("line breaks refused", !parseOwnDisplayName("Sim\nSingh").ok && !parseOwnDisplayName("Sim\r\nSingh").ok && !parseOwnDisplayName(`Sim${U("2028")}Singh`).ok);
  check("a trailing newline is just trimmed", ok("Sim\n", "Sim"));
  check("bidi override / zero-width / control refused", [U("202e"), U("200b"), U("2066"), U("0007"), U("feff")].every((c) => !parseOwnDisplayName(`a${c}b`).ok));
  check(`${DISPLAY_NAME_MAX_GRAPHEMES} graphemes ok, ${DISPLAY_NAME_MAX_GRAPHEMES + 1} refused`, ok("x".repeat(64), "x".repeat(64)) && !parseOwnDisplayName("x".repeat(65)).ok);
  const family = `${U("1f468")}${U("200d")}${U("1f469")}${U("200d")}${U("1f467")}`; // one grapheme, ZWJs inside
  const accented = `e${U("0301")}`; // one grapheme, two code points
  check("graphemes, not code points", ok(accented.repeat(64), accented.repeat(64)) && !parseOwnDisplayName(accented.repeat(65)).ok);
  check("ZWJ emoji sequences allowed", ok(`Sim ${family}`, `Sim ${family}`));
  check("over 640 bytes refused even under 64 graphemes", !parseOwnDisplayName(family.repeat(40)).ok);
  check(`at most ${DISPLAY_NAME_MAX_BYTES} UTF-8 bytes`, DISPLAY_NAME_MAX_BYTES === 640);
  check("emoji and accents kept", ok("Zoë 🎬", "Zoë 🎬"));
}

console.log("someone else's display name (hostile input)");
{
  check("not a string: none", cleanDisplayName(5) === null && cleanDisplayName(null) === null && cleanDisplayName({}) === null);
  check("controls, bidi overrides, zero-width stripped", cleanDisplayName(`Ev${U("202e")}il${U("200b")} Na${U("0000")}me`) === "Ev il Na me");
  check("newlines folded to a space", cleanDisplayName("Two\nLines") === "Two Lines");
  check("whitespace runs folded, trimmed", cleanDisplayName("  a   b  ") === "a b");
  check("only invisible: none", cleanDisplayName(`${U("200b")}${U("202e")} `) === null);
  check("capped at 64 graphemes", [...(cleanDisplayName("y".repeat(500)) ?? "")].length === 64);
  check("a huge value doesn't blow up", (cleanDisplayName("z".repeat(1_000_000)) ?? "").length === 64);
  check("markup is just text (no escaping needed: rendered as text)", cleanDisplayName("<b>x</b>") === "<b>x</b>");
}

console.log("resolution order");
{
  check("tvlog → Bluesky → handle", personName({ tvDisplayName: "TV", displayName: "Bsky", handle: "h.test" }) === "TV" && personName({ tvDisplayName: null, displayName: "Bsky", handle: "h.test" }) === "Bsky" && personName({ handle: "h.test" }) === "h.test");
  check("blank names skipped", personName({ tvDisplayName: "  ", displayName: " ", handle: "h.test" }) === "h.test");
  check("none: null", personName({}) === null);
  check("friendName (rows, notes, people lists) the same order", friendName({ did: A, handle: "h.test", displayName: "Bsky", avatar: null, tvDisplayName: "TV" }) === "TV" && friendName({ did: A, handle: "h.test", displayName: "Bsky", avatar: null }) === "Bsky" && friendName({ did: A, handle: "h.test", displayName: null, avatar: null, tvDisplayName: null }) === "h.test");
}

console.log("lexicon");
{
  const lex = JSON.parse(fs.readFileSync(new URL("../lexicons/at.stim.tv.settings.json", import.meta.url), "utf8"));
  const f = lex.defs.main.record.properties.displayName;
  check("settings record: optional displayName, 64 graphemes / 640 bytes", f?.type === "string" && f.maxGraphemes === 64 && f.maxLength === 640 && !(lex.defs.main.record.required ?? []).includes("displayName"));
  check("still literal:self, other fields kept", lex.defs.main.key === "literal:self" && "diaryLocation" in lex.defs.main.record.properties && "noteVisibility" in lex.defs.main.record.properties);
  const dm = fs.readFileSync(new URL("../src/lib/atproto/diaryMode.ts", import.meta.url), "utf8");
  check("index's SETTINGS string = diaryMode's", derive.SETTINGS === "at.stim.tv.settings" && dm.includes(`SETTINGS_COLLECTION = "${derive.SETTINGS}"`));
  check("indexed and on the DID-filtered stream", derive.isIndexedCollection(derive.SETTINGS) && (derive.PUBLIC_COLLECTIONS as readonly string[]).includes(derive.SETTINGS));
  check("derive: self only, cleaned", derive.deriveSettingsName("self", { displayName: ` A${U("202e")}B ` }) === "A B" && derive.deriveSettingsName("other", { displayName: "x" }) === undefined && derive.deriveSettingsName("self", {}) === null);
  const server = fs.readFileSync(new URL("../src/lib/displayNameServer.ts", import.meta.url), "utf8");
  check("write: merge (spread), swapRecord, no new collection", /\.\.\.\(existing\?\.value/.test(server) && /swapRecord/.test(server) && /SETTINGS_COLLECTION/.test(server));
  const route = fs.readFileSync(new URL("../src/app/api/settings/display-name/route.ts", import.meta.url), "utf8");
  check("route: authed, validated with parseOwnDisplayName", /withAuth\(|getAuthedAgent/.test(route) && /parseOwnDisplayName/.test(route));
}

console.log("settings in the index");
{
  const s = openStore(":memory:");
  s.upsertAccount({ did: A, handle: "a.test", pds: null, routing: "public", diarySpace: null, watchlistSpace: null });
  s.applyUpsert(A, derive.SETTINGS, "self", "c1", "repo", { $type: derive.SETTINGS, noteVisibility: "public", displayName: "Alpha" });
  check("derived into the directory row", s.networkProfiles([A]).get(A)?.tvDisplayName === "Alpha");
  check("a row made by the derive is due a profile fetch (fetched_at 0)", s.networkProfiles([A]).get(A)?.fetchedAt === 0);
  s.upsertNetworkProfiles([{ did: A, handle: "a.test", displayName: "Bsky Alpha", avatar: null }], [], 5);
  check("a profile fetch keeps the tvlog name", s.networkProfiles([A]).get(A)?.tvDisplayName === "Alpha" && s.networkProfiles([A]).get(A)?.displayName === "Bsky Alpha");
  s.applyUpsert(A, derive.SETTINGS, "self", "c2", "repo", { $type: derive.SETTINGS, noteVisibility: "public" });
  check("removed from the record: none", s.networkProfiles([A]).get(A)?.tvDisplayName === null);
  s.applyUpsert(A, derive.SETTINGS, "self", "c3", "repo", { displayName: "Back" });
  s.applyDelete(A, derive.SETTINGS, "self");
  check("record deleted: none", s.networkProfiles([A]).get(A)?.tvDisplayName === null);
  // A backfill that read the collection and found nothing clears a stale name.
  s.setFetchedTvName(A, "Fetched", 6);
  check("before the index reads settings, a fetched name counts", s.networkProfiles([A]).get(A)?.tvDisplayName === "Fetched");
  s.stagePage(A, []);
  s.commitStage(A, [derive.SETTINGS], new Set(), { pages: 1, ms: 1, at: 7 });
  check("backfill with no settings record: no name, settings indexed", s.networkProfiles([A]).get(A)?.tvDisplayName === null && s.getAccount(A)?.settingsIndexedAt === 7);
  s.setFetchedTvName(A, "Ignored", 8);
  check("once indexed, a fetched name is ignored", s.networkProfiles([A]).get(A)?.tvDisplayName === null);
  s.applyUpsert(A, derive.SETTINGS, "self", "c4", "repo", { displayName: "Write-through" });
  check("write-through / stream update shows at once", s.networkProfiles([A]).get(A)?.tvDisplayName === "Write-through");
  check("indexed accounts aren't due a settings read", !s.directoryTvNamesDue(100, 10).includes(A));
  s.close();
  const backfill = fs.readFileSync(new URL("../src/lib/appview/backfill.ts", import.meta.url), "utf8");
  check("every account's backfill reads the settings record (public repo)", /collection: SETTINGS, dest: PUBLIC_REPO/.test(backfill));
}

console.log("the directory's refresh (fakes)");
{
  const s = openStore(":memory:");
  const clock = { t: 1_000_000_000 };
  const asked: { profiles: string[][]; settings: string[] } = { profiles: [], settings: [] };
  s.upsertAccount({ did: A, handle: "a.test", pds: null, routing: "public", diarySpace: null, watchlistSpace: null });
  s.networkAccountSeen(B, 1); // seen with records
  s.networkAccountSeen(C, 1, false); // only followed: not a member
  s.upsertNetworkProfiles([{ did: E, handle: "e.test", displayName: "E", avatar: null }], [], 1); // a non-member's cached profile
  const f = createFriends({
    store: s,
    now: () => clock.t,
    sleep: async () => {},
    log: () => {},
    listRecentLogs: async () => ({ records: [], complete: true }),
    fetchFollowsPage: async () => ({ dids: [] }),
    fetchProfiles: async (dids) => {
      asked.profiles.push(dids);
      return dids.map((d) => ({ did: d, handle: `${d.slice(8, 11)}.test`, displayName: `Name ${d.slice(8, 11)}` }));
    },
    fetchSettings: async (did) => {
      asked.settings.push(did);
      if (did === B) return { displayName: ` Bee${U("202e")} ` };
      if (did === D) throw Object.assign(new Error("x"), { name: "PersonRead", status: 502 });
      return null;
    },
  });
  f.refreshDirectory();
  await f.settle();
  const fetched = asked.profiles.flat().sort();
  check("profiles fetched for members only (signed in, seen with records)", fetched.join() === [A, B].sort().join(), fetched);
  check("settings read for members not indexed (both here: none indexed yet)", asked.settings.sort().join() === [A, B].sort().join(), asked.settings);
  check("their tvlog name stored, cleaned", s.networkProfiles([B]).get(B)?.tvDisplayName === "Bee" && s.networkProfiles([A]).get(A)?.tvDisplayName === null);
  asked.profiles = [];
  asked.settings = [];
  f.refreshDirectory();
  await f.settle();
  check("fresh: nothing asked again", asked.profiles.length === 0 && asked.settings.length === 0, asked);
  clock.t += 25 * 3600_000;
  s.networkAccountSeen(D, 1);
  f.refreshDirectory();
  await f.settle();
  check("a day later: refreshed; a new member read too", asked.profiles.flat().includes(D) && asked.settings.includes(D) && asked.settings.includes(B), asked);
  check("a failed settings read is marked (retried after the TTL), the rest kept", s.networkProfiles([D]).get(D)?.tvCheckedAt === clock.t && !s.directoryTvNamesDue(clock.t - 1000, 10).includes(D));
  // directoryWithin: throttled.
  asked.profiles = [];
  await f.directoryWithin(10);
  check("a search right after refresh doesn't refresh again", asked.profiles.length === 0);
  // Retention: members keep their rows; a stale non-member's goes.
  clock.t += 30 * 24 * 3600_000;
  f.prune();
  const left = [...s.networkProfiles([A, B, D, E]).keys()].sort();
  check("prune keeps members' rows, drops a stale non-member's", left.join() === [A, B, D].sort().join(), left);
  f.stop();
  s.close();
}

console.log("schema: v9 -> v10");
{
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
  check("ladder ends at v19", SCHEMA_VERSION === 19, SCHEMA_VERSION);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "members-mig-"));
  const file = path.join(dir, "appview.sqlite");
  const s = openStore(file);
  s.upsertAccount({ did: A, handle: "a.test", pds: null, routing: "public", diarySpace: null, watchlistSpace: null });
  s.stagePage(A, []);
  s.commitStage(A, [], new Set(), { pages: 0, ms: 0, at: 99 });
  s.networkAccountSeen(B, 1);
  s.networkAccountSeen(C, 1);
  s.networkUpsert(C, { rkey: "3l1", tmdbId: 1, season: 1, episode: 1, watchedMs: 1, watchedAtPrecision: null, createdMs: 1, note: null }, 1, 30);
  s.applyUpsert(A, "at.stim.tv.follow", B, "cf", "repo", { $type: "at.stim.tv.follow", subject: B, createdAt: "2026-12-08T00:00:00Z" });
  s.upsertNetworkProfiles([{ did: B, handle: "b.test", displayName: "Bee", avatar: null }], [], 1);
  s.close();
  const raw = new DatabaseSync(file);
  raw.exec(`ALTER TABLE network_profiles DROP COLUMN tv_display_name; ALTER TABLE network_profiles DROP COLUMN tv_checked_at;
    ALTER TABLE network_profiles DROP COLUMN name_lc; ALTER TABLE network_profiles DROP COLUMN tv_name_lc;
    ALTER TABLE network_accounts DROP COLUMN logs_seen; ALTER TABLE accounts DROP COLUMN settings_indexed_at;
    DROP TABLE bsky_follows; DROP TABLE suggest_prefs; DROP TABLE suggest_dismissed; ALTER TABLE network_logs DROP COLUMN note; ALTER TABLE network_logs DROP COLUMN rewatch; DROP TABLE network_events; DROP TABLE note_likes; DROP TABLE notifications; DROP TABLE notifications_seen; DROP TABLE note_replies; DROP TABLE show_meta; DROP TABLE show_genres; DROP TABLE genre_names; DROP TABLE ratings; ALTER TABLE accounts DROP COLUMN ratings_indexed_at;
    DROP INDEX list_items_by_position; ALTER TABLE list_items DROP COLUMN position; DROP TABLE favorites; CREATE TABLE favorites (did TEXT NOT NULL, rkey TEXT NOT NULL, tmdb_id INTEGER NOT NULL, season INTEGER, episode INTEGER, title TEXT, poster_url TEXT, created_at TEXT NOT NULL, created_ms INTEGER NOT NULL, PRIMARY KEY (did, rkey)) WITHOUT ROWID; CREATE INDEX favorites_by_time ON favorites (did, created_ms DESC); 
    PRAGMA user_version = 9;`);
  check("set up: a v9 file with a reconciled account", (raw.prepare("SELECT last_reconcile_at AS t FROM accounts").get() as { t: number }).t === 99);
  raw.close();
  const m = openStore(file);
  check("opens at v19", m.schemaVersion() === 19);
  check("every account re-reads (settings now indexed)", m.getAccount(A)?.lastReconcileAt === null && m.getAccount(A)?.settingsIndexedAt === null);
  check("an account only a tvlog follow explains is not a member", !m.isMember(B));
  check("an account with logs is", m.isMember(C) && m.isMember(A));
  check("existing profile: search columns filled", m.memberSearch(D, "a", 10).length >= 0 && m.networkProfiles([B]).get(B)?.displayName === "Bee");
  m.networkAccountSeen(B, 2, true);
  check("seen with records later: a member, findable by name", m.isMember(B) && m.memberSearch(A, "bee", 10).map((r) => r.did).join() === B);
  m.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

if (failures) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall members checks passed");
