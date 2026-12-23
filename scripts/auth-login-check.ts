/**
 * Offline checks for the sign-in routes' edges:
 *  - POST /api/auth/login with a JSON body that isn't an object (malformed,
 *    null, a string, an array) is the same "missing" redirect as an empty
 *    one, never a 500.
 *  - OAuth failures are logged as a fixed reason (oauthErrorReason.ts), never
 *    the error's message: the classifier on the SDK's own error classes, and
 *    the sign-in routes' and atproto helpers' log calls.
 * No network, no accounts. Run: node scripts/auth-login-check.ts (Node >=
 * 22.18). Exits non-zero on any failure.
 */
import "./app-loader.ts";
import { register } from "node:module";
import { pathToFileURL } from "node:url";

// Registered after app-loader's, so these run first: the request's headers
// (next/headers needs a live request) and the tiers module's `tiers` (which
// app-loader's stub of it doesn't have).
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

const { NextRequest } = await import("next/server");

console.log("POST /api/auth/login: a JSON body that isn't an object");
{
  const route = await import("../src/app/api/auth/login/route.ts");
  const post = (body: string) =>
    route.POST(
      new NextRequest("https://tv.example.com/api/auth/login", {
        method: "POST",
        body,
        headers: { "content-type": "application/json" },
      }),
    );
  const missing = (res: Response) => {
    const loc = res.headers.get("location") ?? "";
    return res.status === 302 && new URL(loc).searchParams.get("error") === "missing";
  };
  const empty = await post("{}");
  check("{} (no handle): the 'missing' redirect, as before", missing(empty), { status: empty.status, location: empty.headers.get("location") });
  for (const [label, body] of [
    ["malformed JSON", "{handle:"],
    ["null", "null"],
    ["a string", JSON.stringify("alice.example.com")],
    ["an array", JSON.stringify([{ handle: "alice.example.com" }])],
    ["a number", "7"],
  ] as const) {
    let res: Response | null = null;
    let threw: unknown = null;
    try {
      res = await post(body);
    } catch (err) {
      threw = err instanceof Error ? err.name : String(err);
    }
    check(`${label}: the same 'missing' redirect, no throw`, !threw && !!res && missing(res), threw ?? { status: res?.status, location: res?.headers.get("location") });
  }
}

