/**
 * Offline checks for per-page link previews (src/lib/preview, the preview
 * shell src/app/preview, the /og/ card route, the middleware rewrite):
 *  - which paths have a preview and which card URLs are valid (ids only);
 *  - the gate: signed-out GETs of shareable pages get the shell, signed-in
 *    requests and everything else are unchanged, /preview/… is never
 *    reachable directly, /og/ is public;
 *  - the words (titles, clamping, the episode spoiler rule, profiles say
 *    nothing but name and handle);
 *  - the lookups: the previews' own budget (refused → no preview, not
 *    remembered), a 404 remembered, never a guest's allowance;
 *  - the bounds: render rate (global and per IP), one render at a time with
 *    a short queue, the on-disk card cache's count/bytes/age limits and
 *    restart survival;
 *  - remote images: the host allow-list, the byte cap, the type sniff;
 *  - the PNG → JPEG path produces a valid JPEG.
 * No network (fetch is stubbed). Run: node scripts/link-previews-check.ts
 */
import "./app-loader.ts";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

const { imageTargetForPath, imagePath, ogImageUrl, previewTargetForPath, imageCacheKey, CARD_VERSION } = await import(
  "../src/lib/preview/targets.ts"
);
const { clampText, episodeText, personText, profileText, seasonText, showText } = await import("../src/lib/preview/meta.ts");
const budgetMod = await import("../src/lib/preview/budget.ts");
const { createImageCache } = await import("../src/lib/preview/imageCache.ts");
const { fetchCardImage, isAllowedImageUrl, IMAGE_MAX_BYTES } = await import("../src/lib/preview/remoteImage.ts");
const { decodePng } = await import("../src/lib/preview/png.ts");
const { encodeJpeg } = await import("../src/lib/preview/jpeg.ts");
const { isPublicPath } = await import("../src/lib/authGate.ts");

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// --- targets ------------------------------------------------------------------
console.log("which pages have a preview");
check("show", same(previewTargetForPath("/show/95396"), { kind: "show", showId: 95396 }));
check("season (and specials)", same(previewTargetForPath("/show/95396/season/2"), { kind: "season", showId: 95396, season: 2 }) && previewTargetForPath("/show/1/season/0")?.kind === "season");
check("episode", same(previewTargetForPath("/show/95396/season/2/episode/9"), { kind: "episode", showId: 95396, season: 2, episode: 9 }));
check("person", same(previewTargetForPath("/person/36801"), { kind: "person", personId: 36801 }));
check("profile by handle (lower-cased, @ dropped)", same(previewTargetForPath("/profile/%40Alice.Example.com"), { kind: "profile", actor: "alice.example.com" }));
check("profile by DID", same(previewTargetForPath("/profile/did:plc:gqorgf2irpe5vy6osekgc3be"), { kind: "profile", actor: "did:plc:gqorgf2irpe5vy6osekgc3be" }));
for (const p of [
  "/show/0",
  "/show/abc",
  "/show/01",
  "/show/1234567890",
  "/show/1/",
  "/show/1/season/1/episode/0",
  "/show/1/season/-1",
  "/show/1/people",
  "/person/x",
  "/profile",
  "/profile/favorites",
  "/profile/following",
  "/profile/nodots",
  "/profile/alice.example.com/lists/3l2abc",
  "/profile/alice.example.com/favorites",
  "/profile/alice.example.com/following",
  "/lists/abc",
  "/history",
  "/settings",
  "/movie/1",
  "/",
]) {
  check(`no preview: ${p}`, previewTargetForPath(p) === null, previewTargetForPath(p));
}

