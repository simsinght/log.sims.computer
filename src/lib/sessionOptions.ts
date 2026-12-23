// The session secret: a build error if a client module ever imports this
// (Next aliases "server-only"; scripts/app-loader.ts stubs it for the checks).
import "server-only";
import type { SessionOptions } from "iron-session";
import { isProduction } from "./config.ts";

// Kept free of next/headers so middleware can import it too: the middleware
// unseals the same cookie with the same password the route handlers use.
// No "@/" imports, so scripts/session-secret-check.ts loads it under Node's
// strip-types (behind scripts/app-loader.ts, for "server-only").

export const SESSION_COOKIE = "log_sims_session";

export const MIN_SESSION_SECRET_LENGTH = 32;

// Development and the offline checks only. It is in the public source, so a
// cookie sealed with it can be forged by anyone: a production server refuses
// to use it (sessionSecretProblem below).
const DEV_SECRET = "dev-only-insecure-session-secret-change-me";

type Env = Record<string, string | undefined>;

/**
 * True when this process serves production traffic: NODE_ENV=production
 * (next start, the container) and not `next build`, which also runs with
 * NODE_ENV=production but without the runtime secret (the image is built
 * without it; it arrives with the container's env).
 */
export function isProductionRuntime(env: Env = process.env): boolean {
  return env.NODE_ENV === "production" && env.NEXT_PHASE !== "phase-production-build";
}

/**
 * Why this process must not serve, or null when the session secret is fine.
 * Only production can fail: development falls back to the dev constant.
 * Never includes the secret itself.
 */
export function sessionSecretProblem(env: Env = process.env): string | null {
  if (!isProductionRuntime(env)) return null;
  const secret = env.SESSION_SECRET;
  if (!secret) {
    return "SESSION_SECRET is not set. Refusing to serve: session cookies would be sealed with a public development key.";
  }
  if (secret.length < MIN_SESSION_SECRET_LENGTH) {
    return `SESSION_SECRET is shorter than ${MIN_SESSION_SECRET_LENGTH} characters. Refusing to serve.`;
  }
  return null;
}

/** The cookie password. Throws in production when SESSION_SECRET is missing or short. */
export function sessionPassword(env: Env = process.env): string {
  const problem = sessionSecretProblem(env);
  if (problem) throw new Error(problem);
  const secret = env.SESSION_SECRET;
  if (secret && secret.length >= MIN_SESSION_SECRET_LENGTH) return secret;
  return DEV_SECRET;
}

// How long a sign-in lasts on a device: 400 days, the longest cookie lifetime
// browsers honour (Chrome clamps Max-Age to 400 days). iron-session's default
// was 14 days from sign-in, never extended, so the installed PWA signed out
// every two weeks regardless of use. The seal's own expiry is the same TTL;
// iron-session sets the cookie's Max-Age to it minus 60s of clock skew.
// Revocation still works: sign-out clears the cookie, and a cookie whose
// OAuth session is gone server-side is treated as signed out.
export const SESSION_TTL_SECONDS = 400 * 24 * 60 * 60;

export const sessionOptions: SessionOptions = {
  cookieName: SESSION_COOKIE,
  // Read at first use, not at import: `next build` imports this module
  // without the runtime secret. Every seal and unseal reads it, so a
  // production server without a proper secret fails every session operation
  // (and src/instrumentation.ts stops the process at startup before that).
  get password() {
    return sessionPassword();
  },
  ttl: SESSION_TTL_SECONDS,
  cookieOptions: {
    httpOnly: true,
    sameSite: "lax",
    secure: isProduction(),
    path: "/",
  },
};
