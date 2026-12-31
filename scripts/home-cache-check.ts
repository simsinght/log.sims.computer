/**
 * Offline checks for opening the home from its saved copy
 * (public/sw.js "The home opens from its saved copy", docs/client.md
 * "Offline"), with the real worker script run in a VM against fake caches,
 * clients and fetch:
 *  - a saved home younger than 5 minutes opens at once, with no request;
 *  - older, it opens at once and one background request refreshes the
 *    saved copy, then tells the page (on its hello, or when it comes);
 *  - never early: no copy, other paths or a query, a copy older than the
 *    max age, from another build, from before this device's last write;
 *  - signed out or another account behind an early copy: the copy goes and
 *    the page reloads; server unreachable: the offline line.
 *  - the own profile's navigation payload (the profile button): the same
 *    rules, never for a refresh of the profile itself;
 *  - writes offline: "not saved" and a toast; a catch-up dry run (a read
 *    sent as a POST, marked x-tvlog-dry-run) is not a write: untouched, no
 *    toast, not this device's last write;
 *  - optimized images: TMDB never re-fetched, avatars after a week, bounded
 *    by count and bytes, least recently used out first.
 *  - TMDB images drawn straight from its CDN: asked again as CORS (an opaque
 *    answer is never saved), the same cache rules, gone at sign-out.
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
const TYPED = new WeakMap<Response, string>();
Object.defineProperty(Response.prototype, "type", {
  get(this: Response) {
    return TYPED.get(this) ?? (OPAQUE.has(this) ? "opaqueredirect" : "basic");
  },
});
function basic(res: Response, type = "basic"): Response {
  if (type === "opaqueredirect") OPAQUE.add(res);
  else if (type !== "basic") TYPED.set(res, type);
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

type Responder = (url: string, init?: FetchInit) => Response | Promise<Response> | "fail";
type FetchInit = { mode?: string; credentials?: string; headers?: Record<string, string> };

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
  const inits: (FetchInit | undefined)[] = [];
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
    fetch: async (req: string | { url: string }, init?: FetchInit) => {
      const url = typeof req === "string" ? req : req.url;
      fetched.push(url);
      inits.push(init);
      const r = await respond(url, init);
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
  const write = (p: string, headers: Record<string, string> = {}) =>
    dispatch("fetch", {
      request: { url: ORIGIN + p, method: "POST", mode: "cors", headers: new Headers(headers) },
      clientId: "c1",
    });
  const payload = (p: string, from = "/", clientId = "c1") =>
    dispatch("fetch", {
      request: { url: ORIGIN + p, method: "GET", mode: "cors", headers: new Headers({ rsc: "1" }), referrer: ORIGIN + from },
      clientId,
    });
  const image = (src: string, w = 384) =>
    dispatch("fetch", {
      request: { url: `${ORIGIN}/_next/image?url=${encodeURIComponent(src)}&w=${w}&q=75`, method: "GET", mode: "no-cors", headers: new Headers() },
      clientId: "c1",
    });
  // An <img> asking TMDB's CDN directly (no-cors, as a plain img does).
  const direct = (src: string, accept = "image/webp,image/avif,image/png,image/svg+xml,image/*;q=0.8,*/*;q=0.5") =>
    dispatch("fetch", {
      request: { url: src, method: "GET", mode: "no-cors", headers: new Headers({ accept }) },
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
  const activate = async () => {
    await dispatch("activate", {});
    await settle();
  };
  return {
    caches,
    fetched,
    posted,
    settle,
    activate,
    navigate,
    payload,
    image,
    direct,
    inits,
    write,
    message,
    setRespond: (r: Responder) => (respond = r),
    advance: (ms: number) => (now += ms),
    reset: () => {
      fetched.length = 0;
      inits.length = 0;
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
  const out = await w.write("/api/auth/logout").then(
    (r) => r,
    (e: unknown) => e,
  );
  await w.settle();
  check("sign-out that can't be sent: a network error to the page", out instanceof TypeError, out);
  check("...no 'not saved' toast", w.posted.length === 0, w.posted);
  w.setRespond(() => page(ACCT_A, "home v2"));
  const res = await w.navigate("/");
  check("...still signed in: the saved home stays and opens early", isEarly(res) && (await res!.text()) === "home v1");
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

console.log("writes and dry runs");
{
  const w = await primed();
  w.advance(MIN);
  w.setRespond(() => "fail");
  const res = await w.write("/api/log");
  await w.settle();
  const body = res ? await res.json() : null;
  check("a write offline: 503 'not saved'", res?.status === 503 && body?.error === "You're offline — not saved", body);
  check("...and the page is told to toast it", w.posted.some((p) => (p.message as { type?: string }).type === "tvlog:write-offline"), w.posted);
}
{
  const w = await primed();
  w.advance(MIN);
  w.setRespond(() => "fail");
  const res = await w.write("/api/log/catch-up", { "X-Tvlog-Dry-Run": "1" });
  await w.settle();
  check("a dry run offline is left to the network (no 'not saved' answer)", res === undefined, res?.status);
  check("...no toast", w.posted.length === 0, w.posted);
  check("...nothing sent from the worker", w.fetched.length === 0, w.fetched);
  w.setRespond(() => page(ACCT_A, "home v2"));
  const home = await w.navigate("/");
  check("...and the saved home still opens early (not a write)", isEarly(home) && (await home!.text()) === "home v1");
}
{
  const w = await primed();
  w.advance(MIN);
  w.setRespond(() => basic(new Response("{}", { status: 200, headers: { "content-type": "application/json" } })));
  await w.write("/api/log/catch-up", { "X-Tvlog-Dry-Run": "1" });
  await w.settle();
  w.advance(MIN);
  w.setRespond(() => page(ACCT_A, "home v2"));
  const home = await w.navigate("/");
  check("a dry run online is not this device's last write: the home opens early", isEarly(home) && (await home!.text()) === "home v1");
  w.reset();
  w.setRespond(() => basic(new Response("{}", { status: 200, headers: { "content-type": "application/json" } })));
  await w.write("/api/log/catch-up");
  await w.settle();
  w.advance(MIN);
  w.setRespond(() => page(ACCT_A, "home after catch-up"));
  const after = await w.navigate("/");
  check("...the real catch-up is: the home goes to the network", !isEarly(after) && (await after!.text()) === "home after catch-up");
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

// The home's redirect() under app/loading.tsx comes back as a 200 with the
// skeleton and the redirect in the stream, stamped by the middleware (the
// cookie unseals; its OAuth session is gone): exactly what Next 15.5 sends
// for "/" then. Saved and opened early, it looped "/" -> /api/auth/expired
// -> "/" (production, Dec 31: ~470 rounds in 5 minutes, signed in again
// or not, until the app was deleted from the home screen).
const STREAMED_REDIRECT_HOME =
  '<!DOCTYPE html><html><head><meta id="__next-page-redirect" http-equiv="refresh" content="1;url=/api/auth/expired"/></head>' +
  '<body><div class="animate-pulse"></div><script>self.__next_f.push([1,"NEXT_REDIRECT;replace;/api/auth/expired;307;"])</script></body></html>';

console.log("streamed redirects are never saved");
{
  const w = makeWorker();
  w.setRespond(() => page(ACCT_A, STREAMED_REDIRECT_HOME));
  const res = await w.navigate("/");
  await w.settle();
  check("the redirect reaches the page as it came", (await res!.text()) === STREAMED_REDIRECT_HOME);
  w.reset();
  w.setRespond(() => page(ACCT_A, "home v1"));
  const next = await w.navigate("/");
  await w.settle();
  check("...was not saved: the next open goes to the network", !isEarly(next) && w.fetched.length === 1, w.fetched);
  check("...and gets the real home", (await next!.text()) === "home v1");
}
{
  const w = await primed();
  w.advance(10 * MIN);
  w.setRespond(() => page(ACCT_A, STREAMED_REDIRECT_HOME));
  await w.navigate("/", "c9");
  await w.settle();
  check(
    "a streamed redirect behind an early copy: reload",
    JSON.stringify(w.message({ type: "home-hello" }, "c9")) === '[{"type":"tvlog:home-reload"}]',
  );
  w.reset();
  const again = await w.navigate("/");
  await w.settle();
  check("...the copy is gone: the reload goes to the network", !isEarly(again) && w.fetched.length === 1, w.fetched);
}
{
  // A copy an earlier worker saved: the new worker drops it when it activates.
  const w = makeWorker();
  w.setRespond(() => page(ACCT_A, "home v1"));
  await w.navigate("/");
  await w.settle();
  const pages = await w.caches.open(`tvlog-u-${ACCT_A}-pages`);
  const saved = (await pages.match(`${ORIGIN}/`))!;
  const headers = new Headers(saved.headers);
  await pages.put(`${ORIGIN}/`, new Response(STREAMED_REDIRECT_HOME, { status: 200, headers }));
  await w.activate();
  w.reset();
  w.setRespond(() => page(ACCT_A, "home v2"));
  const res = await w.navigate("/");
  check("a streamed redirect saved before: gone once the worker activates", !isEarly(res) && (await res!.text()) === "home v2");
}

// A home rendered while the account's Popfeed shelves were first being
// read (src/app/page.tsx renders the marker; HomeFreshness refreshes the
// page itself once): saved, never opened early, replaced by the next open.
const PENDING_HOME = '<!DOCTYPE html><html><body><div id="tvlog-home-pending" hidden=""></div><main>home pending</main></body></html>';

console.log("a home rendered while the account's sources were pending");
{
  const w = makeWorker();
  w.setRespond(() => page(ACCT_A, PENDING_HOME));
  const res = await w.navigate("/");
  await w.settle();
  check("it reaches the page as it came", (await res!.text()) === PENDING_HOME);
  const pages = await w.caches.open(`tvlog-u-${ACCT_A}-pages`);
  check("...and is saved (a real home: offline still has it)", (await (await pages.match(`${ORIGIN}/`))?.text()) === PENDING_HOME);
  w.reset();
  w.advance(1 * MIN);
  w.setRespond(() => page(ACCT_A, "home v1"));
  const next = await w.navigate("/");
  await w.settle();
  check("...but never opened early, even 1 minute on: the next open goes to the network", !isEarly(next) && w.fetched.length === 1, w.fetched);
  check("...gets the real home", (await next!.text()) === "home v1");
  w.reset();
  w.advance(1 * MIN);
  const third = await w.navigate("/");
  await w.settle();
  check("...which replaced the saved copy: it opens early again, no request", isEarly(third) && w.fetched.length === 0 && (await third!.text()) === "home v1", w.fetched);
}
{
  // Behind an early copy, the background request finds a pending home:
  // saved, the page told once to refresh in place (one request in all).
  const w = await primed();
  w.advance(10 * MIN);
  w.setRespond(() => page(ACCT_A, PENDING_HOME));
  await w.navigate("/", "c7");
  await w.settle();
  check("a pending home behind an early copy: one background request, the page told once", w.fetched.length === 1 && JSON.stringify(w.message({ type: "home-hello" }, "c7")) === '[{"type":"tvlog:home-fresh"}]', w.fetched);
  check("...told only once", JSON.stringify(w.message({ type: "home-hello" }, "c7")) === "[]");
  w.reset();
  w.setRespond(() => page(ACCT_A, "home v2"));
  const again = await w.navigate("/");
  await w.settle();
  check("...the next open is not that pending copy: the network", !isEarly(again) && w.fetched.length === 1 && (await again!.text()) === "home v2");
}
{
  // Offline: the pending copy is still the offline home.
  const w = makeWorker();
  w.setRespond(() => page(ACCT_A, PENDING_HOME));
  await w.navigate("/");
  await w.settle();
  w.reset();
  w.setRespond(() => "fail");
  const res = await w.navigate("/");
  await w.settle();
  check("offline: the saved pending home is served", (await res!.text()) === PENDING_HOME);
}

// --- own profile payload ---------------------------------------------------

function rsc(acct: string | null, body: string, build = BUILD): Response {
  const headers: Record<string, string> = { "content-type": "text/x-component" };
  if (acct) {
    headers["x-tvlog-acct"] = acct;
    headers["x-tvlog-build"] = build;
  }
  return basic(new Response(body, { status: 200, headers }));
}
const PROFILE = "/profile?_rsc=k1";
const fromCacheOf = (res: Response | undefined) => res?.headers.get("x-tvlog-from-cache") ?? "";

async function primedProfile() {
  const w = await primed();
  w.setRespond((u) => (u.includes("/profile") ? rsc(ACCT_A, "profile v1") : page(ACCT_A, "home")));
  const res = await w.payload(PROFILE);
  await w.settle();
  check("first profile tap goes to the network", w.fetched.length === 1 && fromCacheOf(res) === "" && (await res!.text()) === "profile v1");
  w.reset();
  return w;
}

console.log("own profile");
{
  const w = await primedProfile();
  w.advance(2 * MIN);
  const res = await w.payload(PROFILE);
  await w.settle();
  check("a 2-minute-old profile opens at once, no request", fromCacheOf(res) === "early" && w.fetched.length === 0 && (await res!.text()) === "profile v1");
}
{
  const w = await primedProfile();
  w.advance(10 * MIN);
  w.setRespond(() => rsc(ACCT_A, "profile v2"));
  const res = await w.payload(PROFILE, "/", "c9");
  check("a 10-minute-old profile opens at once", fromCacheOf(res) === "early" && (await res!.text()) === "profile v1");
  await w.settle();
  await new Promise((r) => setTimeout(r, 0));
  check("...one background request", w.fetched.length === 1);
  check(
    "...and the page is told to refresh /profile",
    w.posted.length === 1 && w.posted[0].clientId === "c9" && JSON.stringify(w.posted[0].message) === '{"type":"tvlog:page-fresh","path":"/profile"}',
    w.posted,
  );
  w.reset();
  const again = await w.payload(PROFILE);
  check("...the saved copy was refreshed", fromCacheOf(again) === "early" && (await again!.text()) === "profile v2" && w.fetched.length === 0);
}
{
  const w = await primedProfile();
  w.advance(MIN);
  w.setRespond(() => rsc(ACCT_A, "profile refreshed"));
  const res = await w.payload(PROFILE, "/profile");
  check("a refresh of the profile itself goes to the network", fromCacheOf(res) === "" && (await res!.text()) === "profile refreshed");
}
{
  const w = await primedProfile();
  w.setRespond(() => rsc(ACCT_A, "history"));
  await w.payload("/history?_rsc=k1");
  await w.settle();
  const res = await w.payload("/history?_rsc=k1");
  check("other pages' payloads stay network-first", fromCacheOf(res) === "" && w.fetched.length === 2);
}
{
  const w = await primedProfile();
  w.advance(MIN);
  w.setRespond(() => basic(new Response("{}", { status: 200, headers: { "content-type": "application/json" } })));
  await w.write("/api/favorite");
  await w.settle();
  w.advance(1000);
  w.setRespond(() => rsc(ACCT_A, "profile after write"));
  const res = await w.payload(PROFILE);
  await w.settle();
  check("after this device's write the profile goes to the network", fromCacheOf(res) === "" && (await res!.text()) === "profile after write");
  w.reset();
  check("...and the copy saved after it opens early again", fromCacheOf(await w.payload(PROFILE)) === "early");
}
{
  const w = await primedProfile();
  w.advance(3 * DAY + MIN);
  w.setRespond(() => rsc(ACCT_A, "profile new"));
  check("a profile copy older than 3 days goes to the network", fromCacheOf(await w.payload(PROFILE)) === "");
}
{
  const w = await primedProfile();
  w.message({ type: "account", key: ACCT_B });
  await w.settle();
  w.setRespond(() => rsc(ACCT_B, "profile B"));
  const res = await w.payload(PROFILE);
  check("another account: A's profile is never served", fromCacheOf(res) === "" && (await res!.text()) === "profile B");
}
{
  const w = await primedProfile();
  w.advance(MIN);
  w.setRespond(() => page(ACCT_A, "history b2", "b2"));
  await w.navigate("/history");
  await w.settle();
  w.setRespond(() => rsc(ACCT_A, "profile b2", "b2"));
  check("a profile copy from the previous build goes to the network", fromCacheOf(await w.payload(PROFILE)) === "");
}
{
  const w = await primedProfile();
  w.advance(10 * MIN);
  w.setRespond(() => {
    const r = rsc(null, "sign in");
    Object.defineProperty(r, "redirected", { value: true });
    return r;
  });
  await w.payload(PROFILE, "/", "c10");
  await w.settle();
  await new Promise((r) => setTimeout(r, 0));
  check("signed out behind the copy: the page reloads", JSON.stringify(w.posted.map((p) => p.message)) === '[{"type":"tvlog:page-reload"}]', w.posted);
  w.reset();
  w.setRespond(() => rsc(ACCT_A, "profile again"));
  check("...and the copy is gone", fromCacheOf(await w.payload(PROFILE)) === "");
}

// --- images ------------------------------------------------------------------

const TMDB = (n: number) => `https://image.tmdb.org/t/p/w342/poster${n}.jpg`;
const AVATAR = "https://cdn.bsky.app/img/avatar/plain/did:plc:x/bafkcid@jpeg";
const img = (bytes = 1000) => basic(new Response(new Uint8Array(bytes), { status: 200, headers: { "content-type": "image/webp" } }));

console.log("images");
{
  const w = await primed();
  w.setRespond(() => img());
  await w.image(TMDB(1));
  await w.image(AVATAR);
  await w.settle();
  w.reset();
  w.advance(8 * DAY);
  await w.image(TMDB(1));
  await w.image(AVATAR);
  await w.settle();
  check("after 8 days: the TMDB image is not fetched again, the avatar is (once)", w.fetched.length === 1 && w.fetched[0].includes("cdn.bsky.app"), w.fetched);
  w.reset();
  w.advance(DAY);
  await w.image(TMDB(1));
  await w.settle();
  check("...a year-old TMDB image still served from the cache", w.fetched.length === 0);
}
{
  const w = await primed();
  w.setRespond(() => img(100 * 1024));
  for (let i = 0; i < 1700; i++) await w.image(TMDB(i));
  await w.settle();
  await new Promise((r) => setTimeout(r, 3100));
  await w.settle();
  const cacheName = [...w.caches.stores.keys()].find((k) => k.endsWith("-img"))!;
  const left = await (await w.caches.open(cacheName)).keys();
  check("bytes are bounded: 1700 x 100 KB keeps the newest 150 MB", left.length === 1536 && left.at(-1)!.url.includes("poster1699"), left.length);
}
{
  const w = await primed();
  w.setRespond(() => img(10));
  for (let i = 0; i < 2005; i++) await w.image(TMDB(i));
  w.advance(2 * DAY);
  await w.image(TMDB(10)); // a hit older than a day: touched to the back
  await w.settle();
  await new Promise((r) => setTimeout(r, 3100));
  await w.settle();
  const cacheName = [...w.caches.stores.keys()].find((k) => k.endsWith("-img"))!;
  const urls = (await (await w.caches.open(cacheName)).keys()).map((r) => decodeURIComponent(r.url));
  check("count is bounded at 2000", urls.length === 2000, urls.length);
  check("...the oldest unused go first, a recently used one moves to the back", !urls.some((u) => u.includes("poster1.jpg")) && urls.at(-1)!.includes("poster10.jpg"), urls.slice(-2));
}

console.log("images: the cache never fails an image");
{
  const w = await primed();
  w.setRespond(() => img(500));
  const put = FakeCache.prototype.put;
  FakeCache.prototype.put = async () => {
    throw new DOMException("quota", "QuotaExceededError");
  };
  const res = await w.image(TMDB(1)).catch(() => undefined);
  await w.settle();
  FakeCache.prototype.put = put;
  check("storage full: the network image still reaches the page", res?.status === 200 && (await res.arrayBuffer()).byteLength === 500, res?.status);
}
{
  const w = await primed();
  w.setRespond(() => img(500));
  const match = FakeCaches.prototype.match;
  FakeCaches.prototype.match = async () => {
    throw new TypeError("cache unreadable");
  };
  const res = await w.image(TMDB(1)).catch(() => undefined);
  await w.settle();
  FakeCaches.prototype.match = match;
  check("cache unreadable: the network image still reaches the page", res?.status === 200 && (await res.arrayBuffer()).byteLength === 500, res?.status);
}
{
  const w = await primed();
  w.setRespond(() => img(500));
  await w.image(TMDB(1));
  await w.settle();
  const cacheName = [...w.caches.stores.keys()].find((k) => k.endsWith("-img"))!;
  const cache = await w.caches.open(cacheName);
  const key = (await cache.keys())[0].url;
  const unreadable = () =>
    new Response(
      new ReadableStream({
        pull(c) {
          c.error(new TypeError("body gone"));
        },
      }),
      { status: 200, headers: { "content-type": "image/webp", "x-tvlog-saved-at": String(Date.now()) } },
    );
  cache.entries.set(key, unreadable());
  w.reset();
  const res = await w.image(TMDB(1)).catch(() => undefined);
  const body = res ? await res.arrayBuffer().catch(() => null) : null;
  await w.settle();
  check("a saved copy whose bytes can't be read: fetched from the network instead", w.fetched.length === 1 && body?.byteLength === 500, w.fetched);
  const again = await cache.match(key);
  check("...and saved again whole", (await again!.arrayBuffer().catch(() => new ArrayBuffer(0))).byteLength === 500);
  cache.entries.set(key, new Response(new Uint8Array(0), { status: 200, headers: { "content-type": "image/webp", "x-tvlog-saved-at": String(Date.now()) } }));
  w.reset();
  const res2 = await w.image(TMDB(1));
  await w.settle();
  check("an empty saved copy: fetched again", w.fetched.length === 1 && (await res2!.arrayBuffer()).byteLength === 500, w.fetched);
  w.reset();
  const res3 = await w.image(TMDB(1));
  check("a good saved copy: served without a request", w.fetched.length === 0 && (await res3!.arrayBuffer()).byteLength === 500, w.fetched);
}

console.log("images straight from TMDB's CDN");
{
  const tmdbImg = (bytes = 800, type = "image/webp") =>
    basic(new Response(new Uint8Array(bytes), { status: 200, headers: { "content-type": type } }), "cors");
  const w = await primed();
  const SRC = "https://image.tmdb.org/t/p/w500/abc.jpg";
  w.setRespond(() => tmdbImg());
  const first = await w.direct(SRC, "image/webp,*/*;q=0.8");
  await w.settle();
  const init = w.inits[0];
  check("first view: fetched from TMDB once, as CORS without cookies", w.fetched.length === 1 && w.fetched[0] === SRC && init?.mode === "cors" && init?.credentials === "omit", w.inits);
  check("...with the image's own Accept (TMDB sends WebP by it)", init?.headers?.accept === "image/webp,*/*;q=0.8", init);
  check("...and the page gets the image", first?.status === 200 && (await first.arrayBuffer()).byteLength === 800);
  const cacheName = [...w.caches.stores.keys()].find((k) => k.endsWith("-img"))!;
  check("...saved in the account's image cache", !!cacheName && (await (await w.caches.open(cacheName)).keys()).some((r) => r.url === SRC));
  w.reset();
  w.advance(400 * DAY);
  const again = await w.direct(SRC);
  await w.settle();
  check("second view (a year on): no request, served from the cache", w.fetched.length === 0 && again?.status === 200 && (await again.arrayBuffer()).byteLength === 800, w.fetched);
  w.reset();
  w.setRespond(() => "fail");
  const offline = await w.direct(SRC);
  check("offline: still drawn from the cache", offline?.status === 200 && (await offline.arrayBuffer()).byteLength === 800 && w.fetched.length === 0);
  const missing = await w.direct("https://image.tmdb.org/t/p/w500/never-seen.jpg").catch(() => "error");
  check("offline and never seen: a plain network error (the page draws the placeholder)", missing === "error");
  w.reset();
  w.setRespond(() => tmdbImg());
  const longAccept = await w.direct("https://image.tmdb.org/t/p/w92/long.jpg", "image/webp," + "x".repeat(200));
  await w.settle();
  check("an Accept too long to send without a preflight: a short WebP-first one instead", longAccept?.status === 200 && w.inits[0]?.headers?.accept === "image/webp,image/*;q=0.8,*/*;q=0.5", w.inits[0]);
}
{
  const w = await primed();
  const SRC = "https://image.tmdb.org/t/p/w342/fallback.jpg";
  // The CORS ask fails (TMDB dropping its header, say); the page's own
  // no-cors request then answers opaque.
  w.setRespond((_url, init) => (init?.mode === "cors" ? "fail" : basic(new Response(new Uint8Array(300), { status: 200, headers: { "content-type": "image/webp" } }), "opaque")));
  const res = await w.direct(SRC);
  await w.settle();
  check("CORS refused: the page's own request goes out and its answer reaches the page", w.fetched.length === 2 && res?.status === 200, w.fetched);
  const cacheName = [...w.caches.stores.keys()].find((k) => k.endsWith("-img"));
  check("...an opaque answer is never saved", !cacheName || (await (await w.caches.open(cacheName)).keys()).length === 0);
}
{
  const w = await primed();
  const SRC = "https://image.tmdb.org/t/p/w300/fail.jpg";
  w.setRespond(() => basic(new Response(new Uint8Array(500), { status: 200, headers: { "content-type": "image/webp" } }), "cors"));
  const put = FakeCache.prototype.put;
  FakeCache.prototype.put = async () => {
    throw new DOMException("quota", "QuotaExceededError");
  };
  const res = await w.direct(SRC).catch(() => undefined);
  await w.settle();
  FakeCache.prototype.put = put;
  check("storage full: the TMDB image still reaches the page", res?.status === 200 && (await res.arrayBuffer()).byteLength === 500, res?.status);
  const match = FakeCaches.prototype.match;
  FakeCaches.prototype.match = async () => {
    throw new TypeError("cache unreadable");
  };
  const res2 = await w.direct(SRC).catch(() => undefined);
  await w.settle();
  FakeCaches.prototype.match = match;
  check("cache unreadable: the TMDB image still reaches the page", res2?.status === 200 && (await res2.arrayBuffer()).byteLength === 500, res2?.status);
  w.reset();
  w.setRespond(() => basic(new Response("not found", { status: 404, headers: { "content-type": "text/html" } }), "cors"));
  await w.direct("https://image.tmdb.org/t/p/w300/missing.jpg");
  await w.settle();
  w.reset();
  w.setRespond(() => "fail");
  const gone = await w.direct("https://image.tmdb.org/t/p/w300/missing.jpg").catch(() => "error");
  check("a 404 from TMDB is not saved", gone === "error");
}
{
  const w = await primed();
  w.setRespond(() => basic(new Response(new Uint8Array(100), { status: 200, headers: { "content-type": "image/webp" } }), "cors"));
  check("other TMDB paths and other origins: left to the browser", (await w.direct("https://image.tmdb.org/robots.txt")) === undefined && (await w.direct("https://example.com/t/p/w92/a.jpg")) === undefined && w.fetched.length === 0);
  await w.direct("https://image.tmdb.org/t/p/w92/a.jpg");
  await w.settle();
  w.message({ type: "account", key: null });
  await w.settle();
  check("sign-out: the saved TMDB images go with the account's caches", ![...w.caches.stores.keys()].some((k) => k.endsWith("-img")), [...w.caches.stores.keys()]);
  w.reset();
  const signedOut = await w.direct("https://image.tmdb.org/t/p/w92/a.jpg");
  await w.settle();
  check("signed out: fetched and drawn, nothing saved", signedOut?.status === 200 && w.fetched.length === 1 && ![...w.caches.stores.keys()].some((k) => k.endsWith("-img")));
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
