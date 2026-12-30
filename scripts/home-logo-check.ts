/**
 * Home's Next up tile logos (src/lib/showLogo.ts peekShowLogo): never a
 * wait (a Map lookup; unknown shows answer null at once), the picks run in
 * the background at most HOME_LOGO_JOBS (2) at once with at most 24
 * waiting, each show once, and a later view has the logo. TMDB stubbed (a
 * slow images answer, one light PNG logo per show), sharp real. No network.
 * The picks are kept across restarts (<data dir>/home-logos.json, the
 * durable store), "no logo" answers too, asked again after 6 h; loading the
 * file is timed. Run: node scripts/home-logo-check.ts.
 */
import "./app-loader.ts";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// After the loader (it unsets it): a temporary data directory for the store.
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "home-logo-check-"));
process.env.TVLOG_DATA_DIR = DATA;

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

const sharp = createRequire(import.meta.url)("sharp");
// A white 40x10 PNG: a "light" logo.
const png: Buffer = await sharp({ create: { width: 40, height: 10, channels: 4, background: { r: 250, g: 250, b: 250, alpha: 1 } } })
  .png()
  .toBuffer();

let running = 0;
let most = 0;
const asked = new Map<string, number>();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
globalThis.fetch = (async (input: string | URL) => {
  const url = new URL(String(input));
  const p = url.pathname.replace(/^\/3/, "");
  asked.set(p, (asked.get(p) ?? 0) + 1);
  const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "content-type": "application/json" } });
  let m = /^\/tv\/(\d+)$/.exec(p);
  if (m) return json({ id: Number(m[1]), name: `Show ${m[1]}`, original_language: "en", poster_path: "/p.jpg" });
  m = /^\/tv\/(\d+)\/images$/.exec(p);
  if (m) {
    if (m[1] === "500") return json({ logos: [], posters: [], backdrops: [] });
    running++;
    most = Math.max(most, running);
    await sleep(60);
    running--;
    return json({ logos: [{ file_path: `/logo${m[1]}.png`, aspect_ratio: 4, iso_639_1: "en", vote_average: 5, vote_count: 3 }], posters: [], backdrops: [] });
  }
  if (url.hostname === "image.tmdb.org") return new Response(new Uint8Array(png), { status: 200, headers: { "content-type": "image/png" } });
  return new Response("{}", { status: 404 });
}) as typeof fetch;

const { peekShowLogo } = await import("../src/lib/showLogo.ts");

console.log("never a wait");
{
  const t0 = performance.now();
  const first = Array.from({ length: 30 }, (_, i) => peekShowLogo(100 + i));
  const ms = performance.now() - t0;
  check("30 unknown shows: null for each, at once", first.every((l) => l === null) && ms < 20, ms);
  check("…and again while their picks run (no second queueing)", peekShowLogo(100) === null);
}

console.log("bounded background work");
{
  await sleep(2500);
  check("at most 2 picks at once", most <= 2 && most > 0, most);
  const imagesAsked = [...asked.entries()].filter(([k]) => /\/images$/.test(k));
  check("each show's images asked once", imagesAsked.every(([, n]) => n === 1), imagesAsked.filter(([, n]) => n > 1));
  check("2 running + at most 24 waiting: the first 26 picked, the rest left for a later view", imagesAsked.length === 26, imagesAsked.length);
  const later = peekShowLogo(100);
  check("a later view has the logo (TMDB's w500 copy, the aspect ratio, drawn as is)", later?.url.endsWith("/w500/logo100.png") === true && later.aspectRatio === 4 && later.invert === false, later);
  check("a show left out of the queue is queued on a later view", peekShowLogo(129) === null);
  await sleep(500);
  check("…and picked then", peekShowLogo(129)?.url.endsWith("/w500/logo129.png") === true);
}

