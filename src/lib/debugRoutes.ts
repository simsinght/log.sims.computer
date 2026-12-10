/**
 * Test and debug surfaces: /api/auth/test-login, /api/debug/**, and the
 * Settings "Load sample export" button (with its /api/import path). On under
 * `next dev`; in a production build (next start, the container) only with
 * TVLOG_DEBUG_ROUTES=on, which the Aviator preview script sets
 * (.aviator/scripts/preview-setup.sh). Off, they answer 404 as if absent.
 * test-login and the sample import also need ATP_TEST_HANDLE and
 * ATP_TEST_APP_PASSWORD (never set in production). No "@/" imports, so the
 * middleware and scripts/debug-routes-check.ts can load it.
 */
type Env = Record<string, string | undefined>;

export function debugRoutesEnabled(env: Env = process.env): boolean {
  if (env.NODE_ENV !== "production") return true;
  return env.TVLOG_DEBUG_ROUTES === "on";
}

/** The test account's app-password credentials, when test-login may use them. */
export function testLoginCredentials(env: Env = process.env): { handle: string; password: string } | null {
  if (!debugRoutesEnabled(env)) return null;
  const handle = env.ATP_TEST_HANDLE;
  const password = env.ATP_TEST_APP_PASSWORD;
  return handle && password ? { handle, password } : null;
}
