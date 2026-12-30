/**
 * Offline checks for EpisodeArt's in-place image change (src/components/ArtImage.tsx):
 * a tile kept by its show (home's Next up, keyed by tmdbId) gets the next
 * episode's URL after a log; the old bitmap must never show under the new
 * title. Source checks: a new URL is a new element (keyed), hidden behind the
 * page-loading grey pulse until loaded, cached images shown before paint,
 * a short fade (none with reduced motion), errors end the wait, and every
 * EpisodeArt image goes through it.
 * Run: node scripts/episode-art-check.ts
 */
import fs from "node:fs";

let failures = 0;
function check(name: string, cond: boolean): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}`);
  }
}
const src = (p: string) => fs.readFileSync(p, "utf8");
const art = src("src/components/ArtImage.tsx");
const ep = src("src/components/EpisodeArt.tsx");
check("a new URL is a new <img> (keyed by src), never the old bitmap reused", /<TmdbImage\s+key=\{src\}/.test(art));
check("until the new URL has loaded: hidden, with the page-loading grey pulse over the frame", /const waiting = ready !== src;/.test(art) && /waiting \? "opacity-0" : "opacity-100"/.test(art) && /\{waiting && <div aria-hidden className="absolute inset-0 animate-pulse bg-raised" data-art-loading \/>\}/.test(art));
check("the first URL shows as before (visible from the server HTML)", /useState\(src\)/.test(art));
check("an image already cached shows before paint, without a fade", /useLayoutEffect\(\(\) => \{[\s\S]*?el\?\.complete && el\.naturalWidth > 0\)[\s\S]*?setFade\(false\)/.test(art));
check("a loaded image fades in over 150ms; none with reduced motion", /transition-opacity duration-150 motion-reduce:transition-none/.test(art) && /onLoad=\{\(\) => \{[\s\S]*?setFade\(true\)/.test(art));
check("a failed image ends the wait (the frame's own fallback background)", /onError=\{\(\) => setReady\(src\)\}/.test(art));
check("every EpisodeArt image goes through ArtImage (still/backdrop and poster)", (ep.match(/<ArtImage /g) ?? []).length === 2 && !/<Image\b/.test(ep));
check("Next up cards are keyed by show, so their art changes in place (why this is needed)", /<WatchingCard\s+key=\{show\.tmdbId\}/.test(src("src/components/Watching.tsx")) && /<EpisodeArt/.test(src("src/components/NextUpTile.tsx")));
console.log(failures === 0 ? "\nall episode-art checks passed" : `\n${failures} episode-art check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
