// tvlog service worker: installability, an offline floor, and read-only saved
// copies of recently visited pages for when the server can't be reached.
// Design and rules: docs/client.md "Offline". In short:
//
//   - Online behaviour is unchanged: pages and payloads are network-first and
//     the network answer always wins when it arrives. A saved copy is served
//     only when the network fails, answers with a gateway error (Cloudflare
//     52x while the NAS is down), or (documents only, when a saved copy
//     exists) takes longer than NAV_TIMEOUT_MS.
//   - Saved pages belong to one account. The middleware stamps signed-in
//     responses with an opaque account key (x-tvlog-acct) and the build id
//     (x-tvlog-build); only stamped responses are saved, into caches named
//     after the account. Sign-out (seen as POST /api/auth/logout reaching
//     the server, or told by the page) or a different account wipes every
//     per-account cache.
//   - The one exception to network-first is the home ("/", the PWA's start
//     URL): a saved copy of it opens at once when it is at most
//     HOME_MAX_AGE_MS old, from the current build, for the current account,
//     newer than this device's last write, and not one rendered while the
//     account's other sources were first being read (HOME_PENDING). Older than HOME_FRESH_MS, one
//     background request fetches the home again (saved for next time) and the
//     page is told to refresh itself in place. The own profile ("/profile")
//     follows the same rules for the payload a client navigation to it
//     fetches (the profile button), not for a refresh of the profile itself.
//   - Never cached: /api/*, /login, non-GET, redirects, errors, cross-origin
//     (except TMDB's image CDN, below), Next prefetches.
//   - A POST marked x-tvlog-dry-run (the catch-up route's dry run: a read
//     sent as a POST) is not a write: not touched, not counted as one.
//
// No cookies are read here; the worker only sees response headers.

const VERSION = "v3";
const OFFLINE_URL = "/offline.html";
const OFFLINE_CACHE = `tvlog-offline-${VERSION}`;
const STATIC_CACHE = "tvlog-static";
const META_CACHE = "tvlog-meta";
const META_KEY = "/__tvlog/meta";
const USER_PREFIX = "tvlog-u-"; // tvlog-u-<acct>-pages | -img | -rsc-<build>
const SAVED_LIST_PATH = "/__tvlog/saved-pages";

const ACCOUNT_HEADER = "x-tvlog-acct";
const BUILD_HEADER = "x-tvlog-build";
const SAVED_AT_HEADER = "x-tvlog-saved-at";
const SENT_AT_HEADER = "x-tvlog-sent-at"; // documents: when their request was sent
const TAG_HEADER = "x-tvlog-tag"; // build tag on static entries
const FROM_CACHE_HEADER = "x-tvlog-from-cache";
// Set by the page on a POST that only reads (src/lib/client/catchUpDryRun.ts).
const DRY_RUN_HEADER = "x-tvlog-dry-run";
const ACCOUNT_RE = /^[0-9a-f]{16}$/;

const NAV_TIMEOUT_MS = 4000; // documents, only when a saved copy exists
const RSC_TIMEOUT_DOWN_MS = 2500; // payloads, only while the server looks down
const DOWN_WINDOW_MS = 30000; // "server looks down" after a failure this recent
const MAX_PAGES = 150;
const MAX_PAYLOADS = 300;
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
// Images: optimized ones (/_next/image) and TMDB's own sized copies drawn
// straight from its CDN (TMDB_IMAGE_ORIGIN), in one per-account cache. TMDB
// file paths are content hashes, so a TMDB image is never fetched again
// while saved; other sources (Bluesky avatars: CID URLs too, but kept
// moderate) are re-fetched in the background after IMAGE_REVALIDATE_MS.
// Bounded by count and bytes, least recently used first out (a hit older
// than IMAGE_TOUCH_MS moves to the back). Per account like the pages,
// though TMDB art is public: which posters a phone holds says what its
// owner watched, so sign-out takes them too. Typical entries: a poster or still
// 5-60 KB, a hero backdrop 80-190 KB, a lightbox poster 150-230 KB.
const MAX_IMAGES = 2000;
const MAX_IMAGE_BYTES = 150 * 1024 * 1024;
const TMDB_IMAGE_ORIGIN = "https://image.tmdb.org";
// The Accept sent with a TMDB fetch when the image request's own can't be
// forwarded: TMDB picks WebP or JPEG by it (WebP is about half the bytes).
const TMDB_ACCEPT = "image/webp,image/*;q=0.8,*/*;q=0.5";
const IMAGE_REVALIDATE_MS = 7 * 24 * 60 * 60 * 1000;
const IMAGE_TOUCH_MS = 24 * 60 * 60 * 1000;
const IMAGE_BYTES_PASS_MS = 10 * 60 * 1000; // the byte count is summed at most this often
const SIZE_HEADER = "x-tvlog-size";
// The home opens from its saved copy (see the header). Younger than
// HOME_FRESH_MS (next.config.ts staleTimes: the age a page may be reused in
// the app anyway) it is shown as is; older, it is refreshed behind it. Past
// HOME_MAX_AGE_MS the copy is too far off to show even briefly (episodes
// air, shows finish) and the home loads from the network as before.
const HOME_FRESH_MS = 5 * 60 * 1000;
const HOME_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;
// Statuses meaning "the server isn't there" (Cloudflare 52x/530 when the NAS
// is down or unreachable, a proxy's 502/504) — not app errors. tvlog's own
// routes never answer 502/504 (src/lib/apiErrors.ts), so these are always
// the gateway's.
const GATEWAY_STATUSES = new Set([502, 504, 520, 521, 522, 523, 524, 525, 526, 527, 530]);

