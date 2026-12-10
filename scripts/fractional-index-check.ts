/**
 * Offline checks for order keys (src/lib/fractionalIndex.ts):
 *  - between(): strictly between its bounds, open ends, adjacent digits,
 *    common prefixes, bounds ending in "0" (another client's), bad ranges
 *    refused, the length cap enforced;
 *  - nBetween(): n ascending keys inside the bounds, short when spread;
 *  - 10,000 random inserts and moves (through the move planner,
 *    src/lib/ordering.ts) keep the list sorted, every key valid and under
 *    the cap; the adversarial pattern (always splitting the same gap)
 *    triggers re-spreads instead of growing past the cap.
 * Run: node scripts/fractional-index-check.ts. Exits non-zero on failure.
 */
export {};
const fi = await import("../src/lib/fractionalIndex.ts");
const ord = await import("../src/lib/ordering.ts");
const { between, nBetween, isOrderKey, MAX_KEY_LENGTH, KeyTooLong, BadKeyRange } = fi;

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}
const strictly = (a: string | null, k: string, b: string | null) =>
  (a === null || a < k) && (b === null || k < b) && isOrderKey(k) && !k.endsWith("0");

console.log("between: edge cases");
{
  const cases: [string | null, string | null][] = [
    [null, null],
    [null, "1"],
    [null, "01"],
    [null, "0001"],
    ["z", null],
    ["zzzz", null],
    ["a", "b"],
    ["a", "a1"],
    ["a", "aV"],
    ["aV", "b"],
    ["Zz", "a"],
    ["1", "2"],
    ["y", "z"],
    ["abc", "abd"],
    ["abcz", "abd"],
    ["a0", "a1"], // another client's key ending in 0
    ["a", "b0"],
    ["a00", "a01"],
    ["0001", "0002"],
  ];
  for (const [a, b] of cases) {
    const k = between(a, b);
    check(`between(${a}, ${b}) = ${k}`, strictly(a, k, b), k);
  }
  check("between(null, null) is one char", between(null, null).length === 1);
  for (const [a, b] of [["b", "a"], ["a", "a"], ["a", "a0"], ["", "a"], ["a b", null], [null, "0"]] as [string | null, string | null][]) {
    let threw = false;
    try {
      between(a, b);
    } catch (err) {
      threw = err instanceof BadKeyRange;
    }
    check(`between(${JSON.stringify(a)}, ${JSON.stringify(b)}) refused`, threw);
  }
  let tooLong = false;
  try {
    between("a".repeat(MAX_KEY_LENGTH - 1) + "1", "a".repeat(MAX_KEY_LENGTH - 1) + "2");
  } catch (err) {
    tooLong = err instanceof KeyTooLong;
  }
  check("a key past the cap throws KeyTooLong", tooLong);
}

console.log("isOrderKey: hostile values");
{
  const bad = ["", "a".repeat(65), "a-b", "ä", "a\u0000", " a", 5, null, {}, ["a"], "a\n"];
  for (const v of bad) check(`rejects ${JSON.stringify(v)?.slice(0, 20)}`, !isOrderKey(v));
  check("accepts a 64-char key", isOrderKey("Z".repeat(64)));
}

console.log("nBetween");
{
  for (const [a, b, n] of [
    [null, null, 1],
    [null, null, 2],
    [null, null, 62],
    [null, null, 500],
    [null, null, 2000],
    ["a", "b", 100],
    ["a", null, 50],
    [null, "1", 30],
  ] as [string | null, string | null, number][]) {
    const keys = nBetween(a, b, n);
    let ok = keys.length === n;
    for (let i = 0; i < keys.length; i++) {
      if (!strictly(i === 0 ? a : keys[i - 1], keys[i], b)) ok = false;
    }
    check(`nBetween(${a}, ${b}, ${n}): ${n} ascending, longest ${Math.max(...keys.map((k) => k.length))}`, ok);
  }
  check("2000 keys between open ends stay ≤ 3 chars", Math.max(...nBetween(null, null, 2000).map((k) => k.length)) <= 3);
}

