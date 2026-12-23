/**
 * Offline checks for the session secret rule (src/lib/sessionOptions.ts):
 * production refuses a missing or short SESSION_SECRET (at first use and at
 * startup, src/instrumentation.ts), `next build` and development do not, and
 * the error never carries the secret. Also checks that the preview script
 * provides a secret. No network. Run: node scripts/session-secret-check.ts
 */
import fs from "node:fs";
import "./app-loader.ts";

// After the loader: sessionOptions.ts imports "server-only".
const {
  MIN_SESSION_SECRET_LENGTH,
  isProductionRuntime,
  sessionOptions,
  sessionPassword,
  sessionSecretProblem,
} = await import("../src/lib/sessionOptions.ts");

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}
const throws = (fn: () => unknown): string | null => {
  try {
    fn();
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
};

const GOOD = "x".repeat(MIN_SESSION_SECRET_LENGTH);
const SHORT = "s3cr3t-but-short";

console.log("session secret");
check("production runtime: NODE_ENV=production", isProductionRuntime({ NODE_ENV: "production" }));
check("next build is not the production runtime", !isProductionRuntime({ NODE_ENV: "production", NEXT_PHASE: "phase-production-build" }));
check("development is not", !isProductionRuntime({ NODE_ENV: "development" }) && !isProductionRuntime({}));

check("production + good secret: no problem, the secret is used", sessionSecretProblem({ NODE_ENV: "production", SESSION_SECRET: GOOD }) === null && sessionPassword({ NODE_ENV: "production", SESSION_SECRET: GOOD }) === GOOD);
const missing = throws(() => sessionPassword({ NODE_ENV: "production" }));
check("production + missing secret: refuses", !!missing && /SESSION_SECRET is not set/.test(missing), missing);
const short = throws(() => sessionPassword({ NODE_ENV: "production", SESSION_SECRET: SHORT }));
check("production + short secret: refuses", !!short && /shorter than 32/.test(short), short);
check("...and the message never carries the secret", !!short && !short.includes(SHORT));
check("production + empty secret: refuses", !!throws(() => sessionPassword({ NODE_ENV: "production", SESSION_SECRET: "" })));

const build = throws(() => sessionPassword({ NODE_ENV: "production", NEXT_PHASE: "phase-production-build" }));
check("next build without a secret: no throw (the image is built without it)", build === null, build);
const dev = sessionPassword({ NODE_ENV: "development" });
check("development without a secret: the dev fallback (32+ chars, as iron-session requires)", dev.length >= 32);
check("development with a short secret: still the dev fallback, never the short one", sessionPassword({ NODE_ENV: "development", SESSION_SECRET: SHORT }) !== SHORT);
check("development with a good secret: uses it", sessionPassword({ NODE_ENV: "development", SESSION_SECRET: GOOD }) === GOOD);

// The exported options read the password lazily (at first use), from the
// live environment.
const saved = { NODE_ENV: process.env.NODE_ENV, SESSION_SECRET: process.env.SESSION_SECRET, NEXT_PHASE: process.env.NEXT_PHASE };
const env = process.env as Record<string, string | undefined>;
env.NODE_ENV = "production";
delete env.NEXT_PHASE;
delete env.SESSION_SECRET;
check("sessionOptions.password throws on use in production without a secret", !!throws(() => sessionOptions.password));
env.SESSION_SECRET = GOOD;
check("...and answers the secret once it is set (read per use)", sessionOptions.password === GOOD);
for (const [k, v] of Object.entries(saved)) {
  if (v === undefined) delete env[k];
  else env[k] = v;
}

const instr = fs.readFileSync(new URL("../src/instrumentation.ts", import.meta.url), "utf8");
check("instrumentation stops the process at startup on a bad secret", /sessionSecretProblem\(\)/.test(instr) && /process\.exit\(1\)/.test(instr) && instr.indexOf("sessionSecretProblem()") < instr.indexOf("startAppview"));
const preview = fs.readFileSync(new URL("../.aviator/scripts/preview-setup.sh", import.meta.url), "utf8");
check("the preview script supplies a throwaway secret when none is configured", /SESSION_SECRET=/.test(preview) && preview.indexOf("SESSION_SECRET") < preview.indexOf("npm run start"));

if (failures) {
  console.log(`\n${failures} check(s) FAILED`);
  process.exit(1);
}
console.log("\nall session-secret checks passed");