// ---------------------------------------------------------------------------
// Meta state: whose pages may be served, and which builds are current.
// Persisted in the Cache API (the worker can be stopped at any time).

let metaPromise = null;
let lastFailureAt = 0;
let signedOutAt = 0; // responses to requests sent before this are never saved
let lastWriteAt = 0; // this device's last write (also kept in meta)
const savedDocsByClient = new Map(); // resultingClientId -> savedAt
const homeByClient = new Map(); // resultingClientId -> early home refresh state

function loadMeta() {
  if (!metaPromise) {
    metaPromise = caches
      .open(META_CACHE)
      .then((c) => c.match(META_KEY))
      .then((r) => (r ? r.json() : null))
      .catch(() => null)
      .then((m) => ({ account: null, build: null, prevBuild: null, lastWriteAt: 0, ...(m || {}) }));
  }
  return metaPromise;
}

async function saveMeta(meta) {
  metaPromise = Promise.resolve(meta);
  const c = await caches.open(META_CACHE);
  await c.put(
    META_KEY,
    new Response(JSON.stringify(meta), { headers: { "content-type": "application/json" } }),
  );
}

const pagesCache = (acct) => `${USER_PREFIX}${acct}-pages`;
const imagesCache = (acct) => `${USER_PREFIX}${acct}-img`;
const payloadCache = (acct, build) => `${USER_PREFIX}${acct}-rsc-${build}`;

async function wipeUserCaches() {
  const keys = await caches.keys();
  await Promise.all(keys.filter((k) => k.startsWith(USER_PREFIX)).map((k) => caches.delete(k)));
  savedDocsByClient.clear();
}

// Serialised so concurrent responses/messages can't interleave a wipe and a save.
let stateQueue = Promise.resolve();
function enqueue(task) {
  stateQueue = stateQueue.then(task).catch(() => {});
  return stateQueue;
}

function setAccount(account) {
  if (account === null) signedOutAt = Date.now();
  return enqueue(async () => {
    const meta = await loadMeta();
    if (meta.account === account) return;
    // A different account, or none: nothing saved for anyone may remain.
    // Readers see the new account at once, before the wipe finishes.
    const next = { ...meta, account };
    metaPromise = Promise.resolve(next);
    await wipeUserCaches();
    await saveMeta(next);
  });
}

// A write (any non-GET but a dry run) from this device: a saved home whose request was sent
// before it may not show it, so it is never opened early (see earlyHome).
function noteWrite() {
  const at = Date.now();
  lastWriteAt = Math.max(lastWriteAt, at);
  return enqueue(async () => {
    const meta = await loadMeta();
    if ((meta.lastWriteAt || 0) >= at) return;
    await saveMeta({ ...meta, lastWriteAt: at });
  });
}

// A response from a new build: keep the current and previous builds' assets
// and saved documents, drop payloads from any other build.
function noteBuild(build) {
  return enqueue(async () => {
    const meta = await loadMeta();
    if (!build || meta.build === build) return;
    const next = { ...meta, prevBuild: meta.build, build };
    await saveMeta(next);
    await pruneForBuilds(next);
  });
}

async function pruneForBuilds(meta) {
  const keep = new Set([meta.build, meta.prevBuild].filter(Boolean));
  keep.add("shell");
  // Assets fetched before the first build was known (the first visits).
  if (!meta.prevBuild) keep.add("unknown");
  const keys = await caches.keys();
  await Promise.all(
    keys
      .filter(
        (k) =>
          k.startsWith(USER_PREFIX) && k.includes("-rsc-") && !k.endsWith(`-rsc-${meta.build}`),
      )
      .map((k) => caches.delete(k)),
  );
  await deleteEntriesWhere(STATIC_CACHE, (res) => !keep.has(res.headers.get(TAG_HEADER)));
  for (const k of keys.filter((k) => k.startsWith(USER_PREFIX) && k.endsWith("-pages"))) {
    await deleteEntriesWhere(k, (res) => !keep.has(res.headers.get(BUILD_HEADER)));
  }
}

async function deleteEntriesWhere(cacheName, predicate) {
  if (!(await caches.has(cacheName))) return;
  const cache = await caches.open(cacheName);
  for (const req of await cache.keys()) {
    const res = await cache.match(req);
    if (!res || predicate(res)) await cache.delete(req);
  }
}

// Oldest-first eviction (Cache API keys come back in insertion order and a
// put replaces + appends), plus a max age.
async function trim(cacheName, max, maxAgeMs) {
  if (!(await caches.has(cacheName))) return;
  const cache = await caches.open(cacheName);
  const reqs = await cache.keys();
  let excess = reqs.length - max;
  for (const req of reqs) {
    if (excess > 0) {
      await cache.delete(req);
      excess--;
      continue;
    }
    if (!maxAgeMs) break;
    const res = await cache.match(req);
    const at = Number(res && res.headers.get(SAVED_AT_HEADER));
    if (!at || Date.now() - at > maxAgeMs) await cache.delete(req);
  }
}

