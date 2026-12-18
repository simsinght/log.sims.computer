/**
 * Offline checks for opening the home from its saved copy
 * (public/sw.js "The home opens from its saved copy", docs/architecture.md
 * "Offline"), with the real worker script run in a VM against fake caches,
 * clients and fetch:
 *  - a saved home younger than 5 minutes opens at once, with no request;
 *  - older, it opens at once and one background request refreshes the
 *    saved copy, then tells the page (on its hello, or when it comes);
 *  - never early: no copy, other paths or a query, a copy older than the
 *    max age, from another build, from before this device's last write;
 *  - signed out or another account behind an early copy: the copy goes and
 *    the page reloads; server unreachable: the offline line.
 * And the page side (src/lib/client/homeAge.ts): the home's age clock.
 * No network, no accounts. Run: node scripts/home-cache-check.ts
 * (Node >= 22.18). Exits non-zero on any failure.
 */
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { HOME_REFRESH_MS, createHomeClock, homeIsStale } from "../src/lib/client/homeAge.ts";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}`, detail ?? "");
  }
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SW_SOURCE = fs.readFileSync(path.join(ROOT, "public", "sw.js"), "utf8");
const ORIGIN = "https://tvlog.test";
const ACCT_A = "aaaaaaaaaaaaaaaa";
const ACCT_B = "bbbbbbbbbbbbbbbb";
const BUILD = "b1";
const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;

// --- fakes -----------------------------------------------------------------

// Same-origin fetches answer type "basic" in a worker; Node's say "default"
// (and a clone would lose a per-object override).
const OPAQUE = new WeakSet<Response>();
Object.defineProperty(Response.prototype, "type", {
  get(this: Response) {
    return OPAQUE.has(this) ? "opaqueredirect" : "basic";
  },
});
function basic(res: Response, type = "basic"): Response {
  if (type === "opaqueredirect") OPAQUE.add(res);
  return res;
}

class FakeCache {
  entries = new Map<string, Response>();
  async match(req: string | { url: string }) {
    const r = this.entries.get(typeof req === "string" ? req : req.url);
    return r ? r.clone() : undefined;
  }
  async put(req: string | { url: string }, res: Response) {
    const key = typeof req === "string" ? req : req.url;
    const body = await res.arrayBuffer();
    this.entries.delete(key);
    this.entries.set(key, new Response(body, { status: res.status, headers: res.headers }));
  }
  async delete(req: string | { url: string }) {
    return this.entries.delete(typeof req === "string" ? req : req.url);
  }
  async keys() {
    return [...this.entries.keys()].map((url) => ({ url }));
  }
  async add(url: string) {
    this.entries.set(url, new Response("offline", { headers: { "content-type": "text/html" } }));
  }
}

class FakeCaches {
  stores = new Map<string, FakeCache>();
  async open(name: string) {
    if (!this.stores.has(name)) this.stores.set(name, new FakeCache());
    return this.stores.get(name)!;
  }
  async has(name: string) {
    return this.stores.has(name);
  }
  async delete(name: string) {
    return this.stores.delete(name);
  }
  async keys() {
    return [...this.stores.keys()];
  }
  async match(req: string | { url: string }, opts: { cacheName?: string } = {}) {
    const names = opts.cacheName ? [opts.cacheName] : [...this.stores.keys()];
    for (const n of names) {
      const c = this.stores.get(n);
      const hit = c && (await c.match(req));
      if (hit) return hit;
    }
    return undefined;
  }
}

type Responder = (url: string) => Response | Promise<Response> | "fail";

function page(acct: string | null, body: string, build = BUILD): Response {
  const headers: Record<string, string> = { "content-type": "text/html; charset=utf-8" };
  if (acct) {
    headers["x-tvlog-acct"] = acct;
    headers["x-tvlog-build"] = build;
  }
  return basic(new Response(body, { status: 200, headers }));
}

function makeWorker() {
  const listeners = new Map<string, (e: unknown) => void>();
  const caches = new FakeCaches();
  const fetched: string[] = [];
  const posted: { clientId: string; message: unknown }[] = [];
  let respond: Responder = () => "fail";
  let now = Date.UTC(2026, 11, 18, 12);
  const RealDate = Date;
  const FakeDate = class extends RealDate {
    static now() {
      return now;
    }
  } as DateConstructor;
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, fn: (e: unknown) => void) => listeners.set(type, fn),
    skipWaiting() {},
    clients: {
      claim: async () => {},
      get: async (id: string) => ({ postMessage: (message: unknown) => posted.push({ clientId: id, message }) }),
    },
  };
  const context = vm.createContext({
    self,
    caches,
    Date: FakeDate,
    Response,
    Headers,
    URL,
    Promise,
    Map,
    Set,
    Number,
    String,
    Object,
    JSON,
    console,
    setTimeout: (fn: () => void, ms: number) => {
      const t = setTimeout(fn, ms);
      t.unref();
      return t;
    },
    fetch: async (req: { url: string }) => {
      fetched.push(req.url);
      const r = await respond(req.url);
      if (r === "fail") throw new TypeError("network");
      return r;
    },
  });
  vm.runInContext(SW_SOURCE, context);

  const waits: Promise<unknown>[] = [];
  const settle = async () => {
    while (waits.length) await Promise.allSettled(waits.splice(0));
  };
  const dispatch = async (type: string, init: Record<string, unknown>) => {
    let responded: Promise<Response> | undefined;
    const event = {
      ...init,
      respondWith: (p: Promise<Response>) => (responded = p),
      waitUntil: (p: Promise<unknown>) => waits.push(p),
    };
    listeners.get(type)!(event);
    const res = responded ? await responded : undefined;
    return res;
  };
  const navigate = (p: string, clientId = "c1") =>
    dispatch("fetch", {
      request: { url: ORIGIN + p, method: "GET", mode: "navigate", headers: new Headers() },
      resultingClientId: clientId,
      clientId: "",
    });
  const write = (p: string) =>
    dispatch("fetch", {
      request: { url: ORIGIN + p, method: "POST", mode: "cors", headers: new Headers() },
      clientId: "c1",
    });
  const message = (data: unknown, clientId = "c1") => {
    const replies: unknown[] = [];
    listeners.get("message")!({
      data,
      source: { id: clientId, postMessage: (m: unknown) => replies.push(m) },
      waitUntil: (p: Promise<unknown>) => waits.push(p),
    });
    return replies;
  };
  return {
    caches,
    fetched,
    posted,
    settle,
    navigate,
    write,
    message,
    setRespond: (r: Responder) => (respond = r),
    advance: (ms: number) => (now += ms),
    reset: () => {
      fetched.length = 0;
      posted.length = 0;
    },
  };
}

const timing = (res: Response | undefined) => res?.headers.get("server-timing") ?? "";
const isEarly = (res: Response | undefined) => timing(res).startsWith("tvlog-early");

// A worker that has seen account A's home once (saved, build known).
async function primed() {
  const w = makeWorker();
  w.setRespond(() => page(ACCT_A, "home v1"));
  const res = await w.navigate("/");
  await w.settle();
  check("first open goes to the network", w.fetched.length === 1 && !isEarly(res) && (await res!.text()) === "home v1");
  w.reset();
  return w;
}

// --- worker ----------------------------------------------------------------

console.log("early home: fresh copy");
{
  const w = await primed();
  w.advance(2 * MIN);
  const res = await w.navigate("/");
  await w.settle();
  check("a 2-minute-old copy opens at once", isEarly(res), timing(res));
  check("...with no request at all", w.fetched.length === 0, w.fetched);
  check("...and is not marked as an offline copy", !timing(res).includes("tvlog-saved"));
  check("...body is the saved home", (await res!.text()) === "home v1");
}

console.log("early home: stale copy, background refresh");
{
  const w = await primed();
  w.advance(10 * MIN);
  w.setRespond(() => page(ACCT_A, "home v2"));
  const res = await w.navigate("/", "c2");
  check("a 10-minute-old copy opens at once", isEarly(res) && (await res!.text()) === "home v1");
  await w.settle();
  check("one background request", w.fetched.length === 1, w.fetched);
  const replies = w.message({ type: "home-hello" }, "c2");
  check("the page's hello gets 'fresh'", JSON.stringify(replies) === JSON.stringify([{ type: "tvlog:home-fresh" }]), replies);
  check("...exactly once", w.message({ type: "home-hello" }, "c2").length === 0);
  w.reset();
  const again = await w.navigate("/");
  await w.settle();
  check("the saved copy was refreshed: next open shows it at once", isEarly(again) && (await again!.text()) === "home v2");
  check("...with no request (it is fresh)", w.fetched.length === 0, w.fetched);
}

console.log("early home: hello before the refresh lands");
{
  const w = await primed();
  w.advance(10 * MIN);
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  w.setRespond(async () => {
    await gate;
    return page(ACCT_A, "home v2");
  });
  const res = await w.navigate("/", "c3");
  check("opens at once while the request is out", isEarly(res));
  const replies = w.message({ type: "home-hello" }, "c3");
  check("hello while pending: no reply yet", replies.length === 0, replies);
  release();
  await w.settle();
  await new Promise((r) => setTimeout(r, 0));
  check(
    "the page is told when it lands",
    w.posted.length === 1 && w.posted[0].clientId === "c3" && JSON.stringify(w.posted[0].message) === '{"type":"tvlog:home-fresh"}',
    w.posted,
  );
}

console.log("never early");
{
  const w = await primed();
  w.advance(MIN);
  w.setRespond(() => page(ACCT_A, "home q"));
  check("a query string goes to the network", !isEarly(await w.navigate("/?next=%2Fhistory")));
  w.setRespond(() => page(ACCT_A, "history"));
  check("another page goes to the network", !isEarly(await w.navigate("/history")));
  await w.navigate("/history");
  await w.settle();
  w.setRespond(() => page(ACCT_A, "history"));
  check("...even with a saved copy of it", !isEarly(await w.navigate("/history")));
}
{
  const w = await primed();
  w.advance(3 * DAY + MIN);
  w.setRespond(() => page(ACCT_A, "home v2"));
  const res = await w.navigate("/");
  check("a copy older than 3 days goes to the network", !isEarly(res) && (await res!.text()) === "home v2");
}
{
  const w = await primed();
  w.advance(MIN);
  w.setRespond(() => basic(new Response("{}", { status: 200, headers: { "content-type": "application/json" } })));
  await w.write("/api/log");
  await w.settle();
  w.advance(MIN);
  w.setRespond(() => page(ACCT_A, "home after log"));
  const res = await w.navigate("/");
  await w.settle();
  check("after this device's write the home goes to the network", !isEarly(res) && (await res!.text()) === "home after log");
  w.reset();
  w.advance(MIN);
  const next = await w.navigate("/");
  check("...and the copy saved after it opens early again", isEarly(next) && (await next!.text()) === "home after log");
}
{
  const w = await primed();
  w.advance(MIN);
  // A response from a new build moves the worker's current build on.
  w.setRespond(() => page(ACCT_A, "history b2", "b2"));
  await w.navigate("/history");
  await w.settle();
  w.setRespond(() => page(ACCT_A, "home b2", "b2"));
  const res = await w.navigate("/");
  check("a copy from the previous build goes to the network", !isEarly(res) && (await res!.text()) === "home b2");
}
{
  const w = await primed();
  w.advance(MIN);
  w.message({ type: "account", key: ACCT_B });
  await w.settle();
  w.setRespond(() => page(ACCT_B, "home B"));
  const res = await w.navigate("/");
  check("another account signed in: A's copy is gone, network", !isEarly(res) && (await res!.text()) === "home B");
}
{
  const w = await primed();
  w.advance(MIN);
  w.setRespond(() => basic(new Response("{}", { status: 200 })));
  await w.write("/api/auth/logout");
  await w.settle();
  w.setRespond(() => page(null, "sign in"));
  const res = await w.navigate("/");
  check("after sign-out: network, no copy", !isEarly(res) && (await res!.text()) === "sign in");
}
{
  const w = await primed();
  w.advance(MIN);
  w.setRespond(() => "fail");
  await w.navigate("/history"); // the server looks down now
  await w.settle();
  const res = await w.navigate("/");
  check("server looks down: the offline path (marked saved copy)", !isEarly(res) && timing(res).startsWith("tvlog-saved"), timing(res));
}

console.log("background refresh outcomes");
{
  const w = await primed();
  w.advance(10 * MIN);
  w.setRespond(() => page(null, "sign in"));
  const res = await w.navigate("/", "c4");
  check("signed out elsewhere: still opens early", isEarly(res));
  await w.settle();
  const replies = w.message({ type: "home-hello" }, "c4");
  check("...the page is told to reload", JSON.stringify(replies) === '[{"type":"tvlog:home-reload"}]', replies);
  const userCaches = (await w.caches.keys()).filter((k) => k.startsWith("tvlog-u-"));
  check("...every saved page of the account is gone", userCaches.length === 0, userCaches);
  w.reset();
  const again = await w.navigate("/");
  check("...and the reload goes to the network", !isEarly(again) && (await again!.text()) === "sign in");
}
{
  const w = await primed();
  w.advance(10 * MIN);
  w.setRespond(() => page(ACCT_B, "home B"));
  await w.navigate("/", "c5");
  await w.settle();
  check("another account's home behind the copy: reload", JSON.stringify(w.message({ type: "home-hello" }, "c5")) === '[{"type":"tvlog:home-reload"}]');
  check("...A's caches are gone", !(await w.caches.keys()).some((k) => k.startsWith(`tvlog-u-${ACCT_A}`)));
}
{
  const w = await primed();
  w.advance(10 * MIN);
  w.setRespond(() => basic(new Response(null, { status: 200 }), "opaqueredirect"));
  await w.navigate("/", "c6");
  await w.settle();
  check("a redirect behind the copy: reload", JSON.stringify(w.message({ type: "home-hello" }, "c6")) === '[{"type":"tvlog:home-reload"}]');
  w.setRespond(() => page(ACCT_A, "home v3"));
  check("...and the reload goes to the network", !isEarly(await w.navigate("/")));
}
{
  const w = await primed();
  w.advance(10 * MIN);
  w.setRespond(() => "fail");
  await w.navigate("/", "c7");
  await w.settle();
  const replies = w.message({ type: "home-hello" }, "c7") as { type: string; savedAt: number }[];
  check("unreachable behind the copy: the offline line", replies.length === 1 && replies[0].type === "tvlog:saved" && replies[0].savedAt > 0, replies);
}
{
  const w = await primed();
  w.advance(10 * MIN);
  w.setRespond(() => basic(new Response("oops", { status: 500, headers: { "content-type": "text/html" } })));
  await w.navigate("/", "c8");
  await w.settle();
  check("a server error behind the copy: nothing said", w.message({ type: "home-hello" }, "c8").length === 0);
}

// --- page side -------------------------------------------------------------

console.log("home clock");
{
  let t = 1_000_000;
  const clock = createHomeClock(() => t);
  check("an early document's first render is as old as its copy", clock.seenAt(42, t - 10 * MIN) === t - 10 * MIN);
  check("...and stale", homeIsStale(clock.seenAt(42, t - 10 * MIN), t));
  t += MIN;
  check("a later render is current when first seen", clock.seenAt(43, t - 10 * MIN) === t);
  check("...and not stale yet", !homeIsStale(clock.seenAt(43, null), t + HOME_REFRESH_MS));
  check("...stale past 5 minutes", homeIsStale(clock.seenAt(43, null), t + HOME_REFRESH_MS + 1));
  const plain = createHomeClock(() => t);
  check("a network document: current when seen", plain.seenAt(7, null) === t);
}

if (failures) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nall home cache checks passed");