console.log("card URLs (ids only)");
const cards = [
  "/og/show/95396.jpg",
  "/og/show/95396/s/2.jpg",
  "/og/show/95396/s/2/e/9.jpg",
  "/og/person/36801.jpg",
  "/og/profile/did:plc:gqorgf2irpe5vy6osekgc3be.jpg",
  "/og/profile/did:web:example.com.jpg",
];
for (const c of cards) {
  const t = imageTargetForPath(c);
  check(`valid, round-trips: ${c}`, t !== null && imagePath(t) === c, t);
}
for (const c of [
  "/og/tvlog-card.png",
  "/og/show/95396.png",
  "/og/show/95396",
  "/og/show/abc.jpg",
  "/og/show/1/s/1/e/0.jpg",
  "/og/profile/alice.example.com.jpg",
  "/og/profile/did:plc:short.jpg",
  "/og/profile/did:key:zabc.jpg",
  "/og/person/1.jpg/extra",
  "/og/text/Hello%20world.jpg",
  "/og/show/1.jpg?title=x",
]) {
  check(`refused: ${c}`, imageTargetForPath(c) === null);
}
check("og:image URL is versioned", ogImageUrl({ kind: "show", showId: 1 }) === `/og/show/1.jpg?v=${CARD_VERSION}`);
check("cache key carries the version", imageCacheKey({ kind: "show", showId: 1 }).startsWith(`v${CARD_VERSION}:`));

// --- gate -----------------------------------------------------------------------
console.log("auth gate");
check("/og/ cards are public", cards.every((c) => isPublicPath(c)) && isPublicPath("/og/tvlog-card.png"));
check("shareable pages are not public paths (the middleware decides)", !isPublicPath("/show/1") && !isPublicPath("/profile/a.b"));
check("/preview/ is not a public path", !isPublicPath("/preview/show/1"));

process.env.SESSION_SECRET = "x".repeat(40);
const { middleware } = await import("../src/middleware.ts");
const { NextRequest } = await import("next/server");
const { sealData } = await import("iron-session");
const { SESSION_COOKIE } = await import("../src/lib/sessionOptions.ts");
const cookie = `${SESSION_COOKIE}=${await sealData({ did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" }, { password: process.env.SESSION_SECRET })}`;
async function mw(p: string, init: { method?: string; cookie?: string; rsc?: boolean } = {}) {
  const headers = new Headers({ host: "localhost:3000" });
  if (init.cookie) headers.set("cookie", init.cookie);
  if (init.rsc) headers.set("rsc", "1");
  const res = await middleware(new NextRequest(`http://localhost:3000${p}`, { method: init.method ?? "GET", headers }));
  return {
    status: res.status,
    rewrite: res.headers.get("x-middleware-rewrite"),
    location: res.headers.get("location"),
    next: res.headers.get("x-middleware-next"),
  };
}
for (const p of ["/show/95396", "/show/95396/season/2", "/show/95396/season/2/episode/9", "/person/36801", "/profile/alice.example.com", "/note/did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/3lzzzzzzzzz2a"]) {
  const r = await mw(p);
  check(`signed out GET ${p} → its preview shell`, r.rewrite !== null && new URL(r.rewrite, "http://x").pathname === `/preview${p}`, r);
  const s = await mw(p, { cookie });
  check(`signed in GET ${p} → the real page`, s.rewrite === null && s.next === "1" && s.location === null, s);
}
{
  const r = await mw("/show/95396?person=5");
  check("the shell rewrite drops the query", r.rewrite !== null && new URL(r.rewrite, "http://x").search === "", r);
  const h = await mw("/show/95396", { method: "HEAD" });
  check("signed out HEAD → shell too", h.rewrite !== null, h);
  const post = await mw("/show/95396", { method: "POST" });
  check("signed out POST → sign-in redirect as before", post.status === 307 && post.rewrite === null, post);
  const rsc = await mw("/show/95396", { rsc: true });
  check("signed out RSC payload request → sign-in redirect as before", rsc.status === 307 && rsc.rewrite === null, rsc);
  const list = await mw("/profile/alice.example.com/lists/3l2abc");
  check("a list → sign-in redirect (no preview)", list.status === 307 && /\/\?next=%2Fprofile/.test(list.location ?? ""), list);
  const hist = await mw("/history");
  check("any other page → sign-in redirect as before", hist.status === 307 && /\/\?next=%2Fhistory$/.test(hist.location ?? ""), hist);
  // The sign-in screen is "/" signed out; /login is an alias.
  const root = await mw("/");
  check("signed out / → the sign-in screen (passes, no redirect)", root.next === "1" && root.location === null, root);
  const rootNext = await mw("/?next=%2Fhistory", { cookie });
  check("signed in /?next=/history → /history", rootNext.status === 307 && new URL(rootNext.location ?? "", "http://x").pathname === "/history", rootNext);
  const rootIn = await mw("/", { cookie });
  check("signed in / → home (passes)", rootIn.next === "1" && rootIn.location === null, rootIn);
  const alias = await mw("/login?next=%2Fhistory&error=oauth&password=k");
  check("signed out /login?… → /?… with the same query", alias.status === 307 && /\/\?next=%2Fhistory&error=oauth&password=k$/.test(alias.location ?? ""), alias);
  const aliasBare = await mw("/login");
  check("signed out /login → /", aliasBare.status === 307 && new URL(aliasBare.location ?? "", "http://x").pathname === "/" && new URL(aliasBare.location ?? "", "http://x").search === "", aliasBare);
  const aliasIn = await mw("/login?next=%2Fhistory", { cookie });
  check("signed in /login?next=/history → /history", aliasIn.status === 307 && new URL(aliasIn.location ?? "", "http://x").pathname === "/history", aliasIn);
  const aliasEvil = await mw("/login?next=%2F%2Fevil.example", { cookie });
  check("signed in /login with an unsafe next → /", aliasEvil.status === 307 && new URL(aliasEvil.location ?? "").host === "localhost:3000" && new URL(aliasEvil.location ?? "").pathname === "/", aliasEvil);
  const direct = await mw("/preview/show/95396");
  check("/preview/… directly → 404 (signed out)", direct.status === 404, direct);
  const directIn = await mw("/preview/show/95396", { cookie });
  check("/preview/… directly → 404 (signed in)", directIn.status === 404, directIn);
  const og = await mw("/og/show/95396.jpg");
  check("/og/ card → passes signed out", og.next === "1" && og.status === 200, og);
  const api = await mw("/api/history");
  check("/api → 401 signed out, unchanged", api.status === 401, api);
  process.env.TVLOG_LINK_PREVIEWS = "off";
  const off = await mw("/show/95396");
  check("TVLOG_LINK_PREVIEWS=off → sign-in redirect", off.status === 307 && off.rewrite === null, off);
  delete process.env.TVLOG_LINK_PREVIEWS;
}