const trimTimers = new Map();
function scheduleTrim(cacheName, max, maxAgeMs) {
  if (trimTimers.has(cacheName)) return;
  trimTimers.set(
    cacheName,
    setTimeout(() => {
      trimTimers.delete(cacheName);
      trim(cacheName, max, maxAgeMs).catch(() => {});
    }, 3000),
  );
}

function pruneAll() {
  return enqueue(async () => {
    const meta = await loadMeta();
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter(
          (k) =>
            k !== OFFLINE_CACHE &&
            k !== STATIC_CACHE &&
            k !== META_CACHE &&
            !(meta.account && k.startsWith(`${USER_PREFIX}${meta.account}-`)),
        )
        .map((k) => caches.delete(k)),
    );
    if (meta.build) await pruneForBuilds(meta);
    if (meta.account) {
      await dropStreamedRedirects(pagesCache(meta.account));
      await trim(pagesCache(meta.account), MAX_PAGES, MAX_AGE_MS);
      await trimImages(imagesCache(meta.account), true);
    }
  });
}

// ---------------------------------------------------------------------------
// Lifecycle: same as before this worker cached pages — a new worker takes
// over at once (skipWaiting + claim). Nothing here reloads pages.

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(OFFLINE_CACHE).then((cache) => cache.add(OFFLINE_URL)));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(pruneAll().then(() => self.clients.claim()));
});

// ---------------------------------------------------------------------------
// Messages from pages

self.addEventListener("message", (event) => {
  const data = event.data || {};
  if (data.type === "account") {
    // The root layout says who is signed in (null when signed out).
    const account = typeof data.key === "string" && ACCOUNT_RE.test(data.key) ? data.key : null;
    event.waitUntil(setAccount(account));
  } else if (data.type === "signout") {
    event.waitUntil(setAccount(null));
  } else if (data.type === "hello" && event.source) {
    const savedAt = savedDocsByClient.get(event.source.id);
    if (savedAt) event.source.postMessage({ type: "tvlog:saved", savedAt });
  } else if (data.type === "home-hello" && event.source) {
    // The home is listening: hand over its background refresh's outcome, or
    // send it when it comes (exactly once either way).
    const state = homeByClient.get(event.source.id);
    if (!state) return;
    if (state.done) {
      homeByClient.delete(event.source.id);
      if (state.message) event.source.postMessage(state.message);
    } else {
      state.listening = true;
    }
  }
});

function notify(clientId, message) {
  if (!clientId) return;
  self.clients
    .get(clientId)
    .then((c) => c && c.postMessage(message))
    .catch(() => {});
}

// ---------------------------------------------------------------------------
// Helpers

function markFailure() {
  lastFailureAt = Date.now();
}
function serverLooksDown() {
  return Date.now() - lastFailureAt < DOWN_WINDOW_MS;
}

function timeout(ms) {
  return new Promise((resolve) => setTimeout(() => resolve("timeout"), ms));
}

// The network attempt: resolves to the response, or null when the server
// can't be reached (network error or gateway status).
function tryNetwork(req) {
  return fetch(req).then(
    (res) => {
      if (GATEWAY_STATUSES.has(res.status)) {
        markFailure();
        return null;
      }
      lastFailureAt = 0;
      return res;
    },
    () => {
      markFailure();
      return null;
    },
  );
}

// A storable copy of a network response with our bookkeeping headers (and
// `body` when the response's own was already read).
function stamped(res, extra, body = res.body) {
  const headers = new Headers();
  for (const h of ["content-type", ACCOUNT_HEADER, BUILD_HEADER]) {
    const v = res.headers.get(h);
    if (v) headers.set(h, v);
  }
  for (const [k, v] of Object.entries(extra)) headers.set(k, v);
  return new Response(body, { status: res.status, statusText: res.statusText, headers });
}

// What the page gets when we answer from a saved copy: same body, tagged, with
// a Server-Timing entry the page reads for its own navigation.
function fromCache(res) {
  const headers = new Headers(res.headers);
  headers.set(FROM_CACHE_HEADER, "1");
  const savedAt = res.headers.get(SAVED_AT_HEADER) || "0";
  headers.set("server-timing", `tvlog-saved;desc="${savedAt}"`);
  return new Response(res.body, { status: 200, statusText: "OK", headers });
}

function savable(res) {
  return (
    res &&
    res.status === 200 &&
    res.type === "basic" &&
    !res.redirected &&
    !res.headers.has("set-cookie")
  );
}

// Signed-in page responses carry the account key; adopt it (a different key
// than the current one wipes the old account's caches first) and note the build.
async function accountFor(res, sentAt) {
  const acct = res.headers.get(ACCOUNT_HEADER);
  if (!acct || !ACCOUNT_RE.test(acct)) return null;
  // A response that was in flight across a sign-out must not re-adopt the
  // account that just signed out.
  if (sentAt <= signedOutAt) return null;
  await setAccount(acct);
  const build = res.headers.get(BUILD_HEADER);
  if (build) await noteBuild(build);
  return acct;
}

