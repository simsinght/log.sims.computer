/**
 * Standalone checks for the search page's pure pieces: the Recent list
 * (src/lib/searchRecents.ts: newest first, one per thing, capped, a clean
 * parse of whatever localStorage held) and the query folding / matching /
 * typo test (src/lib/searchText.ts). No network, no accounts. Run with
 * `node scripts/search-recents-check.ts` (Node >= 22.18).
 */
import { RECENT_MAX, addRecent, parseRecents, recentKey, removeRecent, serializeRecents, type RecentEntry } from "../src/lib/searchRecents.ts";
import { foldText, matchesAllWords, nearMiss } from "../src/lib/searchText.ts";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

const show = (id: number, at: number): RecentEntry => ({ kind: "show", id: String(id), name: `Show ${id}`, line: "2022", image: "/p.jpg", at });

console.log("recents: add, dedupe, cap");
let list: RecentEntry[] = [];
list = addRecent(list, show(1, 1));
list = addRecent(list, show(2, 2));
list = addRecent(list, show(1, 3));
check("re-opening moves it to the top, once", list.map((e) => e.id).join() === "1,2");
list = addRecent(list, { kind: "person", id: "1", name: "Person", line: null, image: null, at: 4 });
check("a person and a show with the same id are two entries", list.length === 3 && list[0].kind === "person");
for (let i = 10; i < 30; i++) list = addRecent(list, show(i, i));
check(`capped at ${RECENT_MAX}`, list.length === RECENT_MAX && list[0].id === "29");
list = removeRecent(list, recentKey(list[0]));
check("remove one", list.length === RECENT_MAX - 1 && list[0].id === "28");

console.log("recents: parse");
check("nothing stored", parseRecents(null).length === 0);
check("not JSON", parseRecents("{nope").length === 0);
check("wrong shape", parseRecents(JSON.stringify({ items: "x" })).length === 0);
const round = parseRecents(serializeRecents(list));
check("round trip", round.length === list.length && round.every((e, i) => recentKey(e) === recentKey(list[i])));
const dirty = parseRecents(
  JSON.stringify({
    items: [
      { kind: "show", id: "5", name: "A", at: 1 },
      { kind: "show", id: "5", name: "A again", at: 0 },
      { kind: "movie", id: "6", name: "B", at: 2 },
      { kind: "show", id: "x7", name: "C", at: 3 },
      { kind: "member", id: "alice.example.com", name: "Alice", line: "@alice.example.com", at: 4 },
      { kind: "person", id: "8", at: 5 },
      null,
    ],
  }),
);
check("bad kinds, bad ids, nameless and duplicates dropped; newest first", dirty.map(recentKey).join() === "member:alice.example.com,show:5", dirty.map(recentKey));

console.log("text: folding and matching");
check("macron folded", foldText("Shōgun") === "shogun");
check("punctuation and case", foldText("The  Office (US)") === "the office us");
check("every word starts a word", matchesAllWords("The Office", "the off"));
check("no mid-word match for Latin", !matchesAllWords("Breaking Bad", "a"));
check("CJK substring", matchesAllWords("葬送のフリーレン", "フリーレン"));
check("typo near miss", nearMiss("Severance", "sevrance"));
check("not a near miss", !nearMiss("Succession", "sevrance"));

if (failures) {
  console.log(`\n${failures} check(s) FAILED`);
  process.exit(1);
}
console.log("\nall search recents checks passed");