// --- words --------------------------------------------------------------------
console.log("titles and descriptions");
const long = "word ".repeat(80);
const c = clampText(long);
check("clamped to ≤ 150 chars at a word, with …", c.length <= 150 && c.endsWith("…") && !c.includes("  ") && c.slice(0, -1).endsWith("word"), c);
check("short text unchanged, whitespace tidied", clampText("  a \n b ") === "a b");
const show = { title: "Severance", year: "2022", overview: "Mark leads a team of office workers." };
check("show: 'Show (Year)'", showText(show).title === "Severance (2022)" && showText(show).description === show.overview);
check("show without a year", showText({ ...show, year: null }).title === "Severance");
check("season: 'Show · Season 2'", seasonText(show, 2, "Season 2").title === "Severance · Season 2");
check("season 0: TMDB's name", seasonText(show, 0, "Specials").title === "Severance · Specials");
check("season describes the show, not the season", seasonText(show, 2).description === show.overview);
const ep = episodeText(show, 2, 9, "The After Hours");
check("episode: 'Show · S2E9 · Title'", ep.title === "Severance · S2E9 · The After Hours" && ep.subheading === "S2E9 · The After Hours", ep);
check("episode placeholder name dropped", episodeText(show, 2, 9, "Episode 9").title === "Severance · S2E9");
check("person: name; known-for TV titles", (() => {
  const p = personText({ name: "Adam Scott", shows: [{ title: "Severance" }, { title: "Parks and Recreation" }, { title: "Big Little Lies" }, { title: "Party Down" }] });
  return p.title === "Adam Scott" && p.description === "Known for Severance, Parks and Recreation and Big Little Lies";
})());
check("profile: 'Name on tvlog', '@handle'", same(profileText({ name: "Alex Garcia", handle: "alex.example.com" }), {
  title: "Alex Garcia on tvlog",
  description: "@alex.example.com",
  heading: "Alex Garcia",
  subheading: "@alex.example.com",
  alt: "Alex Garcia",
}));
check("profile without a display name: the handle", profileText({ name: null, handle: "alex.example.com" })?.title === "alex.example.com on tvlog");
check("profile with neither: no preview", profileText({ name: null, handle: null }) === null);