function pageKey(url) {
  const u = new URL(url);
  u.hash = "";
  u.searchParams.delete("_rsc");
  return u.toString();
}

async function savedPage(url) {
  const meta = await loadMeta();
  if (!meta.account) return undefined;
  // caches.match with cacheName never creates a cache (caches.open would).
  const res = await caches.match(pageKey(url), {
    cacheName: pagesCache(meta.account),
    ignoreVary: true,
  });
  if (!res) return undefined;
  const at = Number(res.headers.get(SAVED_AT_HEADER));
  if (!at || Date.now() - at > MAX_AGE_MS) return undefined;
  return res;
}

// ---------------------------------------------------------------------------
// Fetch routing

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (url.origin === TMDB_IMAGE_ORIGIN) {
    if (req.method === "GET" && url.pathname.startsWith("/t/p/") && !req.headers.has("range")) {
      event.respondWith(handleImage(event, true));
    }
    return;
  }
  if (url.origin !== self.location.origin) return;

  if (req.method !== "GET") {
    // A dry run only reads: it goes to the network untouched, so offline it
    // fails as a plain network error (the sheet that sent it handles that)
    // with no "not saved" answer or toast, and it is not this device's last
    // write (a saved home may still open early after it).
    if (req.headers.get(DRY_RUN_HEADER) === "1") return;
    if (url.pathname !== "/api/auth/logout") event.waitUntil(noteWrite());
    // File uploads go straight to the network, untouched: re-sending a
    // multipart body from a service worker (fetch(event.request)) loses or
    // mangles it on iOS Safari, and the server then fails with "Failed to
    // parse body as FormData". The Trakt import is the only upload.
    if (url.pathname === "/api/import") return;
    if (url.pathname.startsWith("/api/")) event.respondWith(handleWrite(event));
    return;
  }
  if (req.headers.has("range")) return;
  if (url.pathname.startsWith("/api/")) return; // never cached, never touched
  if (url.pathname === "/sw.js") return;

  if (url.pathname === SAVED_LIST_PATH) {
    event.respondWith(savedList());
    return;
  }
  if (req.mode === "navigate") {
    event.respondWith(handleNavigation(event, url));
    return;
  }
  if (req.headers.get("rsc") === "1") {
    // Prefetches are partial (up to loading.tsx): leave them alone entirely.
    if (req.headers.has("next-router-prefetch") || req.headers.has("next-router-segment-prefetch")) {
      return;
    }
    event.respondWith(handlePayload(event));
    return;
  }
  if (url.pathname.startsWith("/_next/static/")) {
    event.respondWith(handleStatic(event));
    return;
  }
  if (url.pathname === "/_next/image") {
    event.respondWith(handleImage(event, false));
    return;
  }
  if (
    url.pathname.startsWith("/icons/") ||
    url.pathname === "/icon.svg" ||
    url.pathname === "/apple-icon.png" ||
    url.pathname === "/manifest.webmanifest" ||
    url.pathname === OFFLINE_URL
  ) {
    event.respondWith(handleShell(event));
  }
});

// Writes (any non-GET /api call) always go to the network. If the device is
// offline we fail at once without sending anything; if the request can't
// reach the server we answer with a JSON error the existing callers already
// display, and ask the page to toast it. A request that reached the server is
// never cut short (it may have been saved).
async function handleWrite(event) {
  const req = event.request;
  const url = new URL(req.url);
  if (url.pathname === "/api/auth/logout") {
    // Wiped once the request reached the server (any answer: the session may
    // be gone), before the page sees it and leaves. One that could not be
    // sent fails as a network error and wipes nothing: still signed in, the
    // page says so and the saved pages stay.
    const res = await fetch(req);
    await setAccount(null);
    return res;
  }
  const offline = () => {
    markFailure();
    notify(event.clientId, { type: "tvlog:write-offline" });
    return new Response(JSON.stringify({ error: "You're offline — not saved" }), {
      status: 503,
      headers: { "content-type": "application/json", [FROM_CACHE_HEADER]: "offline" },
    });
  };
  // Always try: navigator.onLine can be wrong, and a write must never be
  // blocked by a guess. Any HTTP answer passes through untouched — the app's
  // own routes answer a failed PDS write with 503 (429 when the account's
  // server is limiting writes; never 502/504, which Cloudflare replaces: see
  // src/lib/apiErrors.ts) and their message must reach the page. Only a
  // request that could not be sent at all is "offline".
  try {
    const res = await fetch(req);
    // Again once it has landed: a home requested while it was in flight may
    // not show it either.
    event.waitUntil(noteWrite());
    return res;
  } catch {
    return offline();
  }
}

