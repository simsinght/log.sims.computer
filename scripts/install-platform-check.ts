/**
 * Checks for the install steps' browser guess (src/lib/installPlatform.ts):
 * Safari by its Version/ major (the OS token is frozen at 18 since Safari
 * 26), other iOS browsers and in-app web views by their tokens, Android,
 * desktop, and an iPad sending a Mac UA. Plus the /install page wiring: all
 * three step sets, newest first in the switch. No network. Run with
 * `node scripts/install-platform-check.ts`.
 */
import fs from "node:fs";
import { initialSteps, installPlatform, stepsForMajor } from "../src/lib/installPlatform.ts";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}
const src = (f: string) => fs.readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const UA = {
  safari18: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1",
  safari17: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.7 Mobile/15E148 Safari/604.1",
  // Safari 26 and 27: OS token frozen at 18_6 / 18_7, Version/ real.
  safari26: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1",
  safari27: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Mobile/15E148 Safari/604.1",
  safari28: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/28.0 Mobile/15E148 Safari/604.1",
  ipadAsMac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.1 Safari/605.1.15",
  ipad: "Mozilla/5.0 (iPad; CPU OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.1 Mobile/15E148 Safari/604.1",
  chromeIos27: "Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/143.0.7499.92 Mobile/15E148 Safari/604.1",
  chromeIos18: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/138.0.7204.156 Mobile/15E148 Safari/604.1",
  firefoxIos: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/145.0 Mobile/15E148 Safari/605.1.15",
  facebook: "Mozilla/5.0 (iPhone; CPU iPhone OS 27_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/500.0.0.31.110;FBBV/700000000;FBDV/iPhone17,1;FBMD/iPhone;FBSN/iOS;FBSV/27.1;FBSS/3;FBCR/;FBID/phone;FBLC/en_US;FBOP/80]",
  instagram: "Mozilla/5.0 (iPhone; CPU iPhone OS 27_2_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 455.0.0.0.0 (iPhone17,1; iOS 27_2_1; en_US; en; scale=3.00; 1206x2622; 800000000)",
  googleApp: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) GSA/400.0.800000000 Mobile/15E148 Safari/604.1",
  webview: "Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
  android: "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36",
  macSafari: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.1 Safari/605.1.15",
  windowsChrome: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36",
};

console.log("Safari on iPhone: by Version/, not the frozen OS token");
{
  check("Safari 18: Share-button steps", same(installPlatform(UA.safari18), { kind: "ios-safari", steps: "18" }));
  check("Safari 17: Share-button steps", same(installPlatform(UA.safari17), { kind: "ios-safari", steps: "18" }));
  check("Safari 26 (OS says 18_6): ··· steps", same(installPlatform(UA.safari26), { kind: "ios-safari", steps: "26" }));
  check("Safari 27.2 (OS says 18_7): menu-button steps", same(installPlatform(UA.safari27), { kind: "ios-safari", steps: "27" }));
  check("a newer Safari: the newest steps", same(installPlatform(UA.safari28), { kind: "ios-safari", steps: "27" }));
  check("iPad sending a Mac UA (touch points): Safari, Share-button steps", same(installPlatform(UA.ipadAsMac, 5), { kind: "ios-safari", steps: "18" }));
  check("iPad UA: Share-button steps", same(installPlatform(UA.ipad), { kind: "ios-safari", steps: "18" }));
  check("unknown version on an iPhone: the newest steps", stepsForMajor(null) === "27");
}

console.log("other iOS browsers: their own Share, Safari steps for the real OS");
{
  check("Chrome on iOS 27", same(installPlatform(UA.chromeIos27), { kind: "ios-browser", browser: "Chrome", steps: "27" }));
  check("Chrome on iOS 18", same(installPlatform(UA.chromeIos18), { kind: "ios-browser", browser: "Chrome", steps: "18" }));
  check("Firefox on iOS 26", same(installPlatform(UA.firefoxIos), { kind: "ios-browser", browser: "Firefox", steps: "26" }));
}

console.log("in-app browsers: open in Safari first");
{
  check("Facebook", same(installPlatform(UA.facebook), { kind: "ios-in-app", app: "Facebook", steps: "27" }));
  check("Instagram", same(installPlatform(UA.instagram), { kind: "ios-in-app", app: "Instagram", steps: "27" }));
  check("the Google app (has a Safari/ token)", same(installPlatform(UA.googleApp), { kind: "ios-in-app", app: "the Google app", steps: "26" }));
  check("an unnamed web view (no Safari/ token)", same(installPlatform(UA.webview), { kind: "ios-in-app", app: null, steps: "27" }));
}

console.log("not iOS");
{
  check("Android", same(installPlatform(UA.android), { kind: "android" }));
  check("Mac Safari (no touch): desktop", same(installPlatform(UA.macSafari, 0), { kind: "desktop" }));
  check("Windows Chrome: desktop", same(installPlatform(UA.windowsChrome), { kind: "desktop" }));
  check("empty UA: desktop", same(installPlatform(""), { kind: "desktop" }));
  check("not iOS starts on the newest steps", initialSteps({ kind: "desktop" }) === "27");
}

console.log("/install wiring");
{
  const steps = src("src/components/InstallSteps.tsx");
  check("three step sets", /"27": \[/.test(steps) && /"26": \[/.test(steps) && /"18": \[/.test(steps));
  check("newest flow names View More", /View More/.test(steps.slice(steps.indexOf('"27": ['), steps.indexOf('"26": ['))));
  const sets = ['"27": [', '"26": [', '"18": ['].map((k) => steps.indexOf(k));
  const part = (i: number) => steps.slice(sets[i], sets[i + 1] ?? undefined);
  check("Open as Web App in the 27 and 26 Add steps, not 18's (it came with iOS 26)", /finishSteps\(origin, true\)/.test(part(0)) && /finishSteps\(origin, true\)/.test(part(1)) && /finishSteps\(origin, false\)/.test(part(2)));
  const guide = src("src/components/InstallGuide.tsx");
  const order = ['v: "27"', 'v: "26"', 'v: "18"'].map((s) => guide.indexOf(s));
  check("switch: newest first", order.every((x, i) => x > 0 && (i === 0 || x > order[i - 1])), order);
  check("every set rendered (switching never needs a request)", /OPTIONS\.map\(\(\{ v \}\) =>[\s\S]*hidden=\{steps !== v\}/.test(guide));
  check("in-app browsers told to open in Safari", /Open this page in Safari/.test(guide));
  const page = src("src/app/install/page.tsx");
  check("server guesses from the request's UA", /installPlatform\(\(await headers\(\)\)\.get\("user-agent"\)/.test(page));
  check("banner uses the same guess", /installPlatform\(navigator\.userAgent, navigator\.maxTouchPoints\)/.test(src("src/components/InstallPrompt.tsx")));
}

if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log("\nall passed");
