/**
 * Offline checks for the show page's reference links (src/lib/showLinks.ts):
 * reading TMDB's external ids, turning a Wikidata sitelinks answer into an
 * English Wikipedia article URL (and refusing anything else), the cache key
 * and TTLs, and the show-detail request shape the TMDB cache keeps. Plus a
 * look at the component and server module for the rules that matter (new tab,
 * guarded fetch, no timers). No network, no accounts.
 * Run: node scripts/show-links-check.ts
 */
import fs from "node:fs";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

const L = await import("../src/lib/showLinks.ts");
const { policyFor, cacheKey } = await import("../src/lib/tmdbCache/cache.ts");

console.log("ids from TMDB's external_ids");
check("wikidata id", L.parseWikidataId("Q1079") === "Q1079");
for (const bad of ["", "q1079", "Q", "Q0", "Q01", "P31", "Q1079 ", "Q1079/x", "Q1234567890123", 1079, null, undefined])
  check(`wikidata id refused: ${JSON.stringify(bad)}`, L.parseWikidataId(bad) === null);
check("imdb id", L.parseImdbId("tt0903747") === "tt0903747" && L.parseImdbId("tt10234724") === "tt10234724");
for (const bad of ["", "0903747", "tt123", "nm0000123", "tt0903747/", "TT0903747", null])
  check(`imdb id refused: ${JSON.stringify(bad)}`, L.parseImdbId(bad) === null);
check("imdb url", L.imdbTitleUrl("tt0903747") === "https://www.imdb.com/title/tt0903747/");
check("imdb url: none without an id", L.imdbTitleUrl(null) === null && L.imdbTitleUrl("x") === null);

console.log("the Wikidata request");
const lookup = new URL(L.wikidataLookupUrl("Q1079"));
check(
  "one item, enwiki sitelink only",
  lookup.origin === "https://www.wikidata.org" &&
    lookup.pathname === "/w/api.php" &&
    lookup.searchParams.get("action") === "wbgetentities" &&
    lookup.searchParams.get("ids") === "Q1079" &&
    lookup.searchParams.get("props") === "sitelinks" &&
    lookup.searchParams.get("sitefilter") === "enwiki",
  lookup.href,
);
let threw = false;
try {
  L.wikidataLookupUrl("Q1|Q2");
} catch {
  threw = true;
}
check("a bad id never reaches the URL", threw);

console.log("article URLs");
const urls: [string, string][] = [
  ["Breaking Bad", "https://en.wikipedia.org/wiki/Breaking_Bad"],
  ["Star Trek: Discovery", "https://en.wikipedia.org/wiki/Star_Trek:_Discovery"],
  ["The Office (American TV series)", "https://en.wikipedia.org/wiki/The_Office_(American_TV_series)"],
  ["Face/Off", "https://en.wikipedia.org/wiki/Face/Off"],
  ["Love, Death & Robots", "https://en.wikipedia.org/wiki/Love,_Death_%26_Robots"],
  ["Who Wants to Be a Millionaire?", "https://en.wikipedia.org/wiki/Who_Wants_to_Be_a_Millionaire%3F"],
  ["100% Wolf", "https://en.wikipedia.org/wiki/100%25_Wolf"],
  ["Pokémon", "https://en.wikipedia.org/wiki/Pok%C3%A9mon"],
  ["Kantaro: The Sweet Tooth Salaryman", "https://en.wikipedia.org/wiki/Kantaro:_The_Sweet_Tooth_Salaryman"],
];
for (const [title, want] of urls) {
  const got = L.enWikipediaUrl(title);
  check(`title → url: ${title}`, got === want, got);
  check(`  … and it validates`, L.isEnWikipediaArticleUrl(got));
}
for (const bad of ["", "   ", "A#B", "A\nB", "x".repeat(256), "A|B", null, 42])
  check(`title refused: ${JSON.stringify(bad).slice(0, 30)}`, L.enWikipediaUrl(bad) === null);

for (const bad of [
  "http://en.wikipedia.org/wiki/Breaking_Bad",
  "https://de.wikipedia.org/wiki/Breaking_Bad",
  "https://en.m.wikipedia.org/wiki/Breaking_Bad",
  "https://en.wikipedia.org.evil.example/wiki/Breaking_Bad",
  "https://en.wikipedia.org:8443/wiki/Breaking_Bad",
  "https://user@en.wikipedia.org/wiki/Breaking_Bad",
  "https://en.wikipedia.org/w/index.php?title=Breaking_Bad",
  "https://en.wikipedia.org/wiki/Breaking_Bad?action=edit",
  "https://en.wikipedia.org/wiki/Breaking_Bad#Plot",
  "https://en.wikipedia.org/wiki/",
  "https://en.wikipedia.org/",
  "https://EN.wikipedia.org/wiki/Breaking_Bad",
  "javascript:alert(1)",
  "/wiki/Breaking_Bad",
  "",
  null,
])
  check(`url refused: ${String(bad)}`, !L.isEnWikipediaArticleUrl(bad));