console.log("oauthErrorReason: a fixed reason for each SDK failure, never its message");
{
  const { oauthErrorReason, oauthErrorFields, oauthErrorCode } = await import("../src/lib/atproto/oauthErrorReason.ts");
  const sdk = await import("@atproto/oauth-client-node");
  const HANDLE = "alice.secret-host.example";
  const DID = "did:plc:secretsecretsecretsecret";
  const PDS = "https://pds.secret-host.example";
  const res = (status: number, payload: unknown) => new sdk.OAuthResponseError(new Response(null, { status }), payload as never);
  const net = Object.assign(new Error(`connect ECONNREFUSED ${PDS}`), { code: "ECONNREFUSED" });
  const cases: [string, unknown, string][] = [
    ["identity", sdk.OAuthResolverError.from(new Error("nope"), `Failed to resolve identity: ${HANDLE}`), "identity-resolution"],
    ["identity, server unreachable", sdk.OAuthResolverError.from(net, `Failed to resolve identity: ${HANDLE}`), "identity-resolution:network"],
    ["issuer metadata", sdk.OAuthResolverError.from(new Error("x"), `Failed to resolve OAuth server metadata for issuer: ${PDS}`), "metadata"],
    ["PDS not protected", new sdk.OAuthResolverError(`PDS "${PDS}" not protected by issuer "${PDS}"`), "metadata"],
    ["PAR refused: invalid_scope", res(400, { error: "invalid_scope", error_description: `scope refused for ${HANDLE}` }), "oauth-response:invalid_scope"],
    ["an unknown code from the server", res(400, { error: `weird ${HANDLE}` }), "oauth-response:other"],
    ["no code", res(500, "<html>"), "oauth-response:none"],
    ["callback: denied", new sdk.OAuthCallbackError(new URLSearchParams({ error: "access_denied", error_description: HANDLE })), "callback:access_denied"],
    ["callback: unknown state", new sdk.OAuthCallbackError(new URLSearchParams(), `Unknown authorization session "${DID}"`), "callback:unknown-state"],
    ["callback: missing state", new sdk.OAuthCallbackError(new URLSearchParams(), 'Missing "state" parameter'), "callback:missing-state"],
    ["callback: issuer mismatch", new sdk.OAuthCallbackError(new URLSearchParams(), "Issuer mismatch"), "callback:issuer"],
    ["callback wrapping a token-exchange refusal", sdk.OAuthCallbackError.from(res(400, { error: "invalid_grant" }), new URLSearchParams()), "callback>oauth-response:invalid_grant"],
    ["token refresh", new sdk.TokenRefreshError(DID, `The session for "${DID}" could not be refreshed`), "token-refresh"],
    ["token revoked", new sdk.TokenRevokedError(DID), "token-revoked"],
    ["token invalid", new sdk.TokenInvalidError(DID), "token-invalid"],
    ["network", net, "network"],
    ["timeout by name", Object.assign(new Error(PDS), { name: "TimeoutError" }), "network"],
    ["a 5xx", Object.assign(new Error(PDS), { status: 502 }), "server-5xx"],
    ["no PAR", new Error("Server does not support pushed authorization requests (PAR)"), "par-unsupported"],
    ["a TypeError", new TypeError(`Invalid client metadata content type: ${PDS}`), "type-error"],
    ["anything else", new Error(`${HANDLE} ${DID} ${PDS}`), "unknown"],
    ["not an error", "boom", "unknown"],
  ];
  for (const [label, err, want] of cases) {
    const got = oauthErrorReason(err);
    check(`${label}: ${want}`, got === want, got);
    const line = JSON.stringify(oauthErrorFields(err));
    check(`${label}: the log fields name no handle, DID or host`, !/secret/.test(line), line);
  }
  check("the status rides along when there is one", JSON.stringify(oauthErrorFields(res(400, { error: "invalid_scope" }))) === '{"reason":"oauth-response:invalid_scope","status":400}');
  check("a callback ?error= is logged only when it is a known code", oauthErrorCode("access_denied") === "access_denied" && oauthErrorCode(`<${HANDLE}>`) === "other" && oauthErrorCode(null) === "none");
}

console.log("log calls on the OAuth paths: no raw messages");
{
  const fs = await import("node:fs");
  const read = (p: string) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
  for (const p of [
    "src/app/api/auth/login/route.ts",
    "src/app/api/auth/callback/route.ts",
    "src/app/api/auth/signup/route.ts",
    "src/app/api/auth/upgrade/route.ts",
    "src/lib/atproto/oauth.ts",
    "src/lib/atproto/agent.ts",
  ]) {
    const src = read(p);
    // Every console call's argument list, up to its closing ");".
    const calls = [...src.matchAll(/console\.(?:error|warn|info|log)\(([\s\S]*?)\);/g)].map((m) => m[1]);
    // Strings and comments aside; a callback ?error= only through oauthErrorCode.
    const code = (c: string) => c.replace(/\/\/.*$/gm, "").replace(/"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g, '""');
    const bad = calls.filter((c) => /message|errFields\(|errorDescription|description|\bhost\b|(?<!oauthErrorCode\()params\.get\(/.test(code(c)));
    check(`${p}: no message, description, raw query value or host in a log line`, bad.length === 0, bad);
  }
  const login = read("src/app/api/auth/login/route.ts");
  check("login: the identifier is logged by shape only (no URL host)", !/host: new URL\(identifier\)/.test(login));
}

if (failures) {
  console.log(`\n${failures} check(s) FAILED`);
  process.exit(1);
}
console.log("\nall auth-login checks passed");