// --- lookups (TMDB stubbed) ----------------------------------------------------
console.log("lookups");
const calls: string[] = [];
let tmdb404 = false;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const u = new URL(String(input));
  calls.push(u.pathname);
  if (tmdb404) return new Response("{}", { status: 404 });
  if (u.pathname === "/3/tv/95396") {
    return Response.json({
      id: 95396,
      name: "Severance",
      first_air_date: "2022-02-17",
      overview: "SHOW OVERVIEW",
      backdrop_path: "/bd.jpg",
      poster_path: "/p.jpg",
      seasons: [{ season_number: 2, episode_count: 10, name: "Season 2", poster_path: "/s2.jpg" }],
    });
  }
  if (u.pathname === "/3/tv/95396/season/2") {
    return Response.json({
      episodes: [
        { id: 1, episode_number: 9, name: "The After Hours", overview: "EPISODE SPOILER", still_path: "/still.jpg" },
        { id: 2, episode_number: 10, name: "Cold Harbor", overview: "FINALE SPOILER", still_path: null },
      ],
    });
  }
  return new Response("{}", { status: 404 });
}) as typeof fetch;
let guestAsked = 0;
(globalThis as { __tvlogGuestLookup?: () => boolean }).__tvlogGuestLookup = () => {
  guestAsked++;
  return false; // a guest out of lookups must not matter to previews
};
const { loadPreview, previewBudget } = await import("../src/lib/preview/data.ts");
const e9 = await loadPreview({ kind: "episode", showId: 95396, season: 2, episode: 9 });
check("episode preview: title, show overview (never the episode's)", e9?.text.title === "Severance · S2E9 · The After Hours" && e9.text.description === "SHOW OVERVIEW" && !JSON.stringify(e9).includes("SPOILER"), e9);
check("episode with a still: the still", e9?.photo === "https://image.tmdb.org/t/p/w1280/still.jpg");
const e10 = await loadPreview({ kind: "episode", showId: 95396, season: 2, episode: 10 });
check("episode without a still: the show backdrop", e10?.photo === "https://image.tmdb.org/t/p/w1280/bd.jpg", e10);
const s2 = await loadPreview({ kind: "season", showId: 95396, season: 2 });
check("season: its poster beside the backdrop", s2?.poster === "https://image.tmdb.org/t/p/w342/s2.jpg" && s2.text.description === "SHOW OVERVIEW");
check("no such episode / season: no preview", (await loadPreview({ kind: "episode", showId: 95396, season: 2, episode: 11 })) === null && (await loadPreview({ kind: "season", showId: 95396, season: 7 })) === null);
check("never asks a guest's allowance", guestAsked === 0, guestAsked);
// Budget: drain it, then a miss is refused (no preview, not remembered).
const b = previewBudget();
while (b.takeLookup()) {
  /* drain */
}
const before = calls.length;
const refused = await loadPreview({ kind: "show", showId: 1396 });
check("lookup budget spent → no preview, no TMDB call", refused === null && calls.length === before);
const cachedWhileRefused = await loadPreview({ kind: "show", showId: 95396 });
check("cached data still previews with the budget spent", cachedWhileRefused?.text.title === "Severance (2022)");
// A refilled budget (a fresh one stands in for a minute passing).
(globalThis as { __tvlogPreviewBudget?: unknown }).__tvlogPreviewBudget = budgetMod.createPreviewBudget();
const before2 = calls.length;
await loadPreview({ kind: "show", showId: 1396 });
check("a refusal is not remembered: once the budget refills, TMDB is asked", calls.length === before2 + 1, { before2, now: calls.length });
// 404 remembered
tmdb404 = true;
const n0 = calls.length;
const gone = await loadPreview({ kind: "person", personId: 424242 });
const n1 = calls.length;
const gone2 = await loadPreview({ kind: "person", personId: 424242 });
check("a 404 → no preview, and remembered (no second call)", gone === null && gone2 === null && n1 === n0 + 1 && calls.length === n1, { n0, n1, now: calls.length });
tmdb404 = false;
globalThis.fetch = realFetch;

