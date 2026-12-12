/**
 * Offline checks that editing a log's tags adds to them rather than
 * replacing them: the log sheet sends what changed (src/lib/tagEdit.ts:
 * tagEditBetween) and PUT /api/log/watch applies it to the record's tags as
 * stored (applyTagEdit), so a log tagged [a, b] that gets "c" ends up
 * [a, b, c] — also when the sheet's copy of the log was stale — and a tag
 * goes only when it is explicitly removed.
 *
 * App modules load through scripts/app-loader.ts. No network: the "PDS" is
 * an in-memory getRecord / putRecord. Run: node scripts/tag-edit-check.ts
 * (Node >= 22.18). Exits non-zero on any failure.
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

const DID = "did:plc:tagedit";
const LOG = "at.stim.tv.log";
const RKEY = "3tagedit00001";

// The one diary record, as the PDS holds it.
let stored: Record<string, unknown> = {};
function reset(tags?: string[]): void {
  stored = {
    $type: LOG,
    tmdbId: "1396",
    mediaType: "tv",
    season: 1,
    episode: 1,
    watchedAt: "2026-02-01T20:00:00.000Z",
    ...(tags ? { tags } : {}),
  };
}

const fakeAgent = {
  did: DID,
  com: {
    atproto: {
      repo: {
        getRecord: async (p: { collection: string; rkey: string }) => {
          if (p.collection !== LOG || p.rkey !== RKEY) {
            throw Object.assign(new Error("RecordNotFound"), { error: "RecordNotFound", status: 400 });
          }
          return { data: { uri: `at://${DID}/${LOG}/${RKEY}`, cid: "c1", value: structuredClone(stored) } };
        },
        putRecord: async (p: { collection: string; rkey: string; record: Record<string, unknown> }) => {
          if (p.collection === LOG && p.rkey === RKEY) stored = structuredClone(p.record);
          return { data: { uri: `at://${DID}/${p.collection}/${p.rkey}`, cid: "c2" } };
        },
        listRecords: async () => ({ data: { records: [] } }),
        createRecord: async () => {
          throw new Error("no creates in this check");
        },
        deleteRecord: async () => {
          throw new Error("no deletes in this check");
        },
      },
    },
  },
};
(globalThis as { __tvlogFakeAgent?: unknown }).__tvlogFakeAgent = fakeAgent;
// A public-repo account whose diary mode the session already knows (no
// settings read); anything else that would go to the network fails.
(globalThis as { __tvlogFakeSession?: unknown }).__tvlogFakeSession = {
  did: DID,
  pdsUrl: "https://pds.invalid",
  method: "password",
  diaryMode: { diaryLocation: "repo", noteVisibility: "public", source: "record", checkedAt: Date.now() },
};
globalThis.fetch = (async () => {
  throw new Error("no network in this check");
}) as typeof fetch;

const { PUT } = await import("../src/app/api/log/watch/route.ts");
async function put(body: Record<string, unknown>): Promise<{ status: number; body: unknown }> {
  const res = await PUT(
    new Request("http://x/api/log/watch", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ rkey: RKEY, ...body }),
    }) as never,
  );
  return { status: res.status, body: await res.json().catch(() => null) };
}
const tagsNow = () => (Array.isArray(stored.tags) ? stored.tags : []);
const same = (a: unknown[], b: unknown[]) => JSON.stringify(a) === JSON.stringify(b);

console.log("PUT /api/log/watch: addTags / removeTags change the stored tags");
{
  reset(["a", "b"]);
  const r = await put({ addTags: ["c"] });
  check("[a, b] + c -> 200", r.status === 200, r);
  check("[a, b] + c -> record [a, b, c]", same(tagsNow(), ["a", "b", "c"]), tagsNow());

  reset(["a", "b"]);
  await put({ removeTags: ["a"], addTags: ["c"] });
  check("explicit remove a, add c -> [b, c]", same(tagsNow(), ["b", "c"]), tagsNow());

  reset(["a", "b"]);
  await put({ addTags: ["b", "B "] });
  check("adding a tag already there changes nothing", same(tagsNow(), ["a", "b"]), tagsNow());

  reset(["a"]);
  await put({ removeTags: ["a"] });
  check("removing the last tag drops the field", !("tags" in stored), stored);

  reset();
  await put({ addTags: ["c"] });
  check("untagged log + c -> [c]", same(tagsNow(), ["c"]), tagsNow());

  reset(["a", "b"]);
  const both = await put({ tags: ["c"], addTags: ["c"] });
  check("tags with addTags -> 400, nothing written", both.status === 400 && same(tagsNow(), ["a", "b"]), both);

  reset(["a", "b"]);
  await put({ tags: ["c"] });
  check("legacy tags still replaces (older clients)", same(tagsNow(), ["c"]), tagsNow());
}

console.log("log sheet -> route: the request a save sends");
{
  const { tagEditBetween } = await import("../src/lib/tagEdit.ts");
  // The sheet's submitted tags: chips (from the record) plus any uncommitted
  // draft text (LogDialog's `tags` memo), as when a tag is typed and Save is
  // tapped without pressing return.
  const submitted = (chips: string[], draft: string) => {
    const out: string[] = [];
    for (const t of [...chips, ...draft.split(/[,\s]+/).map((s) => s.trim().toLowerCase())]) {
      if (t && !out.includes(t)) out.push(t);
    }
    return out;
  };

  const loaded = ["a", "b"];
  const edit = tagEditBetween(loaded, submitted(loaded, "c"));
  check("sheet [a, b] + typed c -> { addTags: [c] }", same([edit], [{ addTags: ["c"] }]), edit);
  reset(["a", "b"]);
  await put({ ...edit });
  check("...and the record is [a, b, c]", same(tagsNow(), ["a", "b", "c"]), tagsNow());

  // A stale sheet (it loaded the log before its tags were written) still
  // only adds.
  const stale = tagEditBetween([], submitted([], "c"));
  reset(["a", "b"]);
  await put({ ...stale });
  check("stale sheet [] + c -> record [a, b, c]", same(tagsNow(), ["a", "b", "c"]), tagsNow());

  const removed = tagEditBetween(loaded, ["b"]);
  check("tapping a's x -> { removeTags: [a] }", same([removed], [{ removeTags: ["a"] }]), removed);
  check("no change -> null (Save stays off)", tagEditBetween(loaded, ["b", "a"]) === null);

  // Backspace in the empty field drops the last chip (src/lib/tagBackspace.ts);
  // it goes as an explicit removal like a tapped x, and the rest stay.
  const backspaced = tagEditBetween(["a", "b", "c"], ["a", "b"]);
  check("Backspace on [a, b, c] -> { removeTags: [c] }", same([backspaced], [{ removeTags: ["c"] }]), backspaced);
  reset(["a", "b", "c"]);
  await put({ ...backspaced });
  check("...and the record is [a, b]", same(tagsNow(), ["a", "b"]), tagsNow());
}

if (failures) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall tag-edit checks passed");
