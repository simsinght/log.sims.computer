/**
 * Home's Next up tile logos (src/lib/showLogo.ts peekShowLogo): never a
 * wait (a Map lookup; unknown shows answer null at once), the picks run in
 * the background at most HOME_LOGO_JOBS (2) at once with at most 24
 * waiting, each show once, and a later view has the logo. TMDB stubbed (a
 * slow images answer, one light PNG logo per show), sharp real. No network.
 * Run: node scripts/home-logo-check.ts.
 */
import "./app-loader.ts";
import { createRequire } from "node:module";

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

if (failures > 0) {
  console.log(`\n${failures} check(s) FAILED`);
  process.exit(1);
}
console.log("\nall checks passed");