// --- bounds ----------------------------------------------------------------------
console.log("render bounds");
{
  let t = 0;
  const bud = budgetMod.createPreviewBudget({ now: () => t });
  const ipOk = Array.from({ length: budgetMod.IP_BURST }, () => bud.admitRender("1.1.1.1"));
  check(`per IP: ${budgetMod.IP_BURST} renders, then refused`, ipOk.every((r) => r === null) && bud.admitRender("1.1.1.1") === "ip");
  let admitted = budgetMod.IP_BURST;
  for (let i = 0; i < 100; i++) if (bud.admitRender(`2.0.0.${i}`) === null) admitted++;
  check(`global: burst of ${budgetMod.RENDER_BURST}, then refused`, admitted === budgetMod.RENDER_BURST, admitted);
  t += 60_000;
  let later = 0;
  for (let i = 0; i < 100; i++) if (bud.admitRender(`3.0.0.${i}`) === null) later++;
  check(`a minute later: refilled to the burst cap (≤ ${budgetMod.RENDER_BURST})`, later === budgetMod.RENDER_BURST, later);
}
{
  const bud = budgetMod.createPreviewBudget();
  let release!: () => void;
  let running = 0;
  let maxRunning = 0;
  const gate = new Promise<void>((r) => (release = r));
  const job = async () => {
    running++;
    maxRunning = Math.max(maxRunning, running);
    await gate;
    running--;
    return 1;
  };
  const first = bud.withSlot(job);
  const queued = Array.from({ length: budgetMod.QUEUE_MAX }, () => bud.withSlot(job));
  const overflow = await bud.withSlot(job);
  check(`queue: 1 running + ${budgetMod.QUEUE_MAX} waiting, the next refused at once`, overflow.ok === false && bud.state().waiting === budgetMod.QUEUE_MAX);
  release();
  const results = await Promise.all([first, ...queued]);
  check("queued renders run one at a time and all finish", results.every((r) => r.ok) && maxRunning === 1, { maxRunning });
  check("slot free afterwards", !bud.state().running && bud.state().waiting === 0);
  const thrown = await bud.withSlot(async () => {
    throw new Error("boom");
  }).catch(() => "threw");
  check("a failed render frees the slot", thrown === "threw" && !bud.state().running);
}

