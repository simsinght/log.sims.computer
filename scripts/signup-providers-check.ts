/**
 * Offline checks for "Create an account" (src/lib/signupProviders.ts,
 * /api/auth/signup): the provider data's shape, the lookups the route relies
 * on, and the authorization request the OAuth client builds for it — run
 * through the real @atproto/oauth-client-node against a fake authorization
 * server (a stub fetch), so the pushed request's parameters are checked
 * exactly: prompt=create, the default client's scope, no login_hint, PKCE,
 * and an authorize URL on the provider's own server. No network.
 * Run: node scripts/signup-providers-check.ts
 */
import fs from "node:fs";
import { NodeOAuthClient } from "@atproto/oauth-client-node";
import {
  DEFAULT_SIGNUP_PROVIDER,
  SIGNUP_PROVIDERS,
  signupProviderById,
  signupServiceUrl,
  signupStartPath,
} from "../src/lib/signupProviders.ts";
import { clientScopes } from "../src/lib/atproto/scopes.ts";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

console.log("provider data");
const ids = SIGNUP_PROVIDERS.map((p) => p.id);
const hosts = SIGNUP_PROVIDERS.map((p) => p.host);
check("at least two providers", SIGNUP_PROVIDERS.length >= 2);
check(
  "every icon file in public/signup-providers/ is used",
  fs.readdirSync(new URL("../public/signup-providers/", import.meta.url)).every((f) => SIGNUP_PROVIDERS.some((p) => p.icon.src === `/signup-providers/${f}`)),
);
check("ids unique", new Set(ids).size === ids.length, ids);
check("hosts unique", new Set(hosts).size === hosts.length, hosts);
check("ids are plain slugs", ids.every((id) => /^[a-z0-9-]+$/.test(id)), ids);
check(
  "hosts are bare lower-case hostnames (no scheme, port, path or userinfo)",
  hosts.every((h) => /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(h)),
  hosts,
);
check("Bluesky first and preselected", SIGNUP_PROVIDERS[0].host === "bsky.social" && DEFAULT_SIGNUP_PROVIDER === SIGNUP_PROVIDERS[0]);
check("Blacksky listed (blacksky.app)", SIGNUP_PROVIDERS.some((p) => p.id === "blacksky" && p.host === "blacksky.app"));
check("names present and short", SIGNUP_PROVIDERS.every((p) => p.name.trim().length > 0 && p.name.length <= 24));
check(
  "every provider has a blurb of 20-90 characters on one line",
  SIGNUP_PROVIDERS.every((p) => p.blurb.length >= 20 && p.blurb.length <= 90 && p.blurb === p.blurb.trim() && !/\n/.test(p.blurb)),
  SIGNUP_PROVIDERS.map((p) => [p.id, p.blurb.length]),
);
check("every blurb names its source (an https URL)", SIGNUP_PROVIDERS.every((p) => { try { return new URL(p.blurbSource).protocol === "https:"; } catch { return false; } }));
check(
  "every provider has an icon: a local file that exists, from an https source",
  SIGNUP_PROVIDERS.every(
    (p) =>
      /^\/signup-providers\/[a-z0-9-]+\.(svg|png)$/.test(p.icon.src) &&
      fs.existsSync(new URL(`../public${p.icon.src}`, import.meta.url)) &&
      new URL(p.icon.iconSource).protocol === "https:",
  ),
  SIGNUP_PROVIDERS.map((p) => p.icon),
);
check(
  "SVG marks carry no script or external reference",
  SIGNUP_PROVIDERS.every((p) => {
    if (!p.icon.src.endsWith(".svg")) return true;
    const svg = fs.readFileSync(new URL(`../public${p.icon.src}`, import.meta.url), "utf8");
    return !/<script|\bon[a-z]+=|href=|url\((?!#)/i.test(svg);
  }),
);
check("the marks are served to signed-out visitors", /"\/signup-providers\/"/.test(fs.readFileSync(new URL("../src/lib/authGate.ts", import.meta.url), "utf8")));
check("fallback sign-up pages are https URLs", SIGNUP_PROVIDERS.every((p) => { try { return new URL(p.signUpUrl).protocol === "https:"; } catch { return false; } }));

console.log("lookups");
check("lookup by id", signupProviderById("blacksky")?.host === "blacksky.app");
check(
  "a host, URL or unknown id is no provider",
  ["bsky.social", "https://bsky.social", "https://evil.example", "", "BLUESKY", "constructor", "__proto__", "toString"].every((v) => signupProviderById(v) === null),
);
check("null/undefined is no provider", signupProviderById(null) === null && signupProviderById(undefined) === null);
check("service URL is https://<host>", SIGNUP_PROVIDERS.every((p) => signupServiceUrl(p) === `https://${p.host}`));
check("start path carries the id only", signupStartPath(SIGNUP_PROVIDERS[1]) === `/api/auth/signup?provider=${SIGNUP_PROVIDERS[1].id}`);
check("start path keeps next", signupStartPath(SIGNUP_PROVIDERS[0], "/show/1") === "/api/auth/signup?provider=bluesky&next=%2Fshow%2F1");

console.log("route wiring (source)");
const read = (p: string) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const route = read("src/app/api/auth/signup/route.ts");
check("the route takes a provider id and looks it up in the list", /signupProviderById\(params\.get\("provider"\)\)/.test(route));
check("the route never takes a host or URL from the request", !/params\.get\("(host|url|service|pds)"\)/.test(route));
check(
  "the route starts a sign-in (full grant, basic fallback) at the provider's URL with prompt=create",
  /authorizeSignIn\(signupServiceUrl\(provider\), origin, \{\s*intent: "default",\s*prompt: "create",?\s*\}\)/.test(route),
);
check("the route checks the guest ceiling first", route.indexOf("acceptingNewGuests()") > 0 && route.indexOf("acceptingNewGuests()") < route.indexOf("authorizeSignIn("));
const oauth = read("src/lib/atproto/oauth.ts");
check("authorizeWithFallback: the scope can't be overridden by the extra options", /client\.authorize\(input, \{ \.\.\.extra, scope: attempts\[i\] \}\)/.test(oauth));
const page = read("src/app/login/LoginForm.tsx");
check("/login opens the chooser from a 'Create an account' button", /Create an account/.test(page) && /<SignupSheet/.test(page));

console.log("authorization request (SDK, fake server)");
const scope = clientScopes("default").request;
for (const provider of SIGNUP_PROVIDERS) {
  const origin = signupServiceUrl(provider);
  let parBody: URLSearchParams | null = null;
  const requested: string[] = [];
  const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    requested.push(url.origin + url.pathname);
    const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
      new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
    if (url.origin !== origin) return json({ error: "unexpected host" }, 500);
    if (url.pathname === "/.well-known/oauth-protected-resource") {
      return json({ resource: origin, authorization_servers: [origin] });
    }
    if (url.pathname === "/.well-known/oauth-authorization-server") {
      return json({
        issuer: origin,
        authorization_endpoint: `${origin}/oauth/authorize`,
        token_endpoint: `${origin}/oauth/token`,
        pushed_authorization_request_endpoint: `${origin}/oauth/par`,
        require_pushed_authorization_requests: true,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        dpop_signing_alg_values_supported: ["ES256"],
        token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
        token_endpoint_auth_signing_alg_values_supported: ["ES256"],
        scopes_supported: ["atproto", "transition:generic"],
        prompt_values_supported: ["none", "login", "consent", "select_account", "create"],
        authorization_response_iss_parameter_supported: true,
        client_id_metadata_document_supported: true,
      });
    }
    if (url.pathname === "/oauth/par" && req.method === "POST") {
      parBody = new URLSearchParams(await req.text());
      return json({ request_uri: "urn:ietf:params:oauth:request_uri:req-test", expires_in: 300 }, 201);
    }
    return json({ error: "not found" }, 404);
  };
  const mem = () => {
    const m = new Map<string, unknown>();
    return { get: async (k: string) => m.get(k) as never, set: async (k: string, v: unknown) => void m.set(k, v), del: async (k: string) => void m.delete(k) };
  };
  const redirect = "http://127.0.0.1/api/auth/callback";
  const client = new NodeOAuthClient({
    clientMetadata: {
      client_id: `http://localhost?${new URLSearchParams({ redirect_uri: redirect, scope })}`,
      redirect_uris: [redirect],
      scope,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      application_type: "native",
      token_endpoint_auth_method: "none",
      dpop_bound_access_tokens: true,
    },
    stateStore: mem(),
    sessionStore: mem(),
    requestLock: async (_key, fn) => fn(),
    fetch: fakeFetch as typeof fetch,
  });
  try {
    // What authorizeWithFallback sends: { ...extra, scope }.
    const url = await client.authorize(signupServiceUrl(provider), { prompt: "create", scope });
    const body = parBody as URLSearchParams | null;
    check(
      `${provider.id}: authorize URL on ${provider.host}, by request_uri`,
      url.origin === origin && url.pathname === "/oauth/authorize" && url.searchParams.get("request_uri") === "urn:ietf:params:oauth:request_uri:req-test" && !url.searchParams.has("prompt"),
      url.toString(),
    );
    check(`${provider.id}: pushed request says prompt=create`, body?.get("prompt") === "create", body?.get("prompt"));
    check(`${provider.id}: pushed request asks for a fresh sign-in's scope`, body?.get("scope") === scope, body?.get("scope"));
    check(`${provider.id}: no login_hint (no account yet)`, body !== null && !body.has("login_hint"));
    check(`${provider.id}: PKCE S256 and a state`, body?.get("code_challenge_method") === "S256" && !!body?.get("code_challenge") && !!body?.get("state"));
    check(`${provider.id}: only the provider's server was contacted`, requested.every((r) => r.startsWith(origin + "/")), requested);
  } catch (err) {
    check(`${provider.id}: authorize`, false, (err as Error).message);
  }
}

console.log(failures ? `\n${failures} failure(s)` : "\nall ok");
process.exit(failures ? 1 : 0);
