/**
 * Offline checks for what Share hands the system share sheet
 * (src/lib/sharePayload.ts, src/components/ShareButton.tsx): the link and
 * title only, never `text` (on iOS, text + url are two pasteboard items and
 * Safari's address bar pastes the text); the no-share-sheet fallback copies
 * the bare link; the profile header shares the public /profile/<handle>, not
 * /profile (which is whoever is signed in).
 * No network, no accounts. Run: node scripts/share-payload-check.ts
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
const { sharePayload } = await import("../src/lib/sharePayload.ts");
const { profileHref } = await import("../src/lib/routes.ts");

const url = "https://tv.stim.at/profile/stimmy.example";
const p = sharePayload("stimmy on tvlog", url);
check("payload is title + url", JSON.stringify(p) === JSON.stringify({ title: "stimmy on tvlog", url }), p);
check("payload has no text", !("text" in p), p);

const button = fs.readFileSync("src/components/ShareButton.tsx", "utf8");
check("ShareButton shares sharePayload(title, url)", button.includes("navigator.share(sharePayload(title, url))"));
check("ShareButton passes no text", !/text\s*:/.test(button));
check("fallback copies the bare url", button.includes("clipboard.writeText(url)"));

const header = fs.readFileSync("src/components/ProfileHeader.tsx", "utf8");
check("profile header shares profileHref(handle) by default", header.includes("path={sharePath ?? profileHref(handle)}"));
check("profile header has no /profile default", !/sharePath\s*=\s*"\/profile"/.test(header));
check("profileHref(handle)", profileHref("stimmy.example") === "/profile/stimmy.example");
check("profileHref(did)", profileHref("did:plc:abc123") === "/profile/did:plc:abc123");

// Every Share entry point goes through ShareButton (no direct navigator.share).
function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : [],
  );
}
const direct = walk("src").filter((f) => f !== "src/components/ShareButton.tsx" && fs.readFileSync(f, "utf8").includes("navigator.share"));
check("navigator.share only in ShareButton", direct.length === 0, direct);

if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log("\nall ok");
