/**
 * Offline checks for keeping sign-ins through passing failures
 * (src/lib/atproto/restoreErrors.ts, agent.ts, /api/auth/expired): the
 * classification of restore failures against the OAuth client's real error
 * classes, which classes sign out, the wiring (the cookie is cleared only for
 * a session that is gone; /api/auth/expired and withAuth answer "try again"
 * otherwise), and the metrics: fixed class names, in the summary. No network.
 * Run: node scripts/session-restore-check.ts
 */
import fs from "node:fs";
import {
  FetchResponseError,
  OAuthResponseError,
  TokenInvalidError,
  TokenRefreshError,
  TokenRevokedError,
} from "@atproto/oauth-client-node";
import {
  RESTORE_FAILURE_KINDS,
  SessionUnavailableError,
  classifyRestoreError,
  isSessionUnavailable,
  sessionIsGone,
} from "../src/lib/atproto/restoreErrors.ts";
import { COUNTERS } from "../src/lib/metrics/counters.ts";
import { summarize, findIdentifiers } from "../src/lib/metrics/core.ts";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

const SUB = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const classes = { TokenRefreshError, TokenRevokedError, TokenInvalidError };
const c = (err: unknown) => classifyRestoreError(err, classes);
const named = (name: string, extra: Record<string, unknown> = {}) => Object.assign(new Error("x"), { name }, extra);
const oauthResponse = (status: number, error: string) =>
  new OAuthResponseError(new Response(null, { status }), { error, error_description: "d" });

console.log("classification (the OAuth client's own error classes)");
check("deleted by another process -> deleted", c(new TokenRefreshError(SUB, "The session was deleted by another process")) === "deleted");
check("refresh refused (invalid_grant) -> refresh_refused", c(new TokenRefreshError(SUB, "Refresh token replayed", { cause: oauthResponse(400, "invalid_grant") })) === "refresh_refused");
check("revoked -> revoked", c(new TokenRevokedError(SUB)) === "revoked");
check("invalid -> invalid", c(new TokenInvalidError(SUB)) === "invalid");
check("TypeError (the client deletes the record) -> invalid", c(new TypeError("bad record")) === "invalid");
check("token endpoint 503 -> transient_5xx", c(oauthResponse(503, "server_error")) === "transient_5xx");
check("token endpoint 500 -> transient_5xx", c(oauthResponse(500, "server_error")) === "transient_5xx");
check("fetch response 502 -> transient_5xx", c(new FetchResponseError(new Response(null, { status: 502 }), 502, "bad gateway")) === "transient_5xx");
check("the SSRF guard's timeout -> transient_network", c(named("GuardedFetchTimeout")) === "transient_network");
check("AbortError / TimeoutError -> transient_network", c(named("AbortError")) === "transient_network" && c(named("TimeoutError")) === "transient_network");
check("ECONNRESET / ENOTFOUND / EAI_AGAIN -> transient_network", ["ECONNRESET", "ENOTFOUND", "EAI_AGAIN"].every((code) => c(named("Error", { code })) === "transient_network"));
check("a wrapped network error (cause) -> transient_network", c(new Error("outer", { cause: named("Error", { code: "ECONNREFUSED" }) })) === "transient_network");
check("an unknown error -> other", c(new Error("something")) === "other" && c("a string") === "other" && c(null) === "other");
check("a 400 that isn't a refused refresh -> other", c(oauthResponse(400, "invalid_request")) === "other");
check("by shape when the class identity differs (bundled twice)", classifyRestoreError(new TokenRevokedError(SUB)) === "revoked" && classifyRestoreError(new TokenRefreshError(SUB, "nope")) === "refresh_refused");

console.log("gone or passing");
const gone = RESTORE_FAILURE_KINDS.filter(sessionIsGone);
check("gone: refresh_refused, revoked, deleted, invalid", gone.join(",") === "refresh_refused,revoked,deleted,invalid", gone);
check("passing: transient_network, transient_5xx, other", ["transient_network", "transient_5xx", "other"].every((k) => !sessionIsGone(k as never)));
const unavailable = new SessionUnavailableError("transient_network");
check("SessionUnavailableError carries its class, recognised by name too", unavailable.kind === "transient_network" && isSessionUnavailable(unavailable) && isSessionUnavailable(Object.assign(new Error("x"), { name: "SessionUnavailableError" })) && !isSessionUnavailable(new Error("x")));

console.log("wiring (source)");
const read = (p: string) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const agent = read("src/lib/atproto/agent.ts");
const oauthBranch = agent.slice(agent.indexOf('session.method === "oauth"'), agent.indexOf('session.method === "app_password"'));
check("agent: a passing failure throws before any destroy", oauthBranch.indexOf("throw new SessionUnavailableError") > 0 && oauthBranch.indexOf("throw new SessionUnavailableError") < oauthBranch.indexOf("session.destroy()"));
check("agent: destroy only behind sessionIsGone", /if \(!sessionIsGone\(kind\)\)[\s\S]*throw new SessionUnavailableError[\s\S]*session\.destroy\(\)/.test(oauthBranch));
check("agent: counts every failure and every cleared cookie by class", /count\(`auth\.restoreFailed\.\$\{kind\}`\)/.test(oauthBranch) && /count\(`auth\.cookieCleared\.\$\{kind\}`\)/.test(oauthBranch));
const expired = read("src/app/api/auth/expired/route.ts");
const catchBlock = expired.slice(expired.indexOf("} catch"), expired.indexOf("const session = await getSession()"));
check("expired: a passing failure answers the retry page, no destroy, no /login", /return retryPage\(next\)/.test(catchBlock) && !/destroy|loginPath/.test(catchBlock));
const retry = read("src/app/api/auth/expired/retryPage.ts");
check("retry page: 503, no-store, Try again to next, no Set-Cookie", /status: 503/.test(retry) && /no-store/.test(retry) && /Try again/.test(retry) && !/set-cookie/i.test(retry));
const route = read("src/lib/route.ts");
check("withAuth: a passing failure answers 503, not 401", /isSessionUnavailable\(err\)\) return errorJson\([^)]*503\)/.test(route));
const scope = read("src/app/api/auth/scope/route.ts");
check("scope route: any failure answers reauth false (it never clears the cookie itself)", /catch \{\s*return NextResponse\.json\(\{ reauth: false \}\)/.test(scope) && !/destroy/.test(scope));

console.log("metrics");
const names = new Set<string>(COUNTERS);
check("a restoreFailed and cookieCleared counter per class, and retryShown", RESTORE_FAILURE_KINDS.every((k) => names.has(`auth.restoreFailed.${k}`) && names.has(`auth.cookieCleared.${k}`)) && names.has("auth.retryShown"));
const now = Date.now();
const digest = summarize([
  { v: 1, ts: now, periodMs: 300_000, res: "5m", d: { "auth.restoreFailed.transient_network": 2, "auth.restoreFailed.refresh_refused": 1, "auth.cookieCleared.refresh_refused": 1, "auth.retryShown": 2 }, g: {} } as never,
]);
check("summary: auth section by class", digest.auth.restoreFailed.transient_network === 2 && digest.auth.cookieCleared.refresh_refused === 1 && digest.auth.retryShown === 2, digest.auth);
check("summary: one auth line", digest.lines.some((l) => l === "auth: restore failures refresh_refused 1, transient_network 2; cookies cleared refresh_refused 1; try-again pages 2"), digest.lines);
check("summary: no identifiers", findIdentifiers(digest).length === 0, findIdentifiers(digest));

console.log(failures ? `\n${failures} failure(s)` : "\nall ok");
process.exit(failures ? 1 : 0);
