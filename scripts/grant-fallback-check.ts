/**
 * Offline checks for asking for the full grant up front with a basic-grant
 * fallback (src/lib/atproto/grantFallback.ts, oauth.ts authorizeSignIn, the
 * login / signup / callback routes): which refusals fall back, the state
 * carried to the callback, when the callback retries, and the routing intent
 * that replaced "the spaces client means this account uses spaces". Plus the
 * real OAuth client against a fake authorization server that refuses the
 * permission set at the pushed authorization request, the way bsky.social,
 * pds.sims.computer, blacksky.app, eurosky.social and selfhosted.social do
 * for an unresolvable one. No network.
 * Run: node scripts/grant-fallback-check.ts
 */
import fs from "node:fs";
import { NodeOAuthClient, OAuthResponseError } from "@atproto/oauth-client-node";
import {
  CALLBACK_RETRY_ERRORS,
  decodeSignInState,
  encodeSignInState,
  isGrantRefusal,
  shouldRetryBasic,
} from "../src/lib/atproto/grantFallback.ts";
import { repoNotesRoute } from "../src/lib/atproto/privateNotes.ts";
import { clientScopes } from "../src/lib/atproto/scopes.ts";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

const refusal = (error: string) =>
  new OAuthResponseError(new Response(null, { status: 400 }), { error, error_description: "Unable to resolve Lexicon schema at.stim.tv.permissions" });

console.log("refusals");
check("invalid_scope at the authorization request -> fall back", isGrantRefusal(refusal("invalid_scope")));
check("other errors don't fall back (bad handle, server down, invalid_request)", !isGrantRefusal(refusal("invalid_request")) && !isGrantRefusal(new Error("resolve")) && !isGrantRefusal(null));

console.log("state carried to the callback");
const s = encodeSignInState({ full: true, retry: "alice.example.com", intent: "spaces" });
check("round trip", JSON.stringify(decodeSignInState(s)) === JSON.stringify({ full: true, retry: "alice.example.com", intent: "spaces" }));
check("basic attempt carries no retry", decodeSignInState(encodeSignInState({ full: false, intent: "default" }))?.retry === undefined);
check("foreign / old state -> null", decodeSignInState(undefined) === null && decodeSignInState("{}") === null && decodeSignInState("tvlog1:{bad") === null);

console.log("callback retry");
const full = decodeSignInState(s);
check("retries for invalid_scope, server_error, temporarily_unavailable", ["invalid_scope", "server_error", "temporarily_unavailable"].every((e) => CALLBACK_RETRY_ERRORS.has(e) && shouldRetryBasic(e, full, false)));
check("never for Deny (access_denied) or no error", !shouldRetryBasic("access_denied", full, false) && !shouldRetryBasic(null, full, false));
check("never during an upgrade", !shouldRetryBasic("invalid_scope", full, true));
check("never for a basic attempt (no loop)", !shouldRetryBasic("invalid_scope", decodeSignInState(encodeSignInState({ full: false, intent: "default" })), false));
check("never without state", !shouldRetryBasic("invalid_scope", null, false));

console.log("routing intent");
const unverified = { noteVisibility: "public" as const, verified: false };
check("full-grant sign-in of a public account: notes still route while the mode is unread", repoNotesRoute(unverified, { method: "oauth", oauthClient: "spaces", spacesIntent: false }, "at://x") !== null);
check("an account that keeps things in a space: refused while unread (as before)", repoNotesRoute(unverified, { method: "oauth", oauthClient: "spaces", spacesIntent: true }, "at://x") === null);
check("older cookie without intent: the spaces client meant it (as before)", repoNotesRoute(unverified, { method: "oauth", oauthClient: "spaces" }, "at://x") === null);