async function handleNavigation(event, url) {
  const early = await earlyHome(url).catch(() => null);
  if (early) return serveEarlyHome(event, early);
  const req = event.request;
  const saveable = url.pathname !== "/login";
  const sentAt = Date.now();
  // The request goes out first; the saved copy is looked up meanwhile (a
  // cache read on a phone can take tens of ms, and every page waited on it).
  // Redirects come back as opaque redirects and pass straight to the browser.
  const network = tryNetwork(req);
  const saved = saveable ? await savedPage(req.url) : undefined;

  const saveFrom = async (res) => {
    if (saveable) await saveDocument(req, res, sentAt);
  };

  const first = saved ? await Promise.race([network, timeout(NAV_TIMEOUT_MS)]) : await network;

  if (first && first !== "timeout") {
    event.waitUntil(saveFrom(first.clone()).catch(() => {}));
    return first;
  }

  if (saved) {
    if (first === "timeout") {
      markFailure();
      // The late answer still refreshes the saved copy, and tells the page so
      // it can refresh itself (it also polls while showing a saved copy).
      event.waitUntil(
        network
          .then((res) => {
            if (!res) return;
            notify(event.resultingClientId, { type: "tvlog:fresh-available" });
            return saveFrom(res);
          })
          .catch(() => {}),
      );
    }
    if (event.resultingClientId) {
      savedDocsByClient.set(event.resultingClientId, Number(saved.headers.get(SAVED_AT_HEADER)));
      if (savedDocsByClient.size > 50) {
        savedDocsByClient.delete(savedDocsByClient.keys().next().value);
      }
    }
    return fromCache(saved);
  }

  const offline = await caches.match(OFFLINE_URL);
  return offline || Response.error();
}

// A page that redirected after its first bytes were sent: Next answers 200
// with the loading skeleton and the redirect in the stream (a page's
// redirect() under a loading.tsx: the home's to /api/auth/expired when the
// cookie's session is gone, or to /api/welcome/start). It is a redirect, not
// a page. Saved as the home, it opened early on every launch, went to the
// redirect's target, back to "/" and the saved copy again, the skeleton
// flashing until the copy was 5 minutes old.
const STREAMED_REDIRECT = 'id="__next-page-redirect"';
// A home rendered while the account's other sources (its Popfeed shelves)
// were first being read (src/app/page.tsx): a real home, saved, but never
// opened early (its Next up is still loading, and the page refreshes itself
// once); the next launch loads from the network and saves that.
const HOME_PENDING = 'id="tvlog-home-pending"';
const PENDING_HEADER = "x-tvlog-pending";

// Saves the document; "redirect" for a streamed redirect (never saved).
async function saveDocument(req, res, sentAt) {
  if (!savable(res)) return null;
  if (!(res.headers.get("content-type") || "").includes("text/html")) return null;
  const html = await res.text();
  if (html.includes(STREAMED_REDIRECT)) return "redirect";
  const acct = await accountFor(res, sentAt);
  if (!acct) return null;
  const name = pagesCache(acct);
  const cache = await caches.open(name);
  const extra = { [SAVED_AT_HEADER]: String(Date.now()), [SENT_AT_HEADER]: String(sentAt) };
  if (html.includes(HOME_PENDING)) extra[PENDING_HEADER] = "1";
  await cache.put(pageKey(req.url), stamped(res, extra, html));
  scheduleTrim(name, MAX_PAGES, MAX_AGE_MS);
  return "saved";
}

// Streamed redirects an earlier worker saved (see STREAMED_REDIRECT): gone.
async function dropStreamedRedirects(cacheName) {
  if (!(await caches.has(cacheName))) return;
  const cache = await caches.open(cacheName);
  for (const req of await cache.keys()) {
    const res = await cache.match(req);
    if (!res || (await res.text()).includes(STREAMED_REDIRECT)) await cache.delete(req);
  }
}

// ---------------------------------------------------------------------------
// The home opens from its saved copy (stale-while-revalidate)

// The saved home, when it may be shown before the network answers: the
// current account's, from the current build (its scripts are the ones the
// payloads will match), requested after this device's last write, and at
// most HOME_MAX_AGE_MS old. Not while the server looks down: the offline
// path above serves the copy then, marked as such.
async function earlyHome(url) {
  if (url.pathname !== "/" || url.search !== "") return null;
  if (serverLooksDown()) return null;
  const meta = await loadMeta();
  if (!meta.account || !meta.build) return null;
  return earlyCopy(await savedPage(url.href), meta);
}

// A saved copy that may be shown before the network answers (see earlyHome).
function earlyCopy(saved, meta) {
  if (!saved) return null;
  const sentAt = Number(saved.headers.get(SENT_AT_HEADER));
  const age = Date.now() - sentAt;
  if (!sentAt || age < 0 || age > HOME_MAX_AGE_MS) return null;
  if (sentAt <= Math.max(lastWriteAt, meta.lastWriteAt || 0)) return null;
  if (saved.headers.get(ACCOUNT_HEADER) !== meta.account) return null;
  if (saved.headers.get(BUILD_HEADER) !== meta.build) return null;
  if (saved.headers.get(PENDING_HEADER)) return null;
  return { saved, sentAt, age, account: meta.account };
}

