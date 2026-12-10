/**
 * Checks for the first-sign-up welcome (src/lib/welcome.ts): who counts as
 * signing in for the first time, never twice, no Bluesky read on sign-in
 * itself, and the discard (nobody found / Skip leaves the account not opted
 * in, nothing stored). No network. Run with `node scripts/welcome-check.ts`.
 */
import fs from "node:fs";
import { isFirstSignIn, welcomeReadAllowed, WELCOME_READ_WINDOW_MS } from "../src/lib/welcome.ts";
import { openStore } from "../src/lib/appview/store.ts";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}
const src = (f: string) => fs.readFileSync(new URL(`../${f}`, import.meta.url), "utf8");

console.log("who is signing in for the first time");
{
  check("never seen, not indexed, admitted: first", isFirstSignIn({ seenBefore: false, indexed: false, refused: false }));
  check("seen before (accounts-seen.json): not first", !isFirstSignIn({ seenBefore: true, indexed: false, refused: false }));
  check("indexed (appview accounts): not first", !isFirstSignIn({ seenBefore: false, indexed: true, refused: false }));
  check("refused at the guest ceiling: no welcome", !isFirstSignIn({ seenBefore: false, indexed: false, refused: true }));
  for (const f of ["src/app/api/auth/callback/route.ts", "src/lib/atproto/passwordSession.ts"]) {
    const s = src(f);
    const decided = s.indexOf("const seenBefore = t.hasSeen(did) || !!getStore()?.getAccount(did);");
    const admitted = s.indexOf("t.admitSignIn(");
    check(`${f}: decided before the account is recorded`, decided > 0 && decided < admitted);
    check(`${f}: the mark rides in the session cookie (survives the OAuth round trip)`, /if \(isFirstSignIn\(\{ seenBefore[^)]*\}\)\) session\.welcome = true;/.test(s));
    check(`${f}: no Bluesky read at sign-in`, !/refreshFollows|welcomeListFor|getFollows|setBlueskySuggest/.test(s));
  }
}

console.log("never twice");
{
  const start = src("src/app/api/welcome/start/route.ts");
  check("start clears the mark before anything renders", /session\.welcome = undefined;[\s\S]*await session\.save\(\);[\s\S]*\/welcome/.test(start));
  const read = src("src/app/api/welcome/route.ts");
  check("the list is read only inside the window, and the read closes it", /welcomeReadAllowed\(session\.welcomeUntil/.test(read) && /session\.welcomeUntil = undefined;\s*await session\.save\(\);/.test(read));
  const t0 = 1_000_000;
  check("window: open right after start", welcomeReadAllowed(t0 + WELCOME_READ_WINDOW_MS, t0));
  check("window: closed after it, or without start", !welcomeReadAllowed(t0, t0 + 1) && !welcomeReadAllowed(undefined, t0));
  const home = src("src/app/page.tsx");
  check("the home sends a marked session to start (once)", /if \(session\.welcome\) redirect\("\/api\/welcome\/start"\);/.test(home));
}

console.log("the list read is discarded: not opted in unless they follow someone");
{
  const s = openStore(":memory:");
  const V = "did:plc:viewerzzzzzzzzzzzzzzzzzz";
  const A = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
  s.setBskySuggest(V, true, 1);
  s.replaceFollows(V, [A], false, 1);
  s.clearBskySuggest(V);
  check("after the welcome's read: never answered, nothing stored", s.bskySuggest(V) === null && s.followList(V) === null && s.blueskyFollowsOnTvlog(V, 10).length === 0);
  const server = src("src/lib/friends/server.ts");
  check("welcomeListFor always discards (finally), found or not", /export async function welcomeListFor[\s\S]*?finally \{[\s\S]*?store\.clearBskySuggest\(viewer\);/.test(server));
  const screen = src("src/components/WelcomeScreen.tsx");
  check("Skip and nobody found go home without opting in", /onClick=\{\(\) => router\.replace\("\/"\)\}/.test(screen) && /!body\.people\?\.length\) return router\.replace\("\/"\)/.test(screen));
  check("following anyone opts in (Follow all endpoint, or PUT on the first chip follow)", /\/api\/suggestions\/follow-all/.test(screen) && /\/api\/suggestions\/bluesky", \{ method: "PUT" \}/.test(screen));
  s.close();
}

console.log(failures ? `\n${failures} FAILED` : "\nall welcome checks passed");
process.exit(failures ? 1 : 0);
