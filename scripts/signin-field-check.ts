/**
 * Offline checks for the sign-in field (src/app/login, HandleTypeahead):
 *  - signInIdentifier (src/lib/signInIdentifier.ts): trimmed, one leading
 *    "@" dropped, DIDs and PDS URLs unchanged, nothing left = null.
 *  - /api/auth/login with "@name": the identifier that reaches resolution and
 *    authorize is "name" (the OAuth module is a recording stub, so no
 *    network); a bare "@" is the "missing" answer.
 *  - The page's source keeps what it had: the iOS-safe field (16px text,
 *    inputMode email, autocomplete username, no autocapitalize, autocorrect
 *    or spellcheck), the "Create an account" sheet and its provider list
 *    untouched, the error messages, and the (i) note placed by CSS alone
 *    (no getBoundingClientRect / viewport sums).
 *  - The placeholder's handles and the note's marks follow the "Create an
 *    account" providers, in their order; the rotation starts on bsky.social
 *    and holds still for focus, a hidden tab and reduced motion.
 * No network, no accounts. Run: node scripts/signin-field-check.ts
 */
import "./app-loader.ts";
import fs from "node:fs";
import { register } from "node:module";
import { pathToFileURL } from "node:url";

const stub = (src: string) => `data:text/javascript,${encodeURIComponent(src)}`;
const STUBS: Record<string, string> = {
  "next/headers": stub(
    `export async function headers() { return new Headers({ host: "tv.example.com", "x-forwarded-proto": "https" }); }
     export async function cookies() { return { get() {}, set() {}, delete() {} }; }`,
  ),
  "@/lib/tiers/server": stub(
    `export function tiers() { return { admission() { return "admitted"; }, async refreshForSignIn() {} }; }
     export async function takeGuestLookup() { return true; }`,
  ),
  // Records the identifier each step is handed; never touches the network.
  "@/lib/atproto/oauth": stub(
    `const seen = (globalThis.__signinSeen ??= []);
     export async function oauthResolverFor() {
       return {
         async resolveIdentity(id) { seen.push(["resolveIdentity", id]); throw new Error("offline"); },
         async resolve(id) { seen.push(["resolve", id]); return null; },
       };
     }
     export async function authorizeSignIn(id) { seen.push(["authorize", id]); return { url: new URL("https://auth.example/oauth/authorize?x=1") }; }`,
  ),
};
register(
  stub(`const STUBS = ${JSON.stringify(STUBS)};
export async function resolve(specifier, context, next) {
  if (STUBS[specifier]) return { url: STUBS[specifier], shortCircuit: true };
  return next(specifier, context);
}`),
  pathToFileURL("./"),
);

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

globalThis.fetch = (async () => {
  throw new Error("no network in checks");
}) as typeof fetch;

console.log("signInIdentifier");
{
  const { signInIdentifier } = await import("../src/lib/signInIdentifier.ts");
  const cases: [string | null | undefined, string | null][] = [
    ["alice.bsky.social", "alice.bsky.social"],
    ["@alice.bsky.social", "alice.bsky.social"],
    ["  @alice.example.com  ", "alice.example.com"],
    ["@ alice.example.com", "alice.example.com"],
    ["@@alice.example.com", "@alice.example.com"],
    ["did:plc:abcdefghijklmnopqrstuvwx", "did:plc:abcdefghijklmnopqrstuvwx"],
    ["https://pds.example.com", "https://pds.example.com"],
    ["@", null],
    ["  ", null],
    ["", null],
    [null, null],
    [undefined, null],
  ];
  for (const [input, want] of cases) {
    const got = signInIdentifier(input);
    check(`${JSON.stringify(input)} -> ${JSON.stringify(want)}`, got === want, got);
  }
}

console.log("/api/auth/login: a leading @ never reaches resolution");
{
  const { NextRequest } = await import("next/server");
  const route = await import("../src/app/api/auth/login/route.ts");
  const seen = ((globalThis as { __signinSeen?: [string, string][] }).__signinSeen ??= []);
  const get = (handle: string) =>
    route.GET(new NextRequest(`https://tv.example.com/api/auth/login?handle=${encodeURIComponent(handle)}`));

  seen.length = 0;
  const res = await get("@alice.example.com");
  check("GET ?handle=@alice.example.com: on to authorize", res.status >= 300 && res.status < 400 && (res.headers.get("location") ?? "").startsWith("https://auth.example/"), { status: res.status, location: res.headers.get("location") });
  check("every step saw alice.example.com, none the @", seen.length >= 2 && seen.every(([, id]) => id === "alice.example.com"), seen);
  check("authorize was handed alice.example.com", seen.some(([step, id]) => step === "authorize" && id === "alice.example.com"), seen);

  seen.length = 0;
  const post = await route.POST(
    new NextRequest("https://tv.example.com/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ handle: " @bob.example.net " }),
      headers: { "content-type": "application/json" },
    }),
  );
  check("POST {handle:' @bob.example.net '}: authorize gets bob.example.net", post.status >= 300 && seen.some(([step, id]) => step === "authorize" && id === "bob.example.net"), seen);

  seen.length = 0;
  for (const bare of ["@", " @ "]) {
    const r = await get(bare);
    const loc = r.headers.get("location") ?? "";
    check(`GET ?handle=${JSON.stringify(bare)}: the 'missing' redirect`, r.status === 302 && new URL(loc).searchParams.get("error") === "missing", { status: r.status, location: loc });
  }
  check("a bare @ never reaches resolution", seen.length === 0, seen);
}