console.log("10,000 random moves through the planner");
{
  type E = { key: string; position: string | null; created: number };
  let seed = 42;
  const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const sort = (xs: E[]) =>
    [...xs].sort(ord.byPosition((e: E) => e.position, (a: E, b: E) => b.created - a.created || (a.key < b.key ? -1 : 1)));
  let items: E[] = Array.from({ length: 120 }, (_, i) => ({ key: `k${i}`, position: null, created: i }));
  let next = 120;
  let sortedOk = true;
  let keysOk = true;
  let boundOk = true;
  let refused = 0;
  let respreads = 0;
  let maxLen = 0;
  for (let step = 0; step < 10_000; step++) {
    const order = sort(items);
    if (rand() < 0.05) {
      // a new item (unpositioned) arrives
      items.push({ key: `k${next}`, position: null, created: next });
      next++;
      continue;
    }
    const from = Math.floor(rand() * order.length);
    const rest = order.filter((_, i) => i !== from);
    const P = ord.positionedCount(rest);
    let t = Math.floor(rand() * (rest.length + 1));
    if (rand() < 0.3) t = Math.floor(rand() * Math.min(rest.length + 1, P + 2)); // mostly inside the prefix
    t = Math.min(t, ord.maxDropIndex(P));
    const plan = ord.planMove(order, {
      key: order[from].key,
      after: t > 0 ? rest[t - 1].key : null,
      before: t < rest.length ? rest[t].key : null,
    });
    if (!plan.ok) {
      refused++;
      continue;
    }
    if (plan.writes.length > ord.MAX_WRITES_PER_MOVE) boundOk = false;
    if (plan.respread) respreads++;
    const byKey = new Map(plan.writes.map((w) => [w.key, w.position]));
    items = items.map((e) => (byKey.has(e.key) ? { ...e, position: byKey.get(e.key)! } : e));
    const after = sort(items).map((e) => e.key);
    if (after.join() !== plan.order.join()) {
      sortedOk = false;
      if (sortedOk === false && step < 5) console.log("mismatch at", step);
    }
    for (const w of plan.writes) {
      maxLen = Math.max(maxLen, w.position.length);
      if (!isOrderKey(w.position) || w.position.length > MAX_KEY_LENGTH) keysOk = false;
    }
  }
  check("the stored order always equals the planned order", sortedOk);
  check("every written key is valid and ≤ the cap", keysOk, maxLen);
  check("no move writes more than MAX_WRITES_PER_MOVE records", boundOk);
  check("no in-range move refused", refused === 0, refused);
  console.log(`    (longest key ${maxLen}, re-spreads ${respreads})`);
}

console.log("adversarial: always splitting the same gap");
{
  type E = { key: string; position: string | null };
  let items: E[] = [
    { key: "a", position: "A" },
    { key: "b", position: "B" },
  ];
  let respreads = 0;
  let ok = true;
  for (let i = 0; i < 2000; i++) {
    const key = `x${i}`;
    items = [...items, { key, position: null }];
    // insert right after "a" each time: always the same, shrinking gap
    const plan = ord.planMove(items, { key, after: "a" });
    if (!plan.ok) {
      ok = false;
      break;
    }
    if (plan.respread) respreads++;
    items = ord.applyPlan(items, plan);
    if (plan.order[1] !== key) ok = false;
    if (plan.writes.some((w) => w.position.length > MAX_KEY_LENGTH)) ok = false;
    const sorted = [...items].sort((p, q) => ((p.position ?? "~") < (q.position ?? "~") ? -1 : 1)).map((e) => e.key);
    if (sorted.join() !== plan.order.join()) ok = false;
  }
  check("2000 inserts into one gap stay sorted and under the cap", ok);
  check("…by re-spreading, not by growing", respreads > 0, respreads);
}

if (failures > 0) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nall fractional-index checks passed");
