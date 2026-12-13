/**
 * Offline checks for the name line of someone with no display name
 * (src/lib/displayName.ts handleAsName / displayNameFor, and the places that
 * use it): a handle under a shared host (the sign-up hosts) names them by its
 * first label, a custom domain by the whole handle, a DID stays a DID; the
 * profile header always has the @handle line (not for a DID); every name
 * line with a handle fallback goes through the helper.
 * No network, no accounts. Run: node scripts/handle-name-check.ts
 */
import fs from "node:fs";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}
const { handleAsName, displayNameFor, personName } = await import("../src/lib/displayName.ts");
const { friendName } = await import("../src/lib/friends/feed.ts");
const { SIGNUP_PROVIDERS } = await import("../src/lib/signupProviders.ts");

const cases: [string | null | undefined, string | null][] = [
  ["mksprout.bsky.social", "mksprout"],
  ["MkSprout.Bsky.Social", "MkSprout"],
  ["@alice.bsky.social", "alice"],
  ["someone.blacksky.app", "someone"],
  ["someone.eurosky.social", "someone"],
  ["sims.computer", "sims.computer"],
  ["sim.pds.sims.computer", "sim.pds.sims.computer"],
  ["a.b.bsky.social", "a.b.bsky.social"],
  ["bsky.social", "bsky.social"],
  ["notbsky.social", "notbsky.social"],
  ["did:plc:wwvjascsae2ceykkecsgnmeo", "did:plc:wwvjascsae2ceykkecsgnmeo"],
  [null, null],
  ["", null],
];
for (const [h, want] of cases) check(`handleAsName(${JSON.stringify(h)}) = ${JSON.stringify(want)}`, handleAsName(h) === want, handleAsName(h));
check("every sign-up host is a shared host", SIGNUP_PROVIDERS.every((p) => handleAsName(`x.${p.host}`) === "x"));
check("display names win (tvlog, then Bluesky)", displayNameFor({ tvDisplayName: "stimmy", displayName: "Sim", handle: "sims.computer" }) === "stimmy" && displayNameFor({ displayName: "Sim", handle: "x.bsky.social" }) === "Sim");
check("no display name: the handle as a name", displayNameFor({ handle: "mksprout.bsky.social" }) === "mksprout" && personName({ displayName: "  ", handle: "sims.computer" }) === "sims.computer");
check("friendName uses it too", friendName({ handle: "mksprout.bsky.social" } as never) === "mksprout" && friendName({ displayName: "M", handle: "mksprout.bsky.social" } as never) === "M");
check("the short form is one switch", /const SHORT_HANDLE_NAMES = true;/.test(fs.readFileSync("src/lib/displayName.ts", "utf8")));

const header = fs.readFileSync("src/components/ProfileHeader.tsx", "utf8");
check("header: name from handleAsName, the @handle line always (not for a DID)", /displayName\?\.trim\(\) \|\| handleAsName\(handle\)/.test(header) && /\{!isDid && <p[^>]*>@\{handle\}<\/p>\}/.test(header));
// No name line falls back to a bare handle any more.
const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? files(`${dir}/${d.name}`) : /\.tsx?$/.test(d.name) ? [`${dir}/${d.name}`] : []));
const bare = /(friendName\([^)]*\)|displayName[?.\w()]*|\.name[?.\w()]*)\s*(\?\?|\|\|)\s*[\w.?]*\bhandle\b(?!\w|\()/;
// Not name lines: the avatar's initial letter where the handle line is
// shown anyway (the sign-in handle picker, the saved account on /login).
const INITIAL_ONLY = new Set(["src/app/login/LoginForm.tsx", "src/components/HandleTypeahead.tsx"]);
const offenders = files("src").filter((f) => !INITIAL_ONLY.has(f) && bare.test(fs.readFileSync(f, "utf8")));
check("no name line falls back to a bare handle", offenders.length === 0, offenders);

console.log(failures === 0 ? "\nall handle-name checks passed" : `\n${failures} handle-name check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
