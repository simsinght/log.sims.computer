/**
 * Offline checks for password sign-in being testing-only
 * (src/lib/debugRoutes.ts passwordSignInAllowed): off in production unless
 * the debug routes are on or the operator's TVLOG_PASSWORD_SIGNIN_KEY is
 * presented; the route answers 404 before doing anything when off; /login
 * renders no password field unless allowed. No network.
 * Run: node scripts/password-signin-check.ts
 */
import fs from "node:fs";
import "./app-loader.ts";

// After the loader: debugRoutes.ts imports "server-only".
const { PASSWORD_SIGNIN_KEY_MIN, passwordSignInAllowed } = await import("../src/lib/debugRoutes.ts");

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

const KEY = "k".repeat(PASSWORD_SIGNIN_KEY_MIN);
const PROD = { NODE_ENV: "production" };

console.log("gate");
check("production, nothing set: off", !passwordSignInAllowed(undefined, PROD) && !passwordSignInAllowed("", PROD));
check("production, a key presented but none configured: off", !passwordSignInAllowed(KEY, PROD));
check("production, key configured, none presented: off", !passwordSignInAllowed(undefined, { ...PROD, TVLOG_PASSWORD_SIGNIN_KEY: KEY }) && !passwordSignInAllowed("", { ...PROD, TVLOG_PASSWORD_SIGNIN_KEY: KEY }));
check("production, key configured, wrong key: off", !passwordSignInAllowed(KEY.slice(1) + "x", { ...PROD, TVLOG_PASSWORD_SIGNIN_KEY: KEY }) && !passwordSignInAllowed(KEY + "k", { ...PROD, TVLOG_PASSWORD_SIGNIN_KEY: KEY }));
check("production, key configured, same key: on", passwordSignInAllowed(KEY, { ...PROD, TVLOG_PASSWORD_SIGNIN_KEY: KEY }));
check("production, a key shorter than the minimum is ignored", !passwordSignInAllowed("short", { ...PROD, TVLOG_PASSWORD_SIGNIN_KEY: "short" }));
check("production + TVLOG_DEBUG_ROUTES=on (preview): on", passwordSignInAllowed(undefined, { ...PROD, TVLOG_DEBUG_ROUTES: "on" }));
check("next dev: on", passwordSignInAllowed(undefined, { NODE_ENV: "development" }));

console.log("wiring (source)");
const read = (p: string) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const route = read("src/app/api/auth/password-login/route.ts");
const gateAt = route.indexOf("if (!passwordSignInAllowed(");
check("password-login: the gate comes before any sign-in", gateAt > 0 && gateAt < route.indexOf("establishPasswordSession(handle"));
check("password-login: off answers 404 Not found", /return notFound\(\)/.test(route) && /\{ error: "Not found" \}, \{ status: 404 \}/.test(route));
check("password-login: GET answers the same 404 (not 405)", /export function GET\(\) \{\s*return notFound\(\);/.test(route));
const testLogin = read("src/app/api/auth/test-login/route.ts");
check("test-login: still behind the debug gate + credentials", /const creds = testLoginCredentials\(\);\s*if \(!creds\)/.test(testLogin));
const page = read("src/app/login/SignInScreen.tsx");
check("/login: the password form only with ?password and the gate", /passwordSignInAllowed\(key\)/.test(page) && /sp\.password/.test(page));
const form = read("src/app/login/LoginForm.tsx");
const firstPasswordInput = form.indexOf('type="password"');
const gated = form.indexOf("{passwordForm && (");
check("/login: the only password field is inside the gated block", firstPasswordInput > gated && gated > 0 && form.split('type="password"').length === 2);
check("/login: no app-password wording or 'Other ways to sign in'", !/app password|Other ways to sign in/i.test(form));
check("/login: no password-login request outside the gated form handler", form.split("/api/auth/password-login").length === 2);

console.log(failures ? `\n${failures} failure(s)` : "\nall ok");
process.exit(failures ? 1 : 0);