function serveEarlyHome(event, early) {
  const req = event.request;
  const clientId = event.resultingClientId;
  if (early.age > HOME_FRESH_MS) {
    const state = { done: false, listening: false, message: null };
    if (clientId) {
      homeByClient.set(clientId, state);
      if (homeByClient.size > 50) homeByClient.delete(homeByClient.keys().next().value);
    }
    event.waitUntil(
      refreshHome(req, early)
        .catch(() => null)
        .then((message) => {
          state.done = true;
          state.message = message;
          if (clientId && state.listening) {
            homeByClient.delete(clientId);
            if (message) notify(clientId, message);
          }
        }),
    );
  }
  const headers = new Headers(early.saved.headers);
  headers.set(FROM_CACHE_HEADER, "early");
  headers.set("server-timing", `tvlog-early;desc="${early.sentAt}"`);
  return new Response(early.saved.body, { status: 200, statusText: "OK", headers });
}

// The one background request behind an early home. Resolves to what the page
// should be told: refresh in place, reload (the copy is no longer this
// visitor's home), the server is unreachable (the offline line), or nothing
// (a server error: the page's own return check tries again later).
async function refreshHome(req, early) {
  const sentAt = Date.now();
  const res = await tryNetwork(req);
  if (!res) return { type: "tvlog:saved", savedAt: early.sentAt };
  const html = (res.headers.get("content-type") || "").includes("text/html");
  const acct = res.headers.get(ACCOUNT_HEADER);
  // The same account's home, unless it is a streamed redirect (not saved;
  // treated as a redirect below).
  const streamedRedirect =
    res.status === 200 && html && acct === early.account && (await saveDocument(req, res, sentAt)) === "redirect";
  if (res.status === 200 && html && acct === early.account && !streamedRedirect) {
    return { type: "tvlog:home-fresh" };
  }
  const redirect = streamedRedirect || res.type === "opaqueredirect";
  if (redirect || (res.status === 200 && html)) {
    // Signed out (an unstamped home is the sign-in screen), another account,
    // or sent elsewhere: drop the copy so the reload goes to the network.
    if (!redirect && !acct) await setAccount(null);
    else if (!redirect) await saveDocument(req, res, sentAt);
    const meta = await loadMeta();
    if (meta.account === early.account) {
      await caches
        .open(pagesCache(early.account))
        .then((c) => c.delete(pageKey(req.url)))
        .catch(() => {});
    }
    return { type: "tvlog:home-reload" };
  }
  return null;
}

// Pages whose navigation payload opens from its saved copy, like the home's
// document: the signed-in user's own profile (behind the profile button).
const EARLY_PAYLOAD_PATHS = new Set(["/profile"]);

// The saved payload of a client navigation to an early page, when it may be
// shown before the network answers. Not for a refresh of that page itself
// (its referrer is the page): router.refresh() must reach the server.
async function earlyPayload(req) {
  const url = new URL(req.url);
  if (!EARLY_PAYLOAD_PATHS.has(url.pathname)) return null;
  if ([...url.searchParams.keys()].some((k) => k !== "_rsc")) return null;
  let from = null;
  try {
    from = new URL(req.referrer).pathname;
  } catch {
    return null;
  }
  if (from === url.pathname) return null;
  if (serverLooksDown()) return null;
  const meta = await loadMeta();
  if (!meta.account || !meta.build) return null;
  const saved = await caches.match(req.url, {
    cacheName: payloadCache(meta.account, meta.build),
    ignoreVary: true,
  });
  const early = earlyCopy(saved, meta);
  return early && { ...early, path: url.pathname };
}

function serveEarlyPayload(event, early) {
  if (early.age > HOME_FRESH_MS) {
    // The page asked for this itself and is listening: tell it directly.
    event.waitUntil(
      refreshPayload(event.request, early)
        .then((message) => message && notify(event.clientId, message))
        .catch(() => {}),
    );
  }
  const headers = new Headers(early.saved.headers);
  headers.set(FROM_CACHE_HEADER, "early");
  return new Response(early.saved.body, { status: 200, statusText: "OK", headers });
}

// The one background request behind an early payload (see refreshHome).
async function refreshPayload(req, early) {
  const sentAt = Date.now();
  const res = await tryNetwork(req);
  if (!res) return { type: "tvlog:saved", savedAt: early.sentAt };
  const rsc = (res.headers.get("content-type") || "").startsWith("text/x-component");
  const acct = res.headers.get(ACCOUNT_HEADER);
  if (res.status === 200 && rsc && !res.redirected && acct === early.account) {
    await savePayload(req.url, res, sentAt);
    return { type: "tvlog:page-fresh", path: early.path };
  }
  if (res.status >= 500 || res.status === 404 || res.status === 429) return null;
  // Signed out (sent to sign-in), another account: the copy goes, and the
  // page loads again from the network.
  if (acct) await accountFor(res, sentAt);
  await caches
    .open(payloadCache(early.account, early.saved.headers.get(BUILD_HEADER)))
    .then((c) => c.delete(req.url))
    .catch(() => {});
  return { type: "tvlog:page-reload" };
}

async function savePayload(key, res, sentAt) {
  if (!savable(res)) return;
  if (!(res.headers.get("content-type") || "").startsWith("text/x-component")) return;
  const acct = await accountFor(res, sentAt);
  const build = res.headers.get(BUILD_HEADER);
  if (!acct || !build) return;
  const name = payloadCache(acct, build);
  const cache = await caches.open(name);
  await cache.put(
    key,
    stamped(res, { [SAVED_AT_HEADER]: String(Date.now()), [SENT_AT_HEADER]: String(sentAt) }),
  );
  scheduleTrim(name, MAX_PAYLOADS, MAX_AGE_MS);
}