console.log("wiring (source)");
const read = (p: string) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const oauth = read("src/lib/atproto/oauth.ts");
const fn = oauth.slice(oauth.indexOf("export async function authorizeSignIn"));
check("authorizeSignIn: spaces first, default only on a grant refusal", fn.indexOf('authorizeWithFallback("spaces"') > 0 && /if \(!isGrantRefusal\(err\)\) throw err;/.test(fn) && fn.indexOf('authorizeWithFallback("default"') > fn.indexOf("isGrantRefusal"));
const login = read("src/app/api/auth/login/route.ts");
check("login: every sign-in goes through authorizeSignIn; basic=1 only skips the full grant", /authorizeSignIn\(value, origin, \{ intent: tag, basicOnly \}\)/.test(login) && /params\.get\("basic"\) === "1"/.test(login));
const cb = read("src/app/api/auth/callback/route.ts");
check("callback: stores the intent", /session\.spacesIntent = signIn \? signIn\.intent === "spaces" : tag === "spaces"/.test(cb));
check("callback: retries a refused full grant once, before the upgrade handling", cb.indexOf("shouldRetryBasic(") > 0 && cb.indexOf("shouldRetryBasic(") < cb.indexOf("if (upgradeDid) {\n      // Consent declined") && /basic: "1"/.test(cb));
const up = read("src/app/api/auth/upgrade/route.ts");
check("upgrade: stays on the full grant (no fallback: it exists for the grant)", /authorizeWithFallback\("spaces"/.test(up) && !/authorizeSignIn/.test(up));

console.log("the real OAuth client: refused at PAR, then the basic grant");
const fullScope = clientScopes("spaces", true).request;
const basicScope = clientScopes("default", true).request;
const origin = "https://pds.example.com";
const pars: string[] = [];
const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const req = new Request(input, init);
  const url = new URL(req.url);
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  if (url.pathname === "/.well-known/oauth-protected-resource") return json({ resource: origin, authorization_servers: [origin] });
  if (url.pathname === "/.well-known/oauth-authorization-server") {
    return json({
      issuer: origin, authorization_endpoint: `${origin}/oauth/authorize`, token_endpoint: `${origin}/oauth/token`,
      pushed_authorization_request_endpoint: `${origin}/oauth/par`, require_pushed_authorization_requests: true,
      response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"], dpop_signing_alg_values_supported: ["ES256"],
      token_endpoint_auth_methods_supported: ["none", "private_key_jwt"], token_endpoint_auth_signing_alg_values_supported: ["ES256"],
      scopes_supported: ["atproto"], authorization_response_iss_parameter_supported: true, client_id_metadata_document_supported: true,
    });
  }
  if (url.pathname === "/oauth/par") {
    const scope = new URLSearchParams(await req.text()).get("scope") ?? "";
    pars.push(scope);
    if (scope.includes("include:at.stim.tv.permissions")) {
      return json({ error: "invalid_scope", error_description: "Unable to resolve Lexicon schema at.stim.tv.permissions" }, 400);
    }
    return json({ request_uri: "urn:ietf:params:oauth:request_uri:req-ok", expires_in: 300 }, 201);
  }
  return json({ error: "not found" }, 404);
};
const mem = () => { const m = new Map<string, unknown>(); return { get: async (k: string) => m.get(k) as never, set: async (k: string, v: unknown) => void m.set(k, v), del: async (k: string) => void m.delete(k) }; };
const client = (scope: string) => {
  const redirect = "http://127.0.0.1/api/auth/callback";
  return new NodeOAuthClient({
    clientMetadata: { client_id: `http://localhost?${new URLSearchParams({ redirect_uri: redirect, scope })}`, redirect_uris: [redirect], scope, grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], application_type: "native", token_endpoint_auth_method: "none", dpop_bound_access_tokens: true },
    stateStore: mem(), sessionStore: mem(), requestLock: async (_k, fn) => fn(), fetch: fakeFetch as typeof fetch,
  });
};
// What authorizeSignIn does, with the two clients' scopes.
let landed: string | null = null;
try {
  await client(fullScope).authorize(origin, { scope: fullScope });
  landed = "full";
} catch (err) {
  check("the full grant is refused at PAR as invalid_scope (a grant refusal)", isGrantRefusal(err), (err as { error?: unknown }).error);
  const url = await client(basicScope).authorize(origin, { scope: basicScope });
  landed = url.searchParams.get("request_uri") ? "basic" : null;
}
check("then the basic grant goes through", landed === "basic" && pars.length === 2 && !pars[1].includes("include:at.stim.tv.permissions"), pars);

console.log(failures ? `\n${failures} failure(s)` : "\nall ok");
process.exit(failures ? 1 : 0);