console.log("kept across restarts (durable store)");
{
  const { flushPendingWritesSync } = await import("../src/lib/durableStore.ts");
  peekShowLogo(500); // a show with no logo at all
  await sleep(300);
  check("no logo: null (the text title)", peekShowLogo(500) === null);
  flushPendingWritesSync();
  const file = path.join(DATA, "home-logos.json");
  const saved = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, { p?: string; r?: number; at: number }>;
  check(
    "the picks are on disk, compact: logos (file path, ratio) and 'no logo' answers",
    saved["100"]?.p === "/logo100.png" && saved["100"]?.r === 4 && saved["500"]?.p === undefined && Object.keys(saved).length >= 27,
    [saved["100"], saved["500"], Object.keys(saved).length],
  );

  // A restart: the module's singletons gone, the file read again.
  const g = globalThis as Record<string, unknown>;
  delete g.__tvlogHomeLogos;
  delete g.__tvlogHomeLogosMemory;
  const before = asked.size;
  const askedImages = () => [...asked.keys()].filter((k) => /\/images$/.test(k)).reduce((n, k) => n + (asked.get(k) ?? 0), 0);
  const imagesBefore = askedImages();
  const t0 = performance.now();
  const again = peekShowLogo(100);
  const loadMs = performance.now() - t0;
  check("after a restart the logo is there at once, from the file", again?.url.endsWith("/w500/logo100.png") === true, again);
  check("…and a stored 'no logo' answer too (nothing asked of TMDB)", peekShowLogo(500) === null);
  await sleep(200);
  check("…no pick ran again", askedImages() === imagesBefore, [before, asked.size]);
  console.log(`  (loading ${Object.keys(saved).length} stored picks: ${loadMs.toFixed(2)} ms)`);
  flushPendingWritesSync();
  const reread = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, { b?: number[] }>;
  check("a stored pick carries its content box and weight", Array.isArray(reread["100"]?.b) && reread["100"].b!.length === 5, reread["100"]);

  // A "no logo" answer older than 6 h is asked again (show 501: it has one now).
  delete g.__tvlogHomeLogos;
  delete g.__tvlogHomeLogosMemory;
  fs.writeFileSync(file, JSON.stringify({ ...saved, "501": { at: Date.now() - 7 * 3600_000 }, "502": { at: Date.now() - 3600_000 } }));
  check("a 'no logo' answer past 6 h: null now, asked again", peekShowLogo(501) === null);
  check("…one within 6 h: not asked", peekShowLogo(502) === null);
  await sleep(300);
  check("…and the new answer is there", peekShowLogo(501)?.url.endsWith("/w500/logo501.png") === true && !asked.has("/tv/502/images"));

  // A pick stored with a box but no weight (4 numbers): shown at once, and
  // picked again once in the background, gaining its weight.
  delete g.__tvlogHomeLogos;
  delete g.__tvlogHomeLogosMemory;
  fs.writeFileSync(file, JSON.stringify({ "503": { p: "/logo503.png", r: 4, b: [0, 0, 1, 1], at: Date.now() } }));
  const old = peekShowLogo(503);
  check("a pick stored without its weight: shown at once (box, no weight)", old?.url.endsWith("/w500/logo503.png") === true && old?.box?.weight === undefined, old);
  await sleep(300);
  const reweighed = peekShowLogo(503);
  check("…picked again once, now with its weight", typeof reweighed?.box?.weight === "number" && asked.get("/tv/503/images") === 1, [reweighed, asked.get("/tv/503/images")]);
  peekShowLogo(503);
  await sleep(100);
  check("…and not again", asked.get("/tv/503/images") === 1);

  // A full store (5,000 picks) loads in a few milliseconds.
  delete g.__tvlogHomeLogos;
  delete g.__tvlogHomeLogosMemory;
  const big: Record<string, unknown> = {};
  for (let i = 0; i < 5000; i++) {
    big[String(200000 + i)] = { p: `/${"x".repeat(27)}${i}.png`, r: 3.123, at: Date.now() };
  }
  fs.writeFileSync(file, JSON.stringify(big));
  const t1 = performance.now();
  peekShowLogo(200001);
  const bigMs = performance.now() - t1;
  console.log(`  (loading 5,000 stored picks: ${bigMs.toFixed(2)} ms; x15 ~ ${(bigMs * 15).toFixed(0)} ms)`);
  check("a full store loads well under 200 ms even at 15x", bigMs * 15 < 200, bigMs);
  flushPendingWritesSync();
}
console.log("Activity uses the same lookup, and a hold menu of existing actions (source)");
{
  const read = (f: string) => fs.readFileSync(new URL(f, import.meta.url), "utf8");
  const page = read("../src/app/page.tsx");
  check("home adds Activity's logos with peekShowLogo (no await: a Map lookup)", /function withActivityLogo[\s\S]*?const logo = peekShowLogo\(/.test(page) && !/await peekShowLogo/.test(page));
  const row = read("../src/components/FriendsRow.tsx");
  check("Activity cards: the logo on the still (TileTitle, text fallback), the hold on every card", /<TileTitle /.test(row) && (row.match(/linkProps: hold\.linkProps\(subject\)/g) ?? []).length === 2);
  check(
    "Activity cards: the name's line (only the name gives way, never the what), no 'The show'",
    /shrink-\[100\]/.test(row) && !/max-w-\[\d+%\] shrink-\[100\]/.test(row) && !/"The show"/.test(row) && !/caption: \(\s*<p className="flex h-4 items-center gap-1(\.5)? text-xs leading-4 text-gray-200">/.test(row),
  );
  check(
    "a single episode's title is a second line of its own (log and favorite), never on the name's line",
    (row.match(/(?:caption: |plainCaption = )[^\n]*episodeTitleLine\(/g) ?? []).length === 2 && !/truncate text-gray-200">\{(after|sj\.episodeTitle)\}/.test(row),
  );
  const { shownEpisodeTitle } = await import("../src/lib/episodeTitle.ts");
  const shown = [
    shownEpisodeTitle("A Stranger Comes to Town", 2), shownEpisodeTitle("Episode 4", 4), shownEpisodeTitle("Ep. 4", 4),
    shownEpisodeTitle(" ", 1), shownEpisodeTitle(null, 1), shownEpisodeTitle("Episode 9", 4),
  ];
  check("…none for a missing, blank or stand-in title ('Episode 4')", JSON.stringify(shown) === JSON.stringify(["A Stranger Comes to Town", null, null, null, null, "Episode 9"]), shown);
  const menu = read("../src/components/ActivityMenu.tsx");
  const calls = [...menu.matchAll(/"\/api\/[a-z/-]+"/g)].map((m) => m[0]);
  check("the Activity menu writes nothing new: only the existing POST /api/watchlist", calls.join() === '"/api/watchlist"', calls);
  check("…with the hold gesture, haptic and click swallow the other menus use", /createHoldTracker\(/.test(menu) && /haptic\(\)/.test(menu) && /swallowNextClick\(\)/.test(menu));
}

console.log("logo size by area, by its content box (lib/logoSize, contentBox)");
{
  const { logoLayout, NEXT_UP_LOGO, ACTIVITY_LOGO } = await import("../src/lib/logoSize.ts");
  const { contentBox } = await import("../src/lib/showLogo.ts");
  const wide = logoLayout(6, undefined, NEXT_UP_LOGO);
  check("a wide wordmark is capped by width (as before)", wide.w === NEXT_UP_LOGO.maxW && wide.h < 24, wide);
  const square = logoLayout(1.2, undefined, NEXT_UP_LOGO);
  check(`a squarish logo grows taller, up to ${NEXT_UP_LOGO.maxH}px`, square.h === NEXT_UP_LOGO.maxH && square.w > 50, square);
  const mid = logoLayout(2, undefined, NEXT_UP_LOGO);
  check("a mid logo: about the target area, at least the minimum width", Math.abs(mid.w * mid.h - NEXT_UP_LOGO.area) < 200 && mid.w >= NEXT_UP_LOGO.minW, mid);
  const padded = logoLayout(2, { x: 0.25, y: 0.25, w: 0.5, h: 0.5 }, NEXT_UP_LOGO);
  check("padding inside the image doesn't shrink it: sized by the content, the image larger and shifted", padded.w === mid.w && padded.h === mid.h && Math.abs(padded.imgW - 2 * padded.w) < 0.3 && padded.left > 0 && padded.top > 0, padded);
  check("Activity's cards: their own, smaller caps", logoLayout(1.2, undefined, ACTIVITY_LOGO).h === ACTIVITY_LOGO.maxH);
  // Heavy, compact logos (Peep Show's solid white eye) drawn smaller.
  const { heavyFactor } = await import("../src/lib/logoSize.ts");
  const peep = (weight?: number) => logoLayout(1.48, { x: 0.005, y: 0, w: 0.989, h: 0.992, weight }, ACTIVITY_LOGO);
  check("Peep Show (weight 0.5) on an Activity card: about 48x32, not 59x40", Math.abs(peep(0.502).w - 48) <= 1.5 && Math.abs(peep(0.502).h - 32) <= 1.5 && peep(undefined).h === 40, [peep(0.502), peep(undefined)]);
  check(
    "…light or outlined logos, and every wide wordmark, unchanged",
    heavyFactor(1.95, 0.216) === 1 && heavyFactor(1.5, 0.3) === 1 && heavyFactor(4.7, 0.6) === 1 && heavyFactor(3, 0.9) === 1 && heavyFactor(1.5, undefined) === 1,
  );
  check("…at most 40% less", heavyFactor(1, 1) === 0.6 && heavyFactor(2.5, 1) === 0.8);
  // A 10x4 image, visible pixels in columns 2-6, rows 1-2.
  const W = 10, Hh = 4, px = new Uint8Array(W * Hh * 4);
  for (let y = 1; y <= 2; y++) for (let x = 2; x <= 6; x++) px[(y * W + x) * 4 + 3] = 255;
  const box = contentBox(px, W, Hh);
  check(
    "contentBox: the visible pixels' box, as fractions, with its ink and light (black here)",
    JSON.stringify(box) === JSON.stringify({ x: 0.2, y: 0.25, w: 0.5, h: 0.5, ink: 1, light: 0 }),
    box,
  );
  // Half the box white and opaque, half transparent: ink 0.5, light 0.5.
  const half = new Uint8Array(4 * 2 * 4);
  for (let x = 0; x < 2; x++) half.set([255, 255, 255, 255], x * 4);
  half[3 * 4 * 2 + 1 * 4 + 3] = 255; // one black pixel in the last row's corner, so the box is the whole image
  const hp = contentBox(half, 4, 2);
  check("…ink is the share visible, light the mean light", hp?.ink === 0.375 && hp?.light === 0.25, hp);
  const { visualWeight } = await import("../src/lib/showLogo.ts");
  check("visualWeight: its light, or for art drawn white its ink", hp !== null && visualWeight(hp, false) === 0.25 && visualWeight(hp, true) === 0.375);
  check("…null when nothing is visible", contentBox(new Uint8Array(16), 2, 2) === null);
  // Its cost on a real-size logo (185 x 60, all visible): one pass.
  const big = new Uint8Array(185 * 60 * 4).fill(255);
  const t0 = performance.now();
  for (let i = 0; i < 20; i++) contentBox(big, 185, 60);
  console.log(`  (contentBox on a 185x60 logo: ${((performance.now() - t0) / 20).toFixed(3)} ms here)`);
}

console.log("the home's settle ask (GET /api/home-logos)");
{
  const { knownHomeLogo } = await import("../src/lib/showLogo.ts");
  check("knownHomeLogo: a known logo", knownHomeLogo(200001)?.url.endsWith(".png") === true);
  check("…undefined for a show not known yet, and nothing queued by asking", knownHomeLogo(999001) === undefined && knownHomeLogo(999001) === undefined && !asked.has("/tv/999001"));
  (globalThis as { __tvlogFakeAgent?: unknown }).__tvlogFakeAgent = { did: "did:plc:homelogos", assertDid: "did:plc:homelogos" };
  const { NextRequest } = await import("next/server");
  const { GET } = await import("../src/app/api/home-logos/route.ts");
  const call = (q: string) => GET(new NextRequest(`http://x/api/home-logos?${q}`));
  const t0 = performance.now();
  const res = await call("ids=200001,999001");
  const ms = performance.now() - t0;
  const body = (await res.json()) as { logos: Record<string, unknown> };
  check("answers what is known, leaves out what isn't", "200001" in body.logos && !("999001" in body.logos), body);
  check("never cached", res.headers.get("cache-control") === "no-store");
  console.log(`  (one ask: ${ms.toFixed(2)} ms here, Map lookups only)`);
  check("bad ids refused; more than 30 refused", (await call("ids=a,b")).status === 400 && (await call(`ids=${Array.from({ length: 31 }, (_, i) => i + 1).join(",")}`)).status === 400);
  let refused = 0;
  for (let i = 0; i < 8; i++) if ((await call("ids=1")).status === 429) refused++;
  check("rate limited per account", refused > 0, refused);
  const settle = fs.readFileSync(new URL("../src/components/HomeLogos.tsx", import.meta.url), "utf8");
  check("the client asks at most twice, on timers, never an interval", (settle.match(/setTimeout\(/g) ?? []).length === 2 && !/setInterval/.test(settle));
  const read = (f: string) => fs.readFileSync(new URL(f, import.meta.url), "utf8");
  const tile = read("../src/components/NextUpTile.tsx");
  const title = read("../src/components/ShowTitleLogo.tsx");
  check("logos never go through the image optimizer (TMDB's CDN copies, srcset)", /\.\.\.logoSources\(logo\.url\)/.test(tile) && /\.\.\.logoSources\(logo\.url\)/.test(title) && !/from "next\/image"/.test(title) && !/from "next\/image"/.test(tile));
  const { logoSources } = await import("../src/lib/tmdbCdnImage.ts");
  const src = logoSources("https://image.tmdb.org/t/p/w500/abc.png");
  check("…w185, w300, w500 from the same file (a PNG keeps its transparency)", src.srcSet === "https://image.tmdb.org/t/p/w185/abc.png 185w, https://image.tmdb.org/t/p/w300/abc.png 300w, https://image.tmdb.org/t/p/w500/abc.png 500w" && src.src.endsWith("/w300/abc.png"));
  // Search rows' posters and person photos take the same road.
  const { smallPosterSources, smallProfileSrc } = await import("../src/lib/tmdbCdnImage.ts");
  const poster = smallPosterSources("https://image.tmdb.org/t/p/w185/p.jpg");
  check("search posters: w92 / w154 / w185 straight from TMDB", poster.srcSet === "https://image.tmdb.org/t/p/w92/p.jpg 92w, https://image.tmdb.org/t/p/w154/p.jpg 154w, https://image.tmdb.org/t/p/w185/p.jpg 185w" && poster.src.endsWith("/w154/p.jpg"));
  check("search person photos: w185 (from any stored size)", smallProfileSrc("https://image.tmdb.org/t/p/h632/f.jpg") === "https://image.tmdb.org/t/p/w185/f.jpg");
  const parts = read("../src/components/search2/parts.tsx");
  check("search rows never go through the image optimizer", !/from "next\/image"/.test(parts) && /<SmallTmdbPoster/.test(parts) && !/<Poster\b/.test(parts));
}

{
  // Every other TMDB image too: posters, stills, backdrops, person photos.
  const { tmdbSources, isTmdbImage } = await import("../src/lib/tmdbCdnImage.ts");
  const at = (u: string, art: "poster" | "wide" | "profile") => tmdbSources(u, art).srcSet.split(", ").map((c) => c.replace(/^https:\/\/image\.tmdb\.org\/t\/p\/([a-z0-9]+)\/x\.jpg/, "$1"));
  check("posters: w92 / w154 / w185 / w342 / w500 / w780", JSON.stringify(at("https://image.tmdb.org/t/p/w500/x.jpg", "poster")) === JSON.stringify(["w92 92w", "w154 154w", "w185 185w", "w342 342w", "w500 500w", "w780 780w"]), at("https://image.tmdb.org/t/p/w500/x.jpg", "poster"));
  check("stills and backdrops: w300 / w500 / w780 / w1280 (from original too)", JSON.stringify(at("https://image.tmdb.org/t/p/original/x.jpg", "wide")) === JSON.stringify(["w300 300w", "w500 500w", "w780 780w", "w1280 1280w"]));
  check("person photos: w45 / w185 / w300 / h632", JSON.stringify(at("https://image.tmdb.org/t/p/w185/x.jpg", "profile")) === JSON.stringify(["w45 45w", "w185 185w", "w300 300w", "h632 421w"]));
  check("a TMDB URL is recognised, anything else is not", isTmdbImage("https://image.tmdb.org/t/p/w780/a.jpg") && !isTmdbImage("https://cdn.bsky.app/img/avatar/plain/x@jpeg") && !isTmdbImage(null));
  // next/image is left only for Bluesky avatars and the install page's own files.
  const AVATAR_ONLY = ["ActivityFeed", "DiaryNotes", "DiscoverRow", "FriendsRow", "InstallSteps", "NoteLike", "NotePage", "NoteReplies", "NotificationsList", "PeopleList", "ProfileHeader", "PublicViews", "WatchedByLine"];
  const users: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) walk(f);
      else if (/\.tsx?$/.test(e.name) && /from "next\/image"/.test(fs.readFileSync(f, "utf8"))) users.push(path.basename(f).replace(/\.tsx?$/, ""));
    }
  };
  walk(new URL("../src", import.meta.url).pathname);
  const unexpected = users.filter((u) => !AVATAR_ONLY.includes(u) && u !== "TmdbImage" && u !== "prefetchArt");
  check("next/image only where it draws avatars (TmdbImage keeps it for a non-TMDB URL)", unexpected.length === 0, unexpected);
  const read = (f: string) => fs.readFileSync(new URL(f, import.meta.url), "utf8");
  for (const f of ["DiscoverRow", "NotePage"]) {
    const src = read(`../src/components/${f}.tsx`);
    const tmdbish = [...src.matchAll(/<Image src=\{([^}]+)\}/g)].map((m) => m[1]).filter((v) => !/avatar/i.test(v));
    check(`${f}: its next/image elements are avatars only`, tmdbish.length === 0, tmdbish);
  }
}

fs.rmSync(DATA, { recursive: true, force: true });

if (failures > 0) {
  console.log(`\n${failures} check(s) FAILED`);
  process.exit(1);
}
console.log("\nall checks passed");