async function handlePayload(event) {
  const req = event.request;
  const early = await earlyPayload(req).catch(() => null);
  if (early) return serveEarlyPayload(event, early);
  const sentAt = Date.now();
  // The request goes out before the saved copy is looked up (see
  // handleNavigation): a fresh page never waits on the cache.
  const network = tryNetwork(req);
  const meta = await loadMeta();
  // Key: the full URL. Next's `_rsc` param is a hash of the router headers
  // (state tree, Next-Url, prefetch flags), so a URL match is an exact match.
  const key = req.url;
  const saved =
    meta.account && meta.build
      ? await caches.match(key, {
          cacheName: payloadCache(meta.account, meta.build),
          ignoreVary: true,
        })
      : undefined;

  // Only while the server is known to be down do we stop waiting early.
  const first =
    saved && serverLooksDown()
      ? await Promise.race([network, timeout(RSC_TIMEOUT_DOWN_MS)])
      : await network;

  if (first && first !== "timeout") {
    notify(event.clientId, { type: "tvlog:fresh" });
    event.waitUntil(savePayload(key, first.clone(), sentAt).catch(() => {}));
    return first;
  }

  if (saved) {
    notify(event.clientId, {
      type: "tvlog:saved",
      savedAt: Number(saved.headers.get(SAVED_AT_HEADER)),
    });
    return fromCache(saved);
  }
  // No saved payload: a network error makes Next fall back to a full document
  // load of the same URL, which handleNavigation answers from a saved page.
  return Response.error();
}

// Content-hashed build assets: cache-first. Entries are tagged with the latest
// build that used them; assets of builds older than the previous one go.
async function handleStatic(event) {
  const req = event.request;
  const meta = await loadMeta();
  const cache = await caches.open(STATIC_CACHE);
  const hit = await cache.match(req, { ignoreVary: true });
  if (hit) {
    if (meta.build && hit.headers.get(TAG_HEADER) !== meta.build) {
      const copy = hit.clone();
      event.waitUntil(cache.put(req, stamped(copy, { [TAG_HEADER]: meta.build })).catch(() => {}));
    }
    return hit;
  }
  const res = await fetch(req);
  if (savable(res)) {
    const copy = res.clone();
    event.waitUntil(
      cache.put(req, stamped(copy, { [TAG_HEADER]: meta.build || "unknown" })).catch(() => {}),
    );
  }
  return res;
}

// Images (posters, stills, avatars): cache-first; see MAX_IMAGES.
function imageIsImmutable(req) {
  try {
    if (new URL(req.url).origin === TMDB_IMAGE_ORIGIN) return true;
    const src = new URL(new URL(req.url).searchParams.get("url") || "");
    return src.hostname === "image.tmdb.org";
  } catch {
    return false;
  }
}

async function putImage(name, req, body, contentType, size) {
  const headers = new Headers({
    "content-type": contentType,
    [SAVED_AT_HEADER]: String(Date.now()),
    [SIZE_HEADER]: String(size),
  });
  const cache = await caches.open(name);
  await cache.put(req, new Response(body, { status: 200, headers }));
}

// The saved copy read whole, or undefined when there is none or it can't be
// read (storage cleared under the entry, an empty body); an unreadable entry
// is dropped so the image is fetched and saved again.
async function savedImage(name, req) {
  const hit = await caches.match(req, { cacheName: name, ignoreVary: true });
  if (!hit) return undefined;
  try {
    const blob = await hit.blob();
    if (blob.size > 0) return { blob, headers: hit.headers };
  } catch {}
  await (await caches.open(name)).delete(req);
  return undefined;
}

// A TMDB image straight from its CDN. The page's <img> asks without CORS,
// and a no-cors answer is opaque: no status to check, no bytes to count (and
// browsers charge it a large padded size against storage), so it is never
// saved. TMDB's CDN allows any origin (Access-Control-Allow-Origin: *), so
// the worker asks again as a CORS request without cookies: a readable answer
// the page's <img> takes as it would its own (a CORS answer to a no-cors
// request is allowed, and the image is no more restricted for it). The
// image's Accept goes along so TMDB still sends WebP. Should a CORS fetch
// ever fail (TMDB dropping the header, say), the page's own request goes
// out as it would without a worker, and its opaque answer isn't saved.
function fetchTmdbImage(req) {
  const accept = req.headers.get("accept");
  const headers = { accept: accept && accept.length <= 128 ? accept : TMDB_ACCEPT };
  return fetch(req.url, { mode: "cors", credentials: "omit", headers }).catch(() => fetch(req));
}

// What may be saved: a whole 200 image from tvlog (basic) or TMDB (cors).
function savableImage(res) {
  return (
    res &&
    res.status === 200 &&
    (res.type === "basic" || res.type === "cors") &&
    !res.redirected &&
    !res.headers.has("set-cookie") &&
    (res.headers.get("content-type") || "").startsWith("image/")
  );
}