console.log("card cache");
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "og-cache-check-"));
  let t = 1_800_000_000_000;
  const mk = () => createImageCache({ dir, maxFiles: 3, maxBytes: 1000, now: () => t });
  const cache = mk();
  const bytes = (n: number, fill = 1) => new Uint8Array(n).fill(fill);
  cache.put("v1:/og/show/1.jpg", bytes(100, 1));
  t += 1000;
  cache.put("v1:/og/show/2.jpg", bytes(100, 2));
  t += 1000;
  cache.put("v1:/og/profile/did:plc:aaaaaaaaaaaaaaaaaaaaaaaa.jpg", bytes(100, 3));
  check("hit", cache.get("v1:/og/show/1.jpg", 60_000)?.[0] === 1);
  check("the key (a DID) is not on disk", !fs.readdirSync(dir).some((f) => f.includes("did")) && fs.readdirSync(dir).every((f) => /^[0-9a-f]{32}-\d+\.jpg$/.test(f)));
  t += 1000;
  cache.get("v1:/og/show/1.jpg", 60_000); // 1 is now most recently used
  cache.put("v1:/og/show/4.jpg", bytes(100, 4));
  check("count bound: least recently used out (2)", cache.get("v1:/og/show/2.jpg", 60_000) === null && cache.get("v1:/og/show/1.jpg", 60_000) !== null && cache.stats().files === 3);
  cache.put("v1:/og/show/5.jpg", bytes(900, 5));
  check("byte bound: total ≤ maxBytes", cache.stats().bytes <= 1000 && cache.get("v1:/og/show/5.jpg", 60_000) !== null, cache.stats());
  t += 120_000;
  check("older than max age → miss", cache.get("v1:/og/show/5.jpg", 60_000) === null && cache.get("v1:/og/show/5.jpg", 600_000) !== null);
  check("a new version is a different key", cache.get("v2:/og/show/5.jpg", 600_000) === null);
  fs.writeFileSync(path.join(dir, "leftover.jpg.123.tmp"), "x");
  const reopened = mk();
  check("survives a restart", reopened.get("v1:/og/show/5.jpg", 600_000)?.[0] === 5 && reopened.stats().files === cache.stats().files);
  check("a crashed temp file is cleared on open", !fs.readdirSync(dir).some((f) => f.endsWith(".tmp")));
  const mem = createImageCache({ dir: null, maxFiles: 2, maxBytes: 1_000_000 });
  mem.put("a", bytes(10));
  mem.put("b", bytes(10));
  mem.put("c", bytes(10));
  check("memory mode is bounded too", mem.stats().files === 2 && !mem.stats().disk);
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log("remote images");
for (const u of [
  "https://image.tmdb.org/t/p/w1280/ixgFmf1X59PUZam2qbAfskx2gQr.jpg",
  "https://image.tmdb.org/t/p/h632/b82C29R6fGiPoqIglQ4lzS6q2YX.jpg",
  "https://cdn.bsky.app/img/avatar/plain/did:plc:gqorgf2irpe5vy6osekgc3be/bafkreih5ypifx3s7z3qigmpdvr4yobk7e57np422b3ft363x77b4clhjam",
  "https://cdn.bsky.app/img/avatar/plain/did:plc:gqorgf2irpe5vy6osekgc3be/bafkreih5ypifx3s7z3qigmpdvr4yobk7e57np422b3ft363x77b4clhjam@jpeg",
]) {
  check(`allowed: ${u.slice(0, 48)}…`, isAllowedImageUrl(u));
}
for (const u of [
  "http://image.tmdb.org/t/p/w1280/a.jpg",
  "https://image.tmdb.org:8443/t/p/w1280/a.jpg",
  "https://image.tmdb.org/t/p/w1280/a.jpg?x=1",
  "https://image.tmdb.org/t/p/w1280/../../a.jpg",
  "https://image.tmdb.org.evil.com/t/p/w1280/a.jpg",
  "https://user@image.tmdb.org/t/p/w1280/a.jpg",
  "https://cdn.bsky.app/img/feed_fullsize/plain/did:plc:x/bafy@jpeg",
  "https://cdn.bsky.app/xrpc/com.atproto.sync.getBlob?did=x",
  "https://192.168.1.1/t/p/w1280/a.jpg",
  "https://localhost/img/avatar/plain/did:plc:x/bafkreiaaaaaaaaaa",
  "file:///etc/passwd",
  "data:image/png;base64,AAAA",
]) {
  check(`refused: ${u}`, !isAllowedImageUrl(u));
}
{
  let fetched = 0;
  const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
  const ok = async (_u: string, init: RequestInit) => {
    fetched++;
    check("fetch: no redirects followed", init.redirect === "error");
    return new Response(jpegBytes, { headers: { "content-type": "image/jpeg" } });
  };
  const uri = await fetchCardImage("https://image.tmdb.org/t/p/w1280/a.jpg", ok);
  check("a JPEG → data URI", uri?.startsWith("data:image/jpeg;base64,") === true);
  check("a disallowed URL is never fetched", (await fetchCardImage("https://evil.example/a.jpg", ok)) === null && fetched === 1);
  let asked = "";
  await fetchCardImage("https://cdn.bsky.app/img/avatar/plain/did:plc:gqorgf2irpe5vy6osekgc3be/bafkreih5ypifx3s7z3qigmpdvr4yobk7e57np422b3ft363x77b4clhjam", async (u) => {
    asked = u;
    return new Response(jpegBytes);
  });
  check("Bluesky avatars asked for as JPEG", asked.endsWith("@jpeg"));
  const html = async () => new Response("<html>hi</html>");
  check("not an image (sniffed) → null", (await fetchCardImage("https://image.tmdb.org/t/p/w1280/a.jpg", html)) === null);
  const big = async () => new Response(new Uint8Array(IMAGE_MAX_BYTES + 10).fill(0xff));
  check("over the byte cap → null", (await fetchCardImage("https://image.tmdb.org/t/p/w1280/a.jpg", big)) === null);
  const declared = async () => new Response(jpegBytes, { headers: { "content-length": String(IMAGE_MAX_BYTES + 1) } });
  check("declared over the cap → null", (await fetchCardImage("https://image.tmdb.org/t/p/w1280/a.jpg", declared)) === null);
  const down = async () => {
    throw new Error("network");
  };
  check("network failure → null", (await fetchCardImage("https://image.tmdb.org/t/p/w1280/a.jpg", down)) === null);
  const notOk = async () => new Response("", { status: 404 });
  check("404 → null", (await fetchCardImage("https://image.tmdb.org/t/p/w1280/a.jpg", notOk)) === null);
}

