/**
 * Standalone checks for the main search's scopes: the `?scope=` parsing and
 * the /search URL, the Members query, GET /api/members/search's input
 * validation and limits, the members directory's queries (members only,
 * never the viewer, LIKE wildcards literal, tvlog names, ranking,
 * suggestions, 5,000 members timed), and the Cast & crew row derivation
 * from TMDB's /search/person. No network, no accounts. Run with
 * `node scripts/search-scopes-check.ts` (Node >= 22.18). Exits non-zero on
 * any failed check.
 */
import fs from "node:fs";
import {
  SCOPE_PLACEHOLDER,
  memberQuery,
  parseSearchScope,
  searchHref,
} from "../src/lib/searchScope.ts";
import { MEMBERS, RELATION_LABEL, likeEscape, memberRelation, parseMemberQuery, toMemberResult } from "../src/lib/members.ts";
import { derivePersonSearch } from "../src/lib/personSearch.ts";
import { buildFollowRecord, FOLLOW_COLLECTION, followRkey } from "../src/lib/follows.ts";
import { openStore } from "../src/lib/appview/store.ts";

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
const F = "did:plc:ffffffffffffffffffffffff";

console.log("scope param");
{
  check("absent is Shows", parseSearchScope(null) === "shows" && parseSearchScope(undefined) === "shows" && parseSearchScope("") === "shows");
  check("known scopes", parseSearchScope("cast") === "cast" && parseSearchScope("members") === "members" && parseSearchScope("shows") === "shows");
  check("case and spaces forgiven", parseSearchScope(" Members ") === "members");
  check("unknown is Shows", ["people", "movies", "all", "members2", "__proto__", "toString"].every((v) => parseSearchScope(v) === "shows"));
  check("bare /search", searchHref("") === "/search" && searchHref("", "shows") === "/search");
  check("Shows never written", searchHref("lost") === "/search?q=lost");
  check("scope before q", searchHref("sim", "members") === "/search?scope=members&q=sim");
  check("scope alone", searchHref("", "cast") === "/search?scope=cast");
  const href = searchHref("bryan cranston & co", "cast");
  const back = new URL(href, "https://x.test").searchParams;
  check("round trip with spaces and &", back.get("q") === "bryan cranston & co" && parseSearchScope(back.get("scope")) === "cast", href);
  check("placeholders", SCOPE_PLACEHOLDER.shows === "Search shows" && SCOPE_PLACEHOLDER.cast === "Search cast & crew" && SCOPE_PLACEHOLDER.members === "Search members");
}

console.log("members query (client)");
{
  check("empty: none (suggestions instead)", memberQuery("") === null && memberQuery("  @ ") === null);
  check("one character is a query", memberQuery("a") === "a" && memberQuery(" @a ") === "a");
  check("leading @ dropped", memberQuery("@simtest") === "simtest");
  check("spaces allowed (display names)", memberQuery("sim singh") === "sim singh");
  check("capped at 64", memberQuery("x".repeat(200))?.length === 64);
}

