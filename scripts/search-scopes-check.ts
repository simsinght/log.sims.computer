/**
 * Standalone checks for the main search's scopes: the `?scope=` parsing and
 * the /search URL, the Members query and ranking, POST /api/members/known's
 * input validation and limits, its two index queries (who is on tvlog; the
 * viewer's own tvlog people by name), and the Cast & crew row derivation
 * from TMDB's /search/person. No network, no accounts. Run with
 * `node scripts/search-scopes-check.ts` (Node >= 22.18). Exits non-zero on
 * any failed check.
 */
import fs from "node:fs";
import {
  SCOPE_PLACEHOLDER,
  memberQuery,
  parseSearchScope,
  rankMembers,
  searchHref,
} from "../src/lib/searchScope.ts";
import { MEMBERS_KNOWN, localPrefix, parseKnownRequest } from "../src/lib/membersKnown.ts";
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

console.log("members query");
{
  check("under 2 characters: none", memberQuery("a") === null && memberQuery(" @a ") === null && memberQuery("") === null);
  check("leading @ dropped", memberQuery("@simtest") === "simtest");
  check("spaces allowed (display names)", memberQuery("sim singh") === "sim singh");
  check("DIDs and URLs: none", memberQuery(A) === null && memberQuery("https://bsky.app/profile/x") === null);
  check("capped at 64", memberQuery("x".repeat(200))?.length === 64);
}

console.log("members ranking");
{
  const t = (did: string, handle: string) => ({ did, handle });
  const ranked = rankMembers([t(C, "c.test")], [t(A, "a.test"), t(B, "b.test"), t(C, "c.test"), t(D, "")], new Set([B, C]));
  check("local first, then known, then the rest; one row each; no-handle dropped", JSON.stringify(ranked.map((m) => m.did)) === JSON.stringify([C, B, A]), ranked);
  check("onTvlog marks", ranked.map((m) => m.onTvlog).join() === "true,true,false");
  check("limit", rankMembers([], Array.from({ length: 30 }, (_, i) => t(`did:plc:${String(i).padStart(24, "a")}`, `h${i}.test`)), new Set()).length === 15);
}

console.log("/api/members/known input");
{
  const ok = parseKnownRequest({ dids: [A, B, A], q: "  @Sim " });
  check("valid: duplicates folded, q a lowercase prefix", ok.ok && ok.value.dids.join() === [A, B].join() && ok.value.q === "sim", ok);
  check("q optional", (() => { const r = parseKnownRequest({ dids: [] }); return r.ok && r.value.q === null && r.value.dids.length === 0; })());
  check("limit is 10", MEMBERS_KNOWN.maxDids === 10);
  const ten = Array.from({ length: 10 }, (_, i) => `did:plc:${"abcdefghij"[i].repeat(24)}`);
  check("10 dids pass", parseKnownRequest({ dids: ten }).ok);
  check("11 dids refused", !parseKnownRequest({ dids: [...ten, A] }).ok);
  check("non-object refused", [null, 1, "x", [A]].every((b) => !parseKnownRequest(b).ok));
  check("dids not an array refused", !parseKnownRequest({ dids: A }).ok && !parseKnownRequest({}).ok);
  check("a bad did refuses the whole request", !parseKnownRequest({ dids: [A, "did:plc:short"] }).ok && !parseKnownRequest({ dids: [A, 5] }).ok && !parseKnownRequest({ dids: ["alice.bsky.social"] }).ok);
  check("did:web accepted", parseKnownRequest({ dids: ["did:web:tv.example.com"] }).ok);
  check("q not a string refused", !parseKnownRequest({ dids: [], q: 5 }).ok && !parseKnownRequest({ dids: [], q: ["a"] }).ok);
  check("q null is fine", parseKnownRequest({ dids: [], q: null }).ok);
  check("short / DID / URL q: no local match", localPrefix("a") === null && localPrefix(A) === null && localPrefix("https://x.test") === null);
  check("LIKE wildcards escaped", localPrefix("a_%\\b") === "a\\_\\%\\\\b");
  check("q capped", (localPrefix("y".repeat(500)) ?? "").length === MEMBERS_KNOWN.maxQuery);
  const route = fs.readFileSync(new URL("../src/app/api/members/known/route.ts", import.meta.url), "utf8");
  check("route: signed in, validated, rate-limited per session, no fetch", /session\.did/.test(route) && /parseKnownRequest/.test(route) && /take\(viewer\)/.test(route) && !/\bfetch\(/.test(route));
}

console.log("index queries");
{
  const s = openStore(":memory:");
  // A is the viewer. B signed in here; C only seen on the network feed; D and E unknown.
  for (const d of [A, B]) s.upsertAccount({ did: d, handle: d === B ? "bea.test" : null, pds: null, routing: "public", diarySpace: null, watchlistSpace: null });
  s.networkAccountSeen(C, 1);
  check("knownOnTvlog: accounts + network_accounts only", s.knownOnTvlog([B, C, D, E]).sort().join() === [B, C].sort().join());
  check("knownOnTvlog: empty in, empty out", s.knownOnTvlog([]).length === 0);
  // A follows B and D on tvlog; F follows A (F must be indexed for its follow to be).
  s.upsertAccount({ did: F, handle: null, pds: null, routing: "public", diarySpace: null, watchlistSpace: null });
  const put = (who: string, subject: string) =>
    s.applyUpsert(who, FOLLOW_COLLECTION, followRkey(subject), `bafy-${who.slice(-3)}-${subject.slice(-3)}`, "repo", buildFollowRecord(subject, new Date("2026-12-08T00:00:00Z")));
  put(A, B);
  put(A, D);
  put(F, A);
  s.upsertNetworkProfiles(
    [
      { did: D, handle: "dee.test", displayName: "Simone Dee", avatar: null },
      { did: F, handle: "frank.test", displayName: "Frank 100%", avatar: null },
      { did: E, handle: "simon.test", displayName: "Simon", avatar: null }, // not connected to A
    ],
    [],
    1,
  );
  const names = (p: string) => s.tvFollowPeopleMatching(A, localPrefix(p)!, 5).map((r) => r.did).sort().join();
  check("handle prefix (from accounts when no profile)", names("bea") === B, names("bea"));
  check("display-name word prefix", names("dee") === D && names("simone") === D, [names("dee"), names("simone")]);
  check("followers count too", names("frank") === F);
  check("strangers never match", !names("simon").includes(E));
  check("wildcards are literal", names("frank 100%") === F && names("fr_nk") === "", [names("frank 100%"), names("fr_nk")]);
  check("limit", s.tvFollowPeopleMatching(A, localPrefix("de")!, 0).length === 0);
  check("the viewer is never a match", s.tvFollowPeopleMatching(A, "", 10).every((r) => r.did !== A));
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
