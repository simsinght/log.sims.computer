/**
 * Offline checks for the signed-out pages (src/lib/signedOut.ts, the preview
 * shell, the middleware): they read only what tvlog holds (no PDS read, no
 * network handle resolution, no TMDB request, nothing that registers or
 * backfills an account); a non-public note is indistinguishable from a
 * missing one; signed-out responses are cacheable and signed-in ones never
 * get those headers; the per-address limits. No network.
 * Run: node scripts/signed-out-check.ts
 */
import "./app-loader.ts";
import fs from "node:fs";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}
const read = (p: string) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

console.log("reads only the index and caches (source)");
const so = code(read("src/lib/signedOut.ts") + read("src/lib/signedOutActor.ts"));
check("no PDS reads, no network profiles, no handle resolution, no fetch", !/getPublicRecord|listPublicRecords|resolveActor|profilesFor|personView|personData\(|fetch\(|didDocInfo/.test(so));
check("accounts: the index (getAccount / accountByHandle) only", /st\.getAccount\(s\)/.test(so) && /st\.accountByHandle\(/.test(so));
check("an account whose diary is in a space is not shown", /acct\.routing !== "public"\) return null/.test(so));
check("TMDB: cache-only reads", /getShowDetailCachedOnly/.test(so) && !/getShowDetail\(|getShowDetailShared|ForPreview|enrichRecentSeasons/.test(so));
check("profile data: the index's person data only", /personDataFromIndex\(actor\.did\)/.test(so));
check("nothing registers, backfills or wants a profile", !/wantProfiles|wantTvName|addAccount|upsertAccount|backfill|memberDisplayName/.test(so));
check("replies: public ones only, from the index", /r\.visibility === "public" && r\.text/.test(so) && !/friendsTexts|threadFor/.test(so));
check("lists: public only", /!l\.home \|\| l\.home === "public"/.test(so));
const data = code(read("src/lib/preview/data.ts"));
const prof = data.slice(data.indexOf("async function profilePreview"), data.indexOf("function keyOf"));
check("the profile preview (metadata, card) is index-only too", /publicActor\(input\)/.test(prof) && !/resolveActor|actorCached/.test(prof));

console.log("a non-public note is a missing note (source)");
const page = read("src/app/preview/[...path]/page.tsx");
check("note: the full view only for publicNote's answer; else the generic shell", /const note = await publicNote\(target\.author, target\.rkey\);\s*if \(note\)/.test(page));
check("publicNote: the same null for not public / missing / not indexed / space diary", /if \(!actor \|\| actor\.did !== author\) return null;/.test(so) && /if \(!preview\) return null;/.test(so));

console.log("cache headers and limits (middleware)");
process.env.SESSION_SECRET = "x".repeat(40);
const { middleware, SIGNED_OUT_CACHE } = await import("../src/middleware.ts");
const { NextRequest } = await import("next/server");
const { sealData } = await import("iron-session");
const { SESSION_COOKIE } = await import("../src/lib/sessionOptions.ts");
const cookie = `${SESSION_COOKIE}=${await sealData({ did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" }, { password: process.env.SESSION_SECRET })}`;
async function mw(p: string, init: { cookie?: string; ip?: string } = {}) {
  const headers = new Headers({ host: "localhost:3000", "cf-connecting-ip": init.ip ?? "203.0.113.1" });
  if (init.cookie) headers.set("cookie", init.cookie);
  return middleware(new NextRequest(`http://localhost:3000${p}`, { headers }));
}
check("SIGNED_OUT_CACHE: public, no browser cache, short CDN cache", SIGNED_OUT_CACHE === "public, max-age=0, s-maxage=60, stale-while-revalidate=300");
for (const p of ["/note/did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/3lzzzzzzzzz2a", "/profile/alice.example.com", "/show/1"]) {
  const out = await mw(p, { ip: "203.0.113.2" });
  check(`signed out ${p}: cacheable, noindex, no cookie`, out.headers.get("cache-control") === SIGNED_OUT_CACHE && out.headers.get("x-robots-tag") === "noindex, nofollow" && !out.headers.get("set-cookie"));
  const signedIn = await mw(p, { cookie, ip: "203.0.113.2" });
  check(`signed in ${p}: never the public cache headers`, signedIn.headers.get("cache-control") !== SIGNED_OUT_CACHE && !signedIn.headers.get("x-middleware-rewrite"));
}
let limited = 0;
for (let i = 0; i < 40; i++) if ((await mw("/show/2", { ip: "198.51.100.7" })).status === 429) limited++;
check("signed-out renders: 30 at once per address, then 429", limited === 10, limited);
check("another address is unaffected", (await mw("/show/2", { ip: "198.51.100.8" })).status !== 429);
const img = await mw("/_next/image?url=https%3A%2F%2Fimage.tmdb.org%2Ft%2Fp%2Fw342%2Fa.jpg&w=256&q=75", { ip: "198.51.100.9" });
check("signed-out image optimizer: passes (limited on its own allowance)", img.headers.get("x-middleware-next") === "1");

console.log(failures ? `\n${failures} failure(s)` : "\nall ok");
process.exit(failures ? 1 : 0);
