/**
 * Offline checks that the log sheet's tag suggestions (GET /api/tags) and
 * /history's tag filter (GET /api/history/tags) list the same tags of the
 * account: one source (src/lib/appview/readers.ts ownTags), the importer's
 * tag in neither, the suggestions most recently used first, the filter most
 * used first; and that the sheet suggests no tag already on the log
 * (src/lib/tags.ts tagSuggestions) and keeps to two rows of chips
 * (itemsWithinRows).
 *
 * The diary is a fake PDS (listRecords over an in-memory set, the read path
 * when the appview index isn't ready). Includes logs the filter can't match
 * (a movie, a TV log with no episode) and more than 100 records, newest
 * written last, so a newest-page-only scan would miss tags.
 *
 * App modules load through scripts/app-loader.ts. No network. Run:
 * node scripts/tag-suggestions-check.ts (Node >= 22.18). Exits non-zero on
 * any failure.
 */
import "./app-loader.ts";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const DID = "did:plc:tagsuggest";
const LOG = "at.stim.tv.log";

type Value = Record<string, unknown>;
const records: { rkey: string; value: Value }[] = [];
let seq = 0;
function log(watchedAt: string, tags: string[], extra: Value = {}): void {
  seq++;
  records.push({
    rkey: `3tagsug${String(seq).padStart(6, "0")}`,
    value: {
      $type: LOG,
      tmdbId: "1396",
      mediaType: "tv",
      season: 1,
      episode: seq,
      ...(watchedAt ? { watchedAt } : {}),
      ...(tags.length ? { tags } : {}),
      ...extra,
    },
  });
}

// Owner-tagged logs, oldest written first.
log("2026-01-05T20:00:00.000Z", ["old-friend", "Weekend"]); // old-friend: only here
log("2026-03-01T20:00:00.000Z", ["weekend", "with-alex"]);
log("2026-02-01T20:00:00.000Z", ["with-alex", "trakt-import"]);
log("", ["undated-only"]);
log("2026-04-01T20:00:00.000Z", ["rewatch"]);
// Logs the History filter doesn't match: their tags are no one's tags here.
log("2026-05-01T20:00:00.000Z", ["movie-tag"], { mediaType: "movie", tmdbId: "603", season: undefined, episode: undefined });
log("2026-05-02T20:00:00.000Z", ["no-episode"], { season: undefined, episode: undefined });
// 120 imported logs written after all of them (rkeys newest), dated earlier.
for (let i = 0; i < 120; i++) log(`2025-06-${String((i % 28) + 1).padStart(2, "0")}T20:00:00.000Z`, ["trakt-import"]);

const fakeAgent = {
  did: DID,
  com: {
    atproto: {
      repo: {
        listRecords: async (p: { collection: string }) => ({
          data: {
            records:
              p.collection === LOG
                ? [...records].reverse().map((r) => ({
                    uri: `at://${DID}/${LOG}/${r.rkey}`,
                    cid: `c${r.rkey}`,
                    value: JSON.parse(JSON.stringify(r.value)),
                  }))
                : [],
          },
        }),
        getRecord: async () => {
          throw Object.assign(new Error("RecordNotFound"), { error: "RecordNotFound", status: 400 });
        },
      },
    },
  },
};
(globalThis as { __tvlogFakeAgent?: unknown }).__tvlogFakeAgent = fakeAgent;
(globalThis as { __tvlogFakeSession?: unknown }).__tvlogFakeSession = {
  did: DID,
  pdsUrl: "https://pds.invalid",
  method: "password",
  diaryMode: { diaryLocation: "repo", noteVisibility: "public", source: "record", checkedAt: Date.now() },
};
globalThis.fetch = (async () => {
  throw new Error("no network in this check");
}) as typeof fetch;

const sheetRoute = await import("../src/app/api/tags/route.ts");
const filterRoute = await import("../src/app/api/history/tags/route.ts");
const T = await import("../src/lib/tags.ts");

async function get(route: { GET: (req: never) => Promise<Response> }, url: string): Promise<unknown> {
  const res = await route.GET(new Request(url) as never);
  if (res.status !== 200) throw new Error(`${url} -> ${res.status}`);
  return res.json();
}

console.log("GET /api/tags and GET /api/history/tags: the same tags");
const sheet = ((await get(sheetRoute, "http://x/api/tags")) as { tags: string[] }).tags;
const filter = ((await get(filterRoute, "http://x/api/history/tags")) as {
  tags: { tag: string; count: number }[];
}).tags;
{
  check("same set on both surfaces", eq([...sheet].sort(), filter.map((t) => t.tag).sort()), { sheet, filter });
  check("the importer's tag on neither", !sheet.includes(T.IMPORT_TAG) && !filter.some((t) => t.tag === T.IMPORT_TAG), { sheet, filter });
  check(
    "tags of logs the filter can't match (movie, no episode) on neither",
    !sheet.includes("movie-tag") && !sheet.includes("no-episode") && !filter.some((t) => t.tag === "movie-tag" || t.tag === "no-episode"),
  );
  check("a tag only on an old log (behind 100 newer records) on both", sheet.includes("old-friend") && filter.some((t) => t.tag === "old-friend"));
  check("lowercased, once", sheet.filter((t) => t === "weekend").length === 1 && !sheet.includes("Weekend"));
  check(
    "sheet: most recently used first, undated last",
    eq(sheet, ["rewatch", "weekend", "with-alex", "old-friend", "undated-only"]),
    sheet,
  );
  check(
    "filter: most used first, ties by name",
    eq(filter, [
      { tag: "weekend", count: 2 },
      { tag: "with-alex", count: 2 },
      { tag: "old-friend", count: 1 },
      { tag: "rewatch", count: 1 },
      { tag: "undated-only", count: 1 },
    ]),
    filter,
  );
}

console.log("the log sheet: tags already on the log are not suggested");
{
  check("none chosen: every tag, in order", eq(T.tagSuggestions(sheet, [], ""), sheet));
  check(
    "chosen ones left out, order kept",
    eq(T.tagSuggestions(sheet, ["weekend", "rewatch"], ""), ["with-alex", "old-friend", "undated-only"]),
  );
  check("typing completes against the full set", eq(T.tagSuggestions(sheet, [], "W"), ["weekend", "with-alex"]));
  check("typing: a chosen tag still left out", eq(T.tagSuggestions(sheet, ["weekend"], "w"), ["with-alex"]));
  check("typing the whole tag: not suggested back", eq(T.tagSuggestions(sheet, [], "rewatch"), []));
}

console.log("two rows of chips");
{
  check("empty", T.itemsWithinRows([], 2) === 0);
  check("one row: all", T.itemsWithinRows([10, 10, 10], 2) === 3);
  check("two rows: all", T.itemsWithinRows([10, 10, 40, 40], 2) === 4);
  check("third row dropped", T.itemsWithinRows([10, 10, 40, 40, 70, 70], 2) === 4);
  check("subpixel tops stay on their line", T.itemsWithinRows([10, 10.4, 40.2, 39.9, 70], 2) === 4);
  check("one row asked", T.itemsWithinRows([10, 40], 1) === 1);
}

if (failures > 0) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nall ok");
