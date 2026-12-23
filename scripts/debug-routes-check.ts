/**
 * Offline checks for the test/debug route gate (src/lib/debugRoutes.ts):
 * /api/auth/test-login, /api/debug/** and the sample import are on under
 * next dev, off in production unless TVLOG_DEBUG_ROUTES=on, and test-login
 * still needs the ATP_TEST_* credentials; the routes, the middleware and the
 * preview script are wired to it. No network.
 * Run: node scripts/debug-routes-check.ts
 */
import fs from "node:fs";
import "./app-loader.ts";

// After the loader: debugRoutes.ts imports "server-only".
const { debugRoutesEnabled, testLoginCredentials } = await import("../src/lib/debugRoutes.ts");

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

const CREDS = { ATP_TEST_HANDLE: "test.example.com", ATP_TEST_APP_PASSWORD: "xxxx-xxxx-xxxx-xxxx" };

console.log("gate");
check("development: on", debugRoutesEnabled({ NODE_ENV: "development" }) && debugRoutesEnabled({}));
check("production: off", !debugRoutesEnabled({ NODE_ENV: "production" }));
check("production + TVLOG_DEBUG_ROUTES=on: on", debugRoutesEnabled({ NODE_ENV: "production", TVLOG_DEBUG_ROUTES: "on" }));
check("production + any other value: off", !["1", "true", "ON", "yes", ""].some((v) => debugRoutesEnabled({ NODE_ENV: "production", TVLOG_DEBUG_ROUTES: v })));
check("test-login in production with credentials but no flag: off", testLoginCredentials({ NODE_ENV: "production", ...CREDS }) === null);
check("test-login in a preview (flag + credentials): on", testLoginCredentials({ NODE_ENV: "production", TVLOG_DEBUG_ROUTES: "on", ...CREDS })?.handle === CREDS.ATP_TEST_HANDLE);
check("test-login with the flag but no credentials: off", testLoginCredentials({ NODE_ENV: "production", TVLOG_DEBUG_ROUTES: "on" }) === null);
check("test-login under next dev with credentials: on", testLoginCredentials({ NODE_ENV: "development", ...CREDS }) !== null);

console.log("wiring (source)");
const read = (p: string) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const login = read("src/app/api/auth/test-login/route.ts");
check("test-login reads its credentials only through the gate", /testLoginCredentials\(\)/.test(login) && !/process\.env\.ATP_TEST/.test(login));
const record = read("src/app/api/debug/record/route.ts");
check("debug/record answers 404 when off", /if \(!debugRoutesEnabled\(\)\)[\s\S]{0,120}(status: 404|errorJson\("Not found", 404\))/.test(record));
const mw = read("src/middleware.ts");
check("the middleware 404s /api/debug/** before the sign-in gate", /startsWith\("\/api\/debug\/"\)\) && !debugRoutesEnabled\(\)/.test(mw) && mw.indexOf("debugRoutesEnabled()") < mw.indexOf("isPublicPath(pathname)"));
check("the sample import (page and route) uses the same gate", /testLoginCredentials\(\) !== null/.test(read("src/app/settings/page.tsx")) && /testLoginCredentials\(\) !== null/.test(read("src/app/api/import/route.ts")));
const debugDir = new URL("../src/app/api/debug/", import.meta.url);
const routes = fs.readdirSync(debugDir, { recursive: true }).map(String).filter((f) => /route\.tsx?$/.test(f));
check("every /api/debug route checks the gate itself too", routes.length > 0 && routes.every((f) => /debugRoutesEnabled\(\)/.test(fs.readFileSync(new URL(f, debugDir), "utf8"))), routes);
const preview = read(".aviator/scripts/preview-setup.sh");
check("the preview script turns the gate on before starting", /export TVLOG_DEBUG_ROUTES=on/.test(preview) && preview.indexOf("TVLOG_DEBUG_ROUTES") < preview.indexOf("npm run start"));

if (failures) {
  console.log(`\n${failures} check(s) FAILED`);
  process.exit(1);
}
console.log("\nall debug-routes checks passed");
