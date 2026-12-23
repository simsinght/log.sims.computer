/**
 * Test and debug surfaces: /api/auth/test-login, /api/debug/**, fixture
 * pages under /debug/** (each checks debugRoutesEnabled itself), and the
 * Settings "Load sample export" button (with its /api/import path). On under
 * `next dev`; in a production build (next start, the container) only with
 * TVLOG_DEBUG_ROUTES=on, which the Aviator preview script sets
 * (.aviator/scripts/preview-setup.sh). Off, they answer 404 as if absent.
 * test-login and the sample import also need ATP_TEST_HANDLE and
 * ATP_TEST_APP_PASSWORD (never set in production). No "@/" imports, so the
 * middleware and scripts/debug-routes-check.ts (behind scripts/app-loader.ts,
 * for "server-only") can load it.
 */
// ATP_TEST_APP_PASSWORD: a build error if a client module ever imports this
// (Next aliases "server-only"; scripts/app-loader.ts stubs it for the checks).
import "server-only";

type Env = Record<string, string | undefined>;

export function debugRoutesEnabled(env: Env = process.env): boolean {
  if (env.NODE_ENV !== "production") return true;
  return env.TVLOG_DEBUG_ROUTES === "on";
}

/** Shortest TVLOG_PASSWORD_SIGNIN_KEY accepted; a shorter one is ignored. */
export const PASSWORD_SIGNIN_KEY_MIN = 32;

// Constant-time string equality (no node:crypto: the middleware loads this
// module).
function sameString(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

/**
 * May this request use password sign-in (POST /api/auth/password-login, and
 * the password form on /login?password)? People sign in with OAuth only;
 * this is for testing. On wherever the debug routes are (next dev, an Aviator
 * preview). In production only with TVLOG_PASSWORD_SIGNIN_KEY set (32+
 * characters, a secret kept in the server's env) and the same value
 * presented by the request (`/?password=<key>`, or the /login alias, which the form sends on
 * as `key`, or an `X-Tvlog-Password-Key` header). Off otherwise: the route
 * answers 404 and the form isn't rendered.
 */
export function passwordSignInAllowed(presentedKey?: string | null, env: Env = process.env): boolean {
  if (debugRoutesEnabled(env)) return true;
  const key = env.TVLOG_PASSWORD_SIGNIN_KEY ?? "";
  if (key.length < PASSWORD_SIGNIN_KEY_MIN || !presentedKey) return false;
  return sameString(presentedKey, key);
}

/** The test account's app-password credentials, when test-login may use them. */
export function testLoginCredentials(env: Env = process.env): { handle: string; password: string } | null {
  if (!debugRoutesEnabled(env)) return null;
  const handle = env.ATP_TEST_HANDLE;
  const password = env.ATP_TEST_APP_PASSWORD;
  return handle && password ? { handle, password } : null;
}
