/**
 * Offline checks for the guards around a few API routes:
 *  - /api/appview/status: POST (a forced backfill) and GET ?live=1 (a scan
 *    of the caller's PDS) share a per-account limit and answer the members
 *    search's 429 past it; a plain GET is never limited.
 * No network (fetch is stubbed to fail), no accounts. Run:
 * node scripts/api-guards-check.ts (Node >= 22.18). Exits non-zero on any
 * failure.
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

globalThis.fetch = (async () => {
  throw new Error("no network in checks");
}) as typeof fetch;

const g = globalThis as { __tvlogFakeAgent?: unknown; __tvlogFakeSession?: unknown };
const { NextRequest } = await import("next/server");
const { SLOW_DOWN_MESSAGE } = await import("../src/lib/tiers/messages.ts");

function fakeAgent(did: string) {
  return { did, assertDid: did, com: { atproto: { repo: {} } } };
}

console.log("/api/appview/status: the PDS-heavy requests are limited per account");
{
  const route = await import("../src/app/api/appview/status/route.ts");
  const A = "did:plc:statuslimitaaaaaaaaaaaa";
  const B = "did:plc:statuslimitbbbbbbbbbbbb";
  const url = (q = "") => `https://tv.example.com/api/appview/status${q}`;
  const get = (q = "") => route.GET(new NextRequest(url(q)));
  const post = (q = "") => route.POST(new NextRequest(url(q), { method: "POST" }));

  g.__tvlogFakeAgent = fakeAgent(A);
  g.__tvlogFakeSession = { did: A };
  const first = [await post(), await get("?live=1"), await post()];
  check("three heavy requests a minute are answered", first.every((r) => r.status !== 429), first.map((r) => r.status));
  const refused = await get("?live=1");
  const body = (await refused.json()) as { error?: string };
  check("the fourth (live scan) is a 429 with the shared slow-down message", refused.status === 429 && body.error === SLOW_DOWN_MESSAGE, { status: refused.status, body });
  const retry = Number(refused.headers.get("retry-after"));
  check("…and a Retry-After in whole seconds (one token at 3/min: 20 s)", Number.isInteger(retry) && retry > 0 && retry <= 20, refused.headers.get("retry-after"));
  check("POST shares the same budget", (await post()).status === 429);
  check("POST ?live=1 too (one request, one token)", (await post("?live=1")).status === 429);
  const plain = await Promise.all([get(), get(), get(), get(), get("?wait=1"), get("?live=0")]);
  check("a plain GET is never limited", plain.every((r) => r.status !== 429), plain.map((r) => r.status));

  g.__tvlogFakeAgent = fakeAgent(B);
  g.__tvlogFakeSession = { did: B };
  check("another account has its own budget", (await post()).status !== 429);

  g.__tvlogFakeAgent = null;
  g.__tvlogFakeSession = {};
  check("signed out: 401, not a 429 and not a spent token", (await post()).status === 401);
}

if (failures) {
  console.log(`\n${failures} check(s) FAILED`);
  process.exit(1);
}
console.log("\nall api-guards checks passed");
