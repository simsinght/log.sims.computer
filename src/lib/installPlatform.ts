// Which "add to home screen" steps to show first (/install, the install
// banner). A hint only: every variant stays one tap away on the page.
//
// iPhone Safari's path to Add to Home Screen has changed twice:
//   - iOS 18 and earlier: the Share button in the toolbar.
//   - iOS 26 (compact tab bar, the default): ··· at the right of the bottom
//     bar, then Share.
//   - iOS 27 (compact tab bar): the ··· button became a Tabs button; Share
//     moved to the page menu at the left end of the address bar, and the
//     share sheet folds its action list behind "View More".
// With Safari's Bottom or Top tab layout (iOS 26 and later), Share is in the
// toolbar again and the iOS 18 steps apply; the UA can't tell layouts apart.
// iPad Safari has Share in its toolbar too, so iPads start on those steps.
//
// Telling them apart: since Safari 26 the OS token in Safari's user agent is
// frozen (it keeps saying iPhone OS 18_6), but the Version/NN token still
// follows Safari's major version, which ships with and matches the iOS major
// (Safari 26 release notes; webkit.org bug 298260). Other iOS browsers
// (Chrome, Firefox, Edge) are not frozen, so their OS token is real.
// Pure: no window; the server passes the request's UA, the client passes
// navigator's plus the iPad hint.

export type SafariSteps = "27" | "26" | "18";

export type InstallPlatform =
  /** Safari on iPhone/iPad; `steps` is the generation to show first. */
  | { kind: "ios-safari"; steps: SafariSteps }
  /** Chrome, Firefox, Edge… on iOS: they offer Add to Home Screen from their
   *  own Share menu (iOS 16.4+); Safari's steps are shown for the same iOS. */
  | { kind: "ios-browser"; browser: string; steps: SafariSteps }
  /** A web view inside another app (Facebook, Instagram, the Google app…):
   *  no Add to Home Screen there; open the page in Safari first. */
  | { kind: "ios-in-app"; app: string | null; steps: SafariSteps }
  | { kind: "android" }
  | { kind: "desktop" };

/** The newest steps: the default on an iPhone when nothing says otherwise. */
export const NEWEST_STEPS: SafariSteps = "27";

export function stepsForMajor(major: number | null): SafariSteps {
  if (major === null || !Number.isFinite(major)) return NEWEST_STEPS;
  if (major >= 27) return "27";
  if (major >= 26) return "26";
  return "18";
}

const OTHER_BROWSERS: [RegExp, string][] = [
  [/\bCriOS\//, "Chrome"],
  [/\bFxiOS\//, "Firefox"],
  [/\bEdgiOS\//, "Edge"],
  [/\bOPiOS\/|\bOPT\//, "Opera"],
  [/\bDdg\//, "DuckDuckGo"],
];

// In-app web views that name themselves. Others (a plain WKWebView) show up
// as an iOS WebKit UA with no Safari/ token at all. An in-app browser built
// on SFSafariViewController (Bluesky's, for one) sends Safari's own UA and
// can't be told apart; the page says what to do there in words.
const IN_APP: [RegExp, string][] = [
  [/\bFBAN\/|\bFBAV\/|\bFB_IAB\//, "Facebook"],
  [/\bInstagram\b/, "Instagram"],
  [/\bThreads\b/, "Threads"],
  [/\bLinkedInApp\b/, "LinkedIn"],
  [/\bGSA\//, "the Google app"],
  [/\bMicroMessenger\//, "WeChat"],
  [/\bLine\//, "LINE"],
  [/\bSnapchat\b/, "Snapchat"],
  [/\bTwitter\b/, "X"],
  [/\bDiscord\//, "Discord"],
];

function major(re: RegExp, ua: string): number | null {
  const m = re.exec(ua);
  return m ? Number(m[1]) : null;
}

export function installPlatform(
  ua: string,
  // navigator.maxTouchPoints: iPadOS sends a Mac UA by default; a Mac with
  // touch points is an iPad. Unknown on the server.
  maxTouchPoints = 0,
): InstallPlatform {
  if (/Android/i.test(ua)) return { kind: "android" };
  const ios =
    /iPhone|iPad|iPod/.test(ua) ||
    (/Macintosh/.test(ua) && maxTouchPoints > 1);
  if (!ios) return { kind: "desktop" };

  // Real OS major from the OS token (accurate outside Safari, frozen at 18
  // inside it; iPad-as-Mac has none).
  const os = major(/\bOS (\d+)[_.]\d+/, ua);
  const version = major(/\bVersion\/(\d+)/, ua);

  for (const [re, app] of IN_APP) {
    if (re.test(ua)) return { kind: "ios-in-app", app, steps: stepsForMajor(os) };
  }
  for (const [re, browser] of OTHER_BROWSERS) {
    if (re.test(ua)) return { kind: "ios-browser", browser, steps: stepsForMajor(os) };
  }
  // A WebKit view with no Safari/ token: someone's app, unnamed.
  if (!/\bSafari\//.test(ua)) {
    return { kind: "ios-in-app", app: null, steps: stepsForMajor(os) };
  }
  // iPad Safari keeps a full toolbar with Share in it (iPadOS 26 dropped the
  // compact tab bar; 26.4 brought it back only as an option).
  if (/iPad/.test(ua) || /Macintosh/.test(ua)) return { kind: "ios-safari", steps: "18" };
  // Safari: the Version/ major, not the (frozen) OS token. Before Safari 26
  // the two agreed anyway.
  return { kind: "ios-safari", steps: stepsForMajor(version ?? os) };
}

/** The steps a platform starts on (the newest when it isn't iOS). */
export function initialSteps(p: InstallPlatform): SafariSteps {
  return "steps" in p ? p.steps : NEWEST_STEPS;
}
