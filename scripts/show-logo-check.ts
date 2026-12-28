/**
 * The show page's title logo (src/lib/showLogo.ts): the tone rule that keeps
 * dark logos off the dark page, and the cache policy for the images request.
 * No network. Run: node scripts/show-logo-check.ts.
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

const { toneOfPixels } = await import("../src/lib/showLogo.ts");
const { policyFor, cacheKey } = await import("../src/lib/tmdbCache/cache.ts");

// RGBA pixels: `n` of one colour, plus transparent ones that must not count.
function px(colour: [number, number, number], n: number, transparent = 50): Uint8Array {
  const out = new Uint8Array((n + transparent) * 4);
  for (let i = 0; i < n; i++) out.set([...colour, 255], i * 4);
  return out;
}
function mix(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

console.log("logo tones");
check("white lettering: light", toneOfPixels(px([250, 250, 250], 100)) === "light");
check("yellow lettering: light", toneOfPixels(px([240, 200, 40], 100)) === "light");
check("black lettering: dark, monochrome (drawn white)", toneOfPixels(px([10, 10, 10], 100)) === "dark-mono");
check("dark grey: dark, monochrome", toneOfPixels(px([60, 60, 60], 100)) === "dark-mono");
check("mid grey: reads", toneOfPixels(px([128, 128, 128], 100)) === "light");
check("dark red: dark, coloured (skipped)", toneOfPixels(px([110, 10, 10], 100)) === "dark-colour");
check("bright red (Mr. Robot): reads", toneOfPixels(px([230, 30, 30], 100)) === "light");
check("navy: dark, coloured", toneOfPixels(px([20, 30, 90], 100)) === "dark-colour");
check("transparent pixels don't count", toneOfPixels(px([250, 250, 250], 0, 100)) === "unknown");
check("black with 45% white: reads", toneOfPixels(mix(px([0, 0, 0], 55, 0), px([255, 255, 255], 45, 0))) === "light");
check("black with a fifth white: dark", toneOfPixels(mix(px([0, 0, 0], 80, 0), px([255, 255, 255], 20, 0))) === "dark-mono");

console.log("the images request's cache");
const key = cacheKey("/tv/1396/images?include_image_language=en,null");
const DAY = 24 * 3600 * 1000;
check("cached, a month fresh and five more months served while refreshed", policyFor(key)?.freshMs === 30 * DAY && policyFor(key)?.graceMs === 150 * DAY, key);
check("with the original language too", policyFor(cacheKey("/tv/230034/images?include_image_language=en,hi,null")) !== null);

console.log("the sweep keeps images rows past the usual 30 days");
{
  const { openCacheStore } = await import("../src/lib/tmdbCache/store.ts");
  const { LONG_LIVED, HARD_MAX_AGE_MS } = await import("../src/lib/tmdbCache/cache.ts");
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "show-logo-check-"));
  const store = openCacheStore(path.join(dir, "c.db"));
  const now = Date.now();
  const imagesKey = cacheKey("/tv/1/images?include_image_language=en,null");
  store.put("/tv/1?append_to_response=external_ids", "{}", now - 40 * DAY);
  store.put(imagesKey, "{}", now - 40 * DAY);
  store.put(cacheKey("/tv/2/images?include_image_language=en,null"), "{}", now - 200 * DAY);
  // The sweep's two passes (cache.ts sweep).
  store.pruneFetchedBefore(now - HARD_MAX_AGE_MS, { notLike: LONG_LIVED.map((l) => l.like) });
  for (const l of LONG_LIVED) store.pruneFetchedBefore(now - l.maxAgeMs, { like: l.like });
  check("a 40-day show detail row is pruned", store.get("/tv/1?append_to_response=external_ids") === null);
  check("a 40-day images row is kept", store.get(imagesKey) !== null, imagesKey);
  check("a 200-day images row is pruned", store.get(cacheKey("/tv/2/images?include_image_language=en,null")) === null);
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

if (failures > 0) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall show-logo checks passed");