console.log("PNG → JPEG");
{
  // A 37x21 RGBA gradient PNG (odd sizes: partial edge blocks), filter 0..4 rows.
  const w = 37;
  const h = 21;
  const rows: number[] = [];
  for (let y = 0; y < h; y++) {
    rows.push(0); // filter None
    for (let x = 0; x < w; x++) rows.push((x * 7) & 255, (y * 12) & 255, 128, 255);
  }
  const crc = (buf: Buffer) => {
    let c = ~0;
    for (const b of buf) {
      c ^= b;
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return ~c >>> 0;
  };
  const chunk = (type: string, body: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(body.length);
    const tb = Buffer.concat([Buffer.from(type), body]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(tb));
    return Buffer.concat([len, tb, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(Buffer.from(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  const img = decodePng(png);
  check("PNG decoded", img.width === w && img.height === h && img.data[4 * 3] === 21 && img.data[4 * w * 2 + 1] === 24);
  const jpg = encodeJpeg(img, 82);
  check("JPEG starts SOI, ends EOI", jpg[0] === 0xff && jpg[1] === 0xd8 && jpg[jpg.length - 2] === 0xff && jpg[jpg.length - 1] === 0xd9);
  const sof = jpg.findIndex((b, i) => b === 0xff && jpg[i + 1] === 0xc0);
  check("SOF0 carries the size", sof > 0 && ((jpg[sof + 5] << 8) | jpg[sof + 6]) === h && ((jpg[sof + 7] << 8) | jpg[sof + 8]) === w);
  try {
    const { createRequire } = await import("node:module");
    const sharp = createRequire(import.meta.url)("sharp");
    const { data, info } = await sharp(Buffer.from(jpg)).raw().toBuffer({ resolveWithObject: true });
    let se = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        for (let k = 0; k < 3; k++) se += (img.data[(y * w + x) * 4 + k] - data[(y * w + x) * info.channels + k]) ** 2;
      }
    }
    const psnr = 10 * Math.log10((255 * 255) / (se / (w * h * 3)));
    check(`a real decoder reads it back (PSNR ${psnr.toFixed(1)} dB ≥ 35)`, info.width === w && info.height === h && psnr >= 35);
  } catch {
    console.log("  skip decoder round-trip (sharp not installed)");
  }
  let threw = false;
  try {
    decodePng(Buffer.from("not a png"));
  } catch {
    threw = true;
  }
  check("not a PNG → throws", threw);
}

console.log("card source");
{
  const src = fs.readFileSync(new URL("../src/lib/preview/card.tsx", import.meta.url), "utf8");
  // satori throws on an undefined style value (a card that silently falls back to the default).
  check("no style value is ever undefined", !/:\s*undefined\b/.test(src) && !/\?\?\s*undefined\b/.test(src));
  check("no free-text or URL input reaches the renderer from the request", !/searchParams|nextUrl\.search/.test(src) && !/searchParams/.test(fs.readFileSync(new URL("../src/lib/preview/server.ts", import.meta.url), "utf8")));
}

if (failures) {
  console.log(`\n${failures} check(s) FAILED`);
  process.exit(1);
}
console.log("\nall link-previews checks passed");
