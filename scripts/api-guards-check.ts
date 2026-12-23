/**
 * Offline checks for the guards around a few API routes:
 *  - /api/appview/status: POST (a forced backfill) and GET ?live=1 (a scan
 *    of the caller's PDS) share a per-account limit and answer the members
 *    search's 429 past it; a plain GET is never limited.
 *  - /api/follow and /api/debug/{discover,record}: an account server that
 *    can't be reached to restore the session is withAuth's 503, not a bare
 *    500, and every other answer (and its order) is as before.
 *  - /api/import/start: a body that isn't a JSON object is a 400, not a
 *    silent scope "all".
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

// getAuthedAgent (stubbed by app-loader) reads __tvlogFakeAgent: a getter
// that throws stands for a session restore that failed for a passing reason.
const { SessionUnavailableError } = await import("../src/lib/atproto/restoreErrors.ts");
function sessionUnavailable(on: boolean): void {
  if (on) {
    Object.defineProperty(globalThis, "__tvlogFakeAgent", {
      configurable: true,
      get() {
        throw new SessionUnavailableError("transient_network");
      },
    });
  } else {
    Object.defineProperty(globalThis, "__tvlogFakeAgent", { configurable: true, writable: true, value: null });
  }
}
const UNAVAILABLE = "Couldn't reach your account's server. Try again.";
async function answer(res: Response): Promise<{ status: number; error?: string }> {
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  return { status: res.status, error: body.error };
}
const is503 = (a: { status: number; error?: string }) => a.status === 503 && a.error === UNAVAILABLE;

console.log("/api/follow: account server unreachable is the shared 503");
{
  const route = await import("../src/app/api/follow/route.ts");
  const B = "did:plc:followsubjectbbbbbbbbbbb";
  const put = (body: string) =>
    route.PUT(new NextRequest("https://tv.example.com/api/follow", { method: "PUT", body, headers: { "content-type": "application/json" } }));
  const del = (q: string) => route.DELETE(new NextRequest(`https://tv.example.com/api/follow${q}`, { method: "DELETE" }));

  sessionUnavailable(true);
  const p = await answer(await put(JSON.stringify({ did: B })));
  check("PUT: 503 with withAuth's message", is503(p), p);
  const d = await answer(await del(`?did=${B}`));
  check("DELETE: 503 with withAuth's message", is503(d), d);
  const bad = await answer(await put("{not json"));
  check("PUT with a malformed body: still the 400 first (the body is read before the session)", bad.status === 400 && bad.error === "Invalid JSON body", bad);

  sessionUnavailable(false);
  const out = await answer(await put(JSON.stringify({ did: B })));
  check("signed out: 401 as before", out.status === 401 && out.error === "Not authenticated", out);
  const outBad = await answer(await put("{not json"));
  check("signed out + malformed body: 400 as before", outBad.status === 400, outBad);
  const outDel = await answer(await del(`?did=${B}`));
  check("signed out DELETE: 401 as before", outDel.status === 401, outDel);

  g.__tvlogFakeAgent = fakeAgent("did:plc:followeraaaaaaaaaaaaaaaa");
  const self = await answer(await put(JSON.stringify({ did: "did:plc:followeraaaaaaaaaaaaaaaa" })));
  check("signed in, following yourself: still the subject 400", self.status === 400, self);
  const none = await answer(await del(""));
  check("signed in, DELETE without ?did: still the subject 400", none.status === 400, none);
  g.__tvlogFakeAgent = null;
}

console.log("/api/debug/record: the gate's 404 first, then the shared 503");
{
  const record = await import("../src/app/api/debug/record/route.ts");
  const call = () => record.GET(new NextRequest("https://tv.example.com/api/debug/record?collection=x&tmdbId=1"));
  const env = process.env as Record<string, string | undefined>;
  const prevEnv = env.NODE_ENV;
  sessionUnavailable(true);
  env.NODE_ENV = "production";
  const off = await answer(await call());
  check("gate off → 404 even when the session can't be restored", off.status === 404 && off.error === "Not found", off);
  env.NODE_ENV = prevEnv;
  const on = await answer(await call());
  check("gate on, account server unreachable → 503", is503(on), on);
  sessionUnavailable(false);
  const out = await answer(await call());
  check("gate on, signed out → 401 as before", out.status === 401 && out.error === "Not authenticated", out);
}

console.log("/api/debug/discover (source: its imports need a running server)");
{
  const fs = await import("node:fs");
  const src = fs.readFileSync(new URL("../src/app/api/debug/discover/route.ts", import.meta.url), "utf8");
  const gate = src.indexOf("if (!debugRoutesEnabled())");
  const auth = src.indexOf("await authedAgentOrResponse()");
  check("the gate's 404 comes before the session, which goes through the shared 401/503", gate > 0 && auth > gate && /if \(agent instanceof Response\) return agent;/.test(src) && !/await authedAgent\(\)/.test(src));
}

console.log("no route restores the session by hand any more");
{
  const fs = await import("node:fs");
  const dir = new URL("../src/app/", import.meta.url);
  const files = fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => /route\.tsx?$/.test(f));
  const raw = files.filter((f) => /await authedAgent\(\)/.test(fs.readFileSync(new URL(f, dir), "utf8")));
  check("routes use withAuth or authedAgentOrResponse, never a bare authedAgent()", raw.length === 0, raw);
}

console.log("/api/import/start: bad bodies are a 400");
{
  const route = await import("../src/app/api/import/start/route.ts");
  g.__tvlogFakeAgent = fakeAgent("did:plc:importstartaaaaaaaaaaaa");
  const post = (body?: string) =>
    route.POST(
      new NextRequest("https://tv.example.com/api/import/start", {
        method: "POST",
        ...(body === undefined ? {} : { body, headers: { "content-type": "application/json" } }),
      })
    );
  for (const [label, body] of [
    ["malformed JSON", "{scope:"],
    ["null", "null"],
    ["a string", JSON.stringify("all")],
    ["an array", JSON.stringify([{ scope: "all" }])],
    ["no body at all", undefined],
  ] as const) {
    const a = await answer(await post(body));
    check(`${label}: 400 Invalid JSON body`, a.status === 400 && a.error === "Invalid JSON body", a);
  }
  const bogus = await answer(await post(JSON.stringify({ scope: "everything" })));
  check("an unknown scope: still 400 Invalid scope", bogus.status === 400 && bogus.error === "Invalid scope", bogus);
  for (const body of [{}, { scope: "all" }, { scope: "lists" }, { scope: "ratings" }]) {
    const a = await answer(await post(JSON.stringify(body)));
    check(`${JSON.stringify(body)}: past the body check (not a 400)`, a.status !== 400, a);
  }
  const settings = (await import("node:fs")).readFileSync(new URL("../src/components/SettingsImport.tsx", import.meta.url), "utf8");
  check("Settings, its one caller, always sends { scope }", /apiFetch\("\/api\/import\/start", \{ method: "POST", json: \{ scope \} \}\)/.test(settings));
  g.__tvlogFakeAgent = null;
}

if (failures) {
  console.log(`\n${failures} check(s) FAILED`);
  process.exit(1);
}
console.log("\nall api-guards checks passed");