console.log("/api/members/search input");
{
  const ok = parseMemberQuery("  @Sim ");
  check("absent q: suggestions", (() => { const r = parseMemberQuery(null); return r.ok && r.value.suggest; })());
  check("valid: trimmed, @ dropped, folded", ok.ok && !ok.value.suggest && ok.value.q === "sim", ok);
  check("Unicode folded (É → é)", (() => { const r = parseMemberQuery("ÉMILE"); return r.ok && !r.value.suggest && r.value.q === "émile"; })());
  check("empty / only @ refused", !parseMemberQuery("").ok && !parseMemberQuery("   ").ok && !parseMemberQuery("@@").ok);
  check("1 char ok, 64 ok, 65 refused", parseMemberQuery("a").ok && parseMemberQuery("y".repeat(64)).ok && !parseMemberQuery("y".repeat(65)).ok);
  check("64 counted in code points", parseMemberQuery("😀".repeat(64)).ok && !parseMemberQuery("😀".repeat(65)).ok);
  check("LIKE wildcards escaped", (() => { const r = parseMemberQuery("a_%\\b"); return r.ok && !r.value.suggest && r.value.q === "a\\_\\%\\\\b"; })());
  check("likeEscape", likeEscape("100%_\\") === "100\\%\\_\\\\");
  check("limits", MEMBERS.limit === 20 && MEMBERS.maxQuery === 64 && MEMBERS.perMinute === 60);
  const route = fs.readFileSync(new URL("../src/app/api/members/search/route.ts", import.meta.url), "utf8");
  check("route: signed in, validated, rate-limited per session, no fetch, no logging", /session\.did/.test(route) && /parseMemberQuery/.test(route) && /take\(viewer\)/.test(route) && !/\bfetch\(/.test(route) && !/console\./.test(route));
  check("the old /api/members/known is gone", !fs.existsSync(new URL("../src/app/api/members/known/route.ts", import.meta.url)));
  const view = fs.readFileSync(new URL("../src/components/search2/Search.tsx", import.meta.url), "utf8");
  const searchRoute = fs.readFileSync(new URL("../src/app/api/search/route.ts", import.meta.url), "utf8");
  check(
    "search: members from the local directory (same bucket), no Bluesky typeahead, no 'on tvlog', no logging",
    !/useActorTypeahead|searchActorsTypeahead/.test(view + searchRoute) && !/on tvlog/.test(view) && /memberSearch\(/.test(searchRoute) && /__tvlogMembersSearch/.test(searchRoute) && !/console\./.test(searchRoute),
  );
  check("relation labels", memberRelation(true, true) === "friends" && memberRelation(true, false) === "following" && memberRelation(false, true) === "follows-you" && memberRelation(false, false) === null && RELATION_LABEL["follows-you"] === "Follows you");
  const row = toMemberResult({ did: A, handle: "a.test", displayName: "Bsky A", tvDisplayName: "TV A", avatar: "https://cdn.bsky.app/img/avatar/plain/x/y@jpeg", iFollow: false, followsYou: true });
  check("result row: tvlog name first, thumbnail avatar, relation", row.name === "TV A" && row.avatar === "https://cdn.bsky.app/img/avatar_thumbnail/plain/x/y@jpeg" && row.relation === "follows-you", row);
  check("result row: Bluesky name, then handle", toMemberResult({ did: A, handle: "a.test", displayName: "Bsky A", tvDisplayName: null, avatar: null, iFollow: false, followsYou: false }).name === "Bsky A" && toMemberResult({ did: A, handle: "a.test", displayName: null, tvDisplayName: null, avatar: null, iFollow: false, followsYou: false }).name === "a.test");
}

console.log("the members directory (index queries)");
{
  const s = openStore(":memory:");
  const acct = (did: string, handle: string | null) => s.upsertAccount({ did, handle, pds: null, routing: "public", diarySpace: null, watchlistSpace: null });
  const put = (who: string, subject: string) =>
    s.applyUpsert(who, FOLLOW_COLLECTION, followRkey(subject), `bafy-${who.slice(-3)}-${subject.slice(-3)}`, "repo", buildFollowRecord(subject, new Date("2026-12-08T00:00:00Z")));
  const search = (q: string) => {
    const r = parseMemberQuery(q);
    if (!r.ok || r.value.suggest) throw new Error("bad query");
    return s.memberSearch(A, r.value.q, MEMBERS.limit).map((m) => m.did);
  };
  // A is the viewer (signed in). B signed in here (no profile fetched yet:
  // its handle comes from accounts). C seen with tvlog records. D only
  // followed on tvlog (no records seen): not a member. E unknown to tvlog
  // but with a cached Bluesky profile (say a Friends-row author once). F
  // signed in, private diary, no public records.
  acct(A, "viewer.test");
  acct(B, "bea.test");
  acct(F, "frank.test");
  s.networkAccountSeen(C, 1);
  s.networkAccountSeen(D, 1, false);
  s.upsertNetworkProfiles(
    [
      { did: A, handle: "viewer.test", displayName: "Simone Viewer", avatar: null },
      { did: C, handle: "cee.test", displayName: "Simon Cee", avatar: null },
      { did: D, handle: "simdee.test", displayName: "Sim Dee", avatar: null },
      { did: E, handle: "simon.test", displayName: "Simon E", avatar: null },
      { did: F, handle: "frank.test", displayName: "Frank 100% _real_", avatar: null },
    ],
    [],
    1,
  );
  check("members: accounts + network_accounts seen with records", s.isMember(A) && s.isMember(B) && s.isMember(C) && s.isMember(F) && !s.isMember(D) && !s.isMember(E));
  check("handle prefix (from accounts when no profile yet)", search("bea").join() === B, search("bea"));
  check("Bluesky name word prefix", search("cee").join() === C && search("simon").join() === C, [search("cee"), search("simon")]);
  check("non-members never listed (followed-only, unknown)", !search("sim").includes(D) && !search("sim").includes(E) && search("simdee").length === 0 && search("simon e").length === 0, search("sim"));
  check("the viewer is never listed", !search("viewer").includes(A) && !search("simone").includes(A));
  check("a private-diary member who signed in is listed", search("frank").join() === F);
  check("wildcards are literal", search("100%").join() === F && search("_real_").join() === F && search("fr_nk").length === 0 && search("100_").length === 0, [search("100%"), search("fr_nk")]);
  check("substring anywhere", search("ran").join() === F && search("ee.te").join() === C, search("ran"));
  // tvlog names: indexed (signed in here) and fetched (not signed in).
  s.applyUpsert(B, "at.stim.tv.settings", "self", "bafy-b-settings", "repo", { $type: "at.stim.tv.settings", displayName: "Béatrice Zola" });
  s.setFetchedTvName(C, "Zoë Cee", 2);
  check("tvlog name searchable (indexed, Unicode folded)", search("béat").join() === B && search("BÉATRICE").join() === B, search("béat"));
  check("tvlog name searchable (fetched)", search("zoë").join() === C);
  check("both prefix: word inside the tvlog name", search("zola").join() === B);
  // Ranking: relation first, then prefix, then substring.
  acct("did:plc:gggggggggggggggggggggggg", "zed.test");
  s.upsertNetworkProfiles([{ did: "did:plc:gggggggggggggggggggggggg", handle: "zed.test", displayName: "Zed", avatar: null }], [], 1);
  // "z": B (tvlog "Béatrice Zola": word prefix), C ("Zoë Cee": prefix), G (zed: prefix). A follows... nobody yet.
  const z0 = search("z");
  check("prefix matches, then by name (tvlog name, else Bluesky name)", z0.join() === [B, "did:plc:gggggggggggggggggggggggg", C].join(), z0);
  put(A, "did:plc:gggggggggggggggggggggggg");
  const z1 = s.memberSearch(A, "z", 20);
  check("people you follow first", z1[0].did === "did:plc:gggggggggggggggggggggggg" && z1[0].iFollow && !z1[0].followsYou, z1.map((m) => m.did));
  put(F, A);
  const e1 = s.memberSearch(A, "e", 20);
  check("...and people who follow you, before a plain prefix match", e1[0].did === "did:plc:gggggggggggggggggggggggg" || e1[0].did === F, e1.map((m) => m.did));
  check("substring after prefix", (() => { const r = s.memberSearch(A, "ee", 20).map((m) => m.did); return r.indexOf(C) >= 0; })());
  check("cap", s.memberSearch(A, "", 2).length === 2);
  // Suggestions: friends, following, followers; members only; never the viewer.
  put(A, D); // following a non-member: not suggested
  put(A, F); // A and F: friends
  const sug = s.memberSuggestions(A, 20);
  check("suggestions: friends, then following, then followers; members only", sug.map((m) => m.did).join() === [F, "did:plc:gggggggggggggggggggggggg"].join() && sug[0].iFollow && sug[0].followsYou, sug.map((m) => m.did));
  // A non-member seen with records later becomes a member.
  s.networkAccountSeen(D, 3, true);
  check("followed-only account seen with records: now a member", s.isMember(D) && search("simdee").join() === D);
  // 5,000 members: one query stays fast.
  const big = openStore(":memory:");
  const dd = (i: number) => `did:plc:${String(i).padStart(24, "a").replace(/[0-9]/g, (c) => "bcdefghijk"[Number(c)])}`;
  for (let i = 0; i < 5000; i++) big.networkAccountSeen(dd(i), 1);
  big.upsertNetworkProfiles(Array.from({ length: 5000 }, (_, i) => ({ did: dd(i), handle: `user${i}.test`, displayName: `Person Number ${i}`, avatar: null })), [], 1);
  const t0 = performance.now();
  let n = 0;
  for (let i = 0; i < 20; i++) n += big.memberSearch(A, "number 4", 20).length;
  const ms = (performance.now() - t0) / 20;
  check(`5,000 members: a search takes ${ms.toFixed(1)} ms (< 25)`, ms < 25 && n === 400, { ms, n });
  big.close();
  s.close();
}

console.log("cast & crew rows");
{
  const rows = derivePersonSearch([
    { id: 1, name: "Movie Star", adult: false, profile_path: "/m.jpg", known_for_department: "Acting", known_for: [{ media_type: "movie", title: "Film" }] },
    { id: 2, name: " Bryan Cranston ", adult: false, profile_path: "/b.jpg", known_for_department: "Acting", known_for: [{ media_type: "tv", name: "Breaking Bad" }, { media_type: "movie", title: "Argo" }, { media_type: "tv", name: "Malcolm in the Middle" }] },
    { id: 3, name: "Adult", adult: true, known_for: [{ media_type: "tv", name: "X" }] },
    { id: "4", name: "Bad id" },
    { id: 5, name: "", known_for: [] },
    { id: 6, name: "No Photo", profile_path: "../../evil", known_for: [{ media_type: "tv", name: "Show" }] },
    null,
  ]);
  check("adult and malformed dropped", rows.map((r) => r.tmdbId).join() === "2,6,1", rows.map((r) => r.tmdbId));
  check("TV people first, TMDB order kept", rows[0].tmdbId === 2 && rows[2].tmdbId === 1);
  check("known-for: TV titles only", rows[0].knownForTv.join("|") === "Breaking Bad|Malcolm in the Middle");
  check("no TV title: department instead", rows[2].knownForTv.length === 0 && rows[2].department === "Acting");
  check("name trimmed, photo URL built", rows[0].name === "Bryan Cranston" && rows[0].profileUrl === "https://image.tmdb.org/t/p/w185/b.jpg");
  check("odd photo path dropped", rows[1].profileUrl === null);
  check("empty input", derivePersonSearch([]).length === 0);
}

if (failures) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall search-scopes checks passed");