// The saved copies only ever spare a request, they never fail one: the
// network answer goes to the page as it arrives and is saved behind it, and
// anything the cache throws (storage full, an entry that can't be read)
// leaves the page with the network answer, as if there were no worker. (It
// used to wait for the save, so a failed save was a broken image.)
async function handleImage(event, direct) {
  const req = event.request;
  const network = () => (direct ? fetchTmdbImage(req) : fetch(req));
  let name = null;
  let hit;
  try {
    const meta = await loadMeta();
    if (meta.account) {
      name = imagesCache(meta.account);
      hit = await savedImage(name, req);
    }
  } catch {
    hit = undefined;
  }
  // Clones at once (the page reads the original); the promise never rejects.
  const save = (res) => {
    const type = res.headers.get("content-type") || "";
    if (!name || !savableImage(res)) return Promise.resolve();
    const copy = res.clone();
    return (async () => {
      const blob = await copy.blob();
      const current = await loadMeta();
      if (!current.account || imagesCache(current.account) !== name) return;
      await putImage(name, req, blob, type, blob.size);
      scheduleImageTrim(name);
    })().catch(() => {});
  };
  if (hit) {
    const age = Date.now() - Number(hit.headers.get(SAVED_AT_HEADER) || 0);
    if (!imageIsImmutable(req) && age > IMAGE_REVALIDATE_MS) {
      event.waitUntil(network().then(save).catch(() => {}));
    } else if (age > IMAGE_TOUCH_MS) {
      // Still used: re-put (same bytes) so eviction takes it last.
      const type = hit.headers.get("content-type") || "image/webp";
      event.waitUntil(putImage(name, req, hit.blob, type, hit.blob.size).catch(() => {}));
    }
    return new Response(hit.blob, { status: 200, headers: hit.headers });
  }
  const res = await network();
  event.waitUntil(save(res));
  return res;
}

// Count first (keys only), then, at most every IMAGE_BYTES_PASS_MS, bytes:
// the newest entries are kept until MAX_IMAGE_BYTES, older ones go.
let lastImageBytesPass = 0;
async function trimImages(cacheName, force) {
  await trim(cacheName, MAX_IMAGES, 0);
  if (!force && Date.now() - lastImageBytesPass < IMAGE_BYTES_PASS_MS) return;
  lastImageBytesPass = Date.now();
  if (!(await caches.has(cacheName))) return;
  const cache = await caches.open(cacheName);
  const reqs = await cache.keys();
  let total = 0;
  for (let i = reqs.length - 1; i >= 0; i--) {
    const res = await cache.match(reqs[i]);
    total += Number((res && res.headers.get(SIZE_HEADER)) || 0);
    if (total > MAX_IMAGE_BYTES) await cache.delete(reqs[i]);
  }
}

const imageTrimTimers = new Set();
function scheduleImageTrim(cacheName) {
  if (imageTrimTimers.has(cacheName)) return;
  imageTrimTimers.add(cacheName);
  setTimeout(() => {
    imageTrimTimers.delete(cacheName);
    trimImages(cacheName, false).catch(() => {});
  }, 3000);
}

// Icons, manifest, offline page: network-first, saved copy when unreachable.
async function handleShell(event) {
  const req = event.request;
  const cache = await caches.open(STATIC_CACHE);
  try {
    const res = await fetch(req);
    if (savable(res)) {
      const copy = res.clone();
      event.waitUntil(cache.put(req, stamped(copy, { [TAG_HEADER]: "shell" })).catch(() => {}));
    }
    return res;
  } catch {
    const hit =
      (await cache.match(req, { ignoreVary: true })) ||
      (new URL(req.url).pathname === OFFLINE_URL ? await caches.match(OFFLINE_URL) : undefined);
    return hit || Response.error();
  }
}

// The offline page lists saved pages (most recent first) for the active account.
async function savedList() {
  const meta = await loadMeta();
  const pages = [];
  if (meta.account && (await caches.has(pagesCache(meta.account)))) {
    const cache = await caches.open(pagesCache(meta.account));
    const reqs = (await cache.keys()).reverse().slice(0, 30);
    for (const req of reqs) {
      const res = await cache.match(req);
      if (!res) continue;
      const u = new URL(req.url);
      pages.push({
        url: u.pathname + u.search,
        title: pageTitle(await res.text()),
        savedAt: Number(res.headers.get(SAVED_AT_HEADER)) || 0,
      });
    }
  }
  return new Response(JSON.stringify({ pages }), {
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

function pageTitle(html) {
  const pick = (re) => {
    const m = html.match(re);
    if (!m) return "";
    return m[1]
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<[^>]+>/g, "")
      .replace(/&amp;/g, "&")
      .replace(/&#x27;|&#39;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/\s+/g, " ")
      .trim();
  };
  let title = pick(/<h1[^>]*>([\s\S]*?)<\/h1>/i) || pick(/<title[^>]*>([\s\S]*?)<\/title>/i);
  // Some headings repeat their text in a hidden measuring span.
  const half = title.length / 2;
  if (Number.isInteger(half) && title.slice(0, half) === title.slice(half)) title = title.slice(0, half);
  return title;
}