console.log("Wikidata answers");
const found = L.entryFromWikidata(
  {
    entities: {
      Q1079: {
        type: "item",
        id: "Q1079",
        sitelinks: { enwiki: { site: "enwiki", title: "Breaking Bad", badges: [] } },
      },
    },
    success: 1,
  },
  "Q1079",
);
check("found", found.outcome === "found" && found.url === "https://en.wikipedia.org/wiki/Breaking_Bad", found);
const merged = L.entryFromWikidata(
  { entities: { Q2: { id: "Q2", sitelinks: { enwiki: { title: "Earth" } } } }, success: 1 },
  "Q1",
);
check("a merged item answers under its new id", merged.outcome === "found");
check(
  "missing item → none",
  L.entryFromWikidata({ entities: { Q999999999: { id: "Q999999999", missing: "" } }, success: 1 }, "Q999999999")
    .outcome === "none",
);
check(
  "no English article → none",
  L.entryFromWikidata({ entities: { Q5: { id: "Q5", sitelinks: {} } }, success: 1 }, "Q5").outcome === "none",
);
check(
  "no sitelinks at all → none",
  L.entryFromWikidata({ entities: { Q5: { id: "Q5" } }, success: 1 }, "Q5").outcome === "none",
);
for (const [name, payload] of [
  ["API error", { error: { code: "no-such-entity" } }],
  ["no entities", { success: 1 }],
  ["entities empty", { entities: {} }],
  ["not an object", "nope"],
  ["null", null],
  ["unusable title", { entities: { Q5: { sitelinks: { enwiki: { title: "A#B" } } } } }],
  ["title not a string", { entities: { Q5: { sitelinks: { enwiki: { title: 7 } } } } }],
] as [string, unknown][])
  check(`failed: ${name}`, L.entryFromWikidata(payload, "Q5").outcome === "failed");

console.log("cache key and TTLs");
const DAY = 24 * 60 * 60 * 1000;
check("key", L.linkCacheKey("Q1079") === "wikidata:enwiki:Q1079");
check("found kept 30 days", L.ttlFor({ outcome: "found", url: "https://en.wikipedia.org/wiki/X" }) === 30 * DAY);
check("none kept 30 days (a negative answer is cached)", L.ttlFor({ outcome: "none" }) === 30 * DAY);
check("failure kept 1 day", L.ttlFor({ outcome: "failed" }) === DAY);
check("nothing outlives the sweep", Math.max(L.FOUND_TTL_MS, L.NONE_TTL_MS, L.FAILED_TTL_MS) <= L.MAX_AGE_MS);
check("short lookup timeout", L.LOOKUP_TIMEOUT_MS > 0 && L.LOOKUP_TIMEOUT_MS <= 5_000);
const t0 = 1_000_000_000_000;
check("fresh at 29 days", L.isFresh({ outcome: "none" }, t0, t0 + 29 * DAY));
check("stale at 30 days", !L.isFresh({ outcome: "none" }, t0, t0 + 30 * DAY));
check("failure stale after a day", !L.isFresh({ outcome: "failed" }, t0, t0 + DAY + 1));
check("a future fetchedAt is not fresh", !L.isFresh({ outcome: "none" }, t0 + DAY, t0));
const e = { outcome: "found", url: "https://en.wikipedia.org/wiki/Breaking_Bad" } as const;
check("round trip", JSON.stringify(L.decodeEntry(L.encodeEntry(e))) === JSON.stringify(e));
check("round trip none", L.decodeEntry(L.encodeEntry({ outcome: "none" }))?.outcome === "none");
check(
  "a stored URL that no longer validates is dropped",
  L.decodeEntry(JSON.stringify({ outcome: "found", url: "https://evil.example/wiki/X" })) === null,
);
check("garbage is dropped", L.decodeEntry("{") === null && L.decodeEntry('{"outcome":"x"}') === null);

console.log("the TMDB show detail carries external_ids (no extra request)");
const showKey = cacheKey("/tv/1396?append_to_response=external_ids");
check("key", showKey === "/tv/1396?append_to_response=external_ids", showKey);
check("show-detail policy applies", policyFor(showKey)?.freshMs === policyFor("/tv/1396")?.freshMs && policyFor(showKey) !== null);
check("other appends not swept in", policyFor("/tv/1396?append_to_response=videos") === null);
const tmdbSrc = fs.readFileSync(new URL("../src/lib/tmdb.ts", import.meta.url), "utf8");
check(
  "showDetailPath appends external_ids",
  /return `\/tv\/\$\{id\}\?append_to_response=external_ids`/.test(tmdbSrc),
);
check("no show-detail memo on the bare path", !/memo\(showDetailCache, id, `\/tv\/\$\{id\}`/.test(tmdbSrc));

console.log("component and server module");
const comp = fs.readFileSync(new URL("../src/components/ShowReferenceLinks.tsx", import.meta.url), "utf8");
check("opens outside tvlog", comp.includes('target="_blank" rel="noopener noreferrer"'));
check("validates before rendering", comp.includes("isEnWikipediaArticleUrl(wikipedia)"));
check("streams a miss behind Suspense", comp.includes("<Suspense"));
const server = fs.readFileSync(new URL("../src/lib/showLinksServer.ts", import.meta.url), "utf8");
check("guarded fetch", server.includes("guardedGetJson("));
check("no timers", !/setInterval|setTimeout/.test(server));
check("no titles in logs", !/console\.\w+\([^)]*(title|url|qid)/i.test(server.replace(/\/\*[\s\S]*?\*\//g, "")));
const page = fs.readFileSync(new URL("../src/app/show/[tmdbId]/page.tsx", import.meta.url), "utf8");
check("the show page looks up only when signed in", page.includes("mayLookUp={state.signedIn}"));

if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log("\nall ok");