console.log("the sign-in page's source");
{
  const read = (p: string) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
  const field = read("src/components/HandleTypeahead.tsx");
  const form = read("src/app/login/LoginForm.tsx");
  const info = read("src/app/login/AccountsInfo.tsx");
  for (const [label, needle] of [
    ["inputMode email", 'inputMode="email"'],
    ["autocomplete username", 'autoComplete={search ? "off" : "username"}'],
    ["no autocapitalize", 'autoCapitalize="none"'],
    ["no autocorrect", 'autoCorrect="off"'],
    ["no spellcheck", "spellCheck={false}"],
    ["16px text (text-base, no zoom on focus)", "text-base text-foreground"],
    ["the submitted name stays handle", 'name="handle"'],
  ] as const) {
    check(`field: ${label}`, field.includes(needle));
  }
  check("field: the @ is decorative (aria-hidden, no pointer events)", /aria-hidden="true"[\s\S]{0,200}pointer-events-none[\s\S]{0,200}>\s*@\s*</.test(field));
  check("form: the field shows the @ and drops a typed one", form.includes("\n              at\n") && form.includes('v.replace(/^\\s*@/, "")'));
  check("form: still GET /api/auth/login", form.includes('action="/api/auth/login"') && form.includes('method="get"'));
  check("form: Create an account still opens the provider sheet", form.includes("Create an account") && form.includes("<SignupSheet") && form.includes("signupProviderById(signupParam)"));
  for (const msg of ["Sign-in didn't complete. Try again.", "Couldn't find that account. Your DID or PDS URL works too.", "Enter your handle to sign in.", "closed: CLOSED_MESSAGE"]) {
    check(`form: error message kept: ${msg}`, form.includes(msg));
  }
  check("info: a button with aria-expanded and aria-controls", /aria-expanded=\{open\}/.test(info) && /aria-controls=\{ACCOUNTS_INFO_ID\}/.test(info));
  check("info: keeps the field's focus on a tap", info.includes("onMouseDown={(e) => e.preventDefault()}"));
  check("info: closes on Escape and an outside tap", info.includes('"Escape"') && info.includes('"pointerdown"'));
  check("info: placed by CSS (absolute to the field), no measuring", info.includes("absolute inset-x-0 top-full") && !/getBoundingClientRect|innerWidth|innerHeight|visualViewport/.test(info));
  check("info: the providers' own marks, decorative, no new artwork", info.includes("<ProviderIcon") && info.includes('size="small"') && /aria-hidden="true"[^>]*>\s*\{SIGNUP_PROVIDERS\.map/.test(info) && !/<img|<svg|\.png|\.svg/.test(info));
  check("info: names the providers from the same list", info.includes('SIGNUP_PROVIDERS.map((p) => p.name).join(", ")') && info.includes("or any atmosphere app.") && info.includes("Like you.bsky.social or your own domain."));
  check("form: no design switches left", !/signinDesign|\?signin=|\?ph=|tvlog:signin|tvlog:ph/.test(form + field + info));
  const sheet = read("src/components/SignupSheet.tsx");
  check("sheet: still draws each provider's mark at its own size", sheet.includes("<ProviderIcon icon={p.icon} />"));
}

console.log("the rotating placeholder");
{
  const { SIGNUP_PROVIDERS } = await import("../src/lib/signupProviders.ts");
  const ph = await import("../src/app/login/placeholderHandles.ts");
  const src = fs.readFileSync(new URL("../src/app/login/HandlePlaceholder.tsx", import.meta.url), "utf8");
  check("the handles: you.<provider> in the providers' order", JSON.stringify(ph.PLACEHOLDER_HANDLES) === JSON.stringify(SIGNUP_PROVIDERS.map((p) => `you.${p.host}`)), ph.PLACEHOLDER_HANDLES);
  check("starts on you.bsky.social (server render = first paint)", ph.PLACEHOLDER_HANDLES[0] === "you.bsky.social" && src.includes("useState(0)"));
  check("the suffix stays: ' or your.domain'", ph.PLACEHOLDER_SUFFIX === " or your.domain");
  check("holds still for focus, a hidden tab, reduced motion", src.includes("if (paused || still)") && src.includes("prefers-reduced-motion: reduce") && src.includes("visibilitychange"));
  check("its timers are cleared", src.includes("clearInterval(timer)") && src.includes("clearTimeout(swap)"));
  const field = fs.readFileSync(new URL("../src/components/HandleTypeahead.tsx", import.meta.url), "utf8");
  check("shown only on an empty field, decorative", /placeholder && !value && \(\s*<span\s+aria-hidden="true"/.test(field));
}

if (failures) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall sign-in field checks passed");
