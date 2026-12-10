/**
 * Offline checks for multi-host serving (TVLOG_HOSTS, src/config/hosts.ts)
 * and the per-(host, tag) OAuth clients (src/lib/atproto/oauth.ts,
 * oauth-store.ts): allowlist parsing, request-host resolution (allowed,
 * disallowed, spoofed, with a port, mixed case), each host's client metadata
 * (client_id and redirect URI on that origin, valid under the SDK's own
 * validation, scopes unchanged), the (host, tag) round trip through OAuth
 * state and stored sessions, and legacy (host-less) records mapping to the
 * primary host. No network. Run: node scripts/hosts-check.ts
 */
import "./app-loader.ts";

const HOSTS = "https://tvlog.example.com, TV.Example.NET ,https://tvlog.example.net/";
process.env.TVLOG_HOSTS = HOSTS;

const hosts = await import("../src/config/hosts.ts");
const oauth = await import("../src/lib/atproto/oauth.ts");
const store = await import("../src/lib/atproto/oauth-store.ts");
const scopes = await import("../src/lib/atproto/scopes.ts");
const { oauthClientMetadataSchema } = await import("@atproto/oauth-types");

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}
const eq = (name: string, got: unknown, want: unknown) =>
  check(name, JSON.stringify(got) === JSON.stringify(want), { got, want });

const A = "https://tvlog.example.com";
const B = "https://tv.example.net";
const C = "https://tvlog.example.net";

console.log("allowlist parsing");
eq("TVLOG_HOSTS: trimmed, lower-cased, bare host -> https, trailing slash dropped", hosts.APP_ORIGINS, [A, B, C]);
eq("first entry is the primary", hosts.PRIMARY_ORIGIN, A);
eq("unset -> BASE_URL", hosts.parseHosts(undefined, "https://tvlog.sims.computer/"), ["https://tvlog.sims.computer"]);
eq("unset, no BASE_URL -> localhost:3000", hosts.parseHosts(undefined, undefined), ["http://localhost:3000"]);
eq("empty/garbage entries ignored, falls back", hosts.parseHosts(" , ftp://x.y, ", "https://p.example"), ["https://p.example"]);
eq("duplicates collapse, order kept", hosts.parseHosts("b.example,a.example,https://B.example:443"), ["https://b.example", "https://a.example"]);
eq("non-default port kept; localhost -> http", hosts.parseHosts("a.example:8443,localhost:3000"), ["https://a.example:8443", "http://localhost:3000"]);
eq("credentials rejected", hosts.parseHosts("https://u:p@a.example", "https://p.example"), ["https://p.example"]);
eq("path dropped", hosts.parseHosts("https://a.example/some/path"), ["https://a.example"]);

console.log("host resolution");
const O = hosts.APP_ORIGINS;
eq("allowed Host", hosts.resolveOrigin(O, null, "tv.example.net"), B);
eq("allowed Host, mixed case + trailing dot", hosts.resolveOrigin(O, null, "TV.Example.Net."), B);
eq("allowed Host with default port", hosts.resolveOrigin(O, null, "tvlog.example.net:443"), C);
eq("allowed Host with another port -> primary", hosts.resolveOrigin(O, null, "tv.example.net:8443"), A);
eq("X-Forwarded-Host wins over Host", hosts.resolveOrigin(O, "tvlog.example.net", "127.0.0.1:3000"), C);
eq("first of a forwarded list", hosts.resolveOrigin(O, "tv.example.net, proxy.internal", "x"), B);
eq("disallowed Host -> primary", hosts.resolveOrigin(O, null, "evil.example"), A);
eq("spoofed forwarded host (not listed), allowed Host -> Host", hosts.resolveOrigin(O, "evil.example", "tv.example.net"), B);
eq("lookalike suffix -> primary", hosts.resolveOrigin(O, null, "tv.example.net.evil.example"), A);
eq("userinfo/path in Host -> primary", hosts.resolveOrigin(O, "tv.example.net@evil.example", "evil/x"), A);
eq("missing headers -> primary", hosts.resolveOrigin(O, null, null), A);
eq("IP -> primary", hosts.resolveOrigin(O, null, "10.0.0.5"), A);
eq("localhost list matches localhost:3000 only", hosts.resolveOrigin(["http://localhost:3000", "http://tvb.localhost:3000"], null, "tvb.localhost:3000"), "http://tvb.localhost:3000");
const fakeHeaders = (h: Record<string, string>) => ({ get: (n: string) => h[n.toLowerCase()] ?? null });
eq("originForHeaders uses the process allowlist", hosts.originForHeaders(fakeHeaders({ host: "tvlog.example.net" })), C);
eq("originForHeaders: unknown -> primary", hosts.originForHeaders(fakeHeaders({ host: "tvlog.sims.computer" })), A);

console.log("per-host client metadata");
for (const origin of O) {
  for (const [tag, meta, scope] of [
    ["default", oauth.clientMetadata(origin), scopes.OAUTH_SCOPE],
    ["spaces", oauth.spacesClientMetadata(origin), scopes.SPACES_OAUTH_SCOPE],
  ] as const) {
    const label = `${new URL(origin).host} ${tag}`;
    const parsed = oauthClientMetadataSchema.safeParse(meta);
    check(`${label}: valid client metadata`, parsed.success, parsed.error?.issues);
    const path = tag === "spaces" ? "spaces-client-metadata.json" : "client-metadata.json";
    eq(`${label}: client_id on this origin`, meta.client_id, `${origin}/api/auth/${path}`);
    check(
      `${label}: every redirect_uri on the client_id's origin`,
      meta.redirect_uris.every((u) => new URL(u).origin === new URL(meta.client_id).origin),
      meta.redirect_uris,
    );
    eq(`${label}: client_uri / jwks_uri on this origin`, [meta.client_uri, meta.jwks_uri], [origin, `${origin}/api/auth/jwks.json`]);
    eq(`${label}: scope unchanged`, meta.scope, scope);
    eq(`${label}: name and logo (logo on this origin)`, [meta.client_name, meta.logo_uri], ["tvlog", `${origin}/icons/icon-192.png`]);
    check(`${label}: no tos/policy links (no such pages)`, !("tos_uri" in meta) && !("policy_uri" in meta));
    const client = await oauth.getOAuthClient(tag, origin);
    eq(`${label}: SDK client (validated with the keyset) carries it`, client.clientMetadata.client_id, meta.client_id);
  }
}
check(
  "one client instance per (host, tag)",
  (await oauth.getOAuthClient("default", B)) === (await oauth.getOAuthClient("default", B)) &&
    (await oauth.getOAuthClient("default", B)) !== (await oauth.getOAuthClient("spaces", B)) &&
    (await oauth.getOAuthClient("default", B)) !== (await oauth.getOAuthClient("default", A)),
);
eq("default arguments are the primary host", (await oauth.getOAuthClient()).clientMetadata.client_id, oauth.clientMetadata(A).client_id);

console.log("(host, tag) through OAuth state");
store.taggedStateStore("spaces", B).set("n-1", { iss: "x", verifier: "v" } as never);
store.taggedStateStore("default", C).set("n-2", { iss: "x", verifier: "v" } as never);
store.taggedStateStore("spaces").set("n-legacy", { iss: "x", verifier: "v" } as never);
eq("state written on host B (spaces) resolves to it", oauth.resolveCallbackClient("n-1", C), { origin: B, tag: "spaces" });
eq("single use: second read falls back to the callback's host", oauth.resolveCallbackClient("n-1", C), { origin: C, tag: "default" });
eq("state written on host C (default)", oauth.resolveCallbackClient("n-2", A), { origin: C, tag: "default" });
eq("legacy (host-less) state -> primary", oauth.resolveCallbackClient("n-legacy", C), { origin: A, tag: "spaces" });
eq("unknown state -> callback's host, default", oauth.resolveCallbackClient("nope", B), { origin: B, tag: "default" });
eq("absent state -> callback's host, default", oauth.resolveCallbackClient(null, B), { origin: B, tag: "default" });
store.taggedStateStore("default", B).set("n-3", { iss: "x", verifier: "v" } as never);
eq("old resolveClientTagFromState still answers the tag", store.resolveClientTagFromState("n-3"), "default");

console.log("(host, tag) through stored sessions");
const rec = { dpopJwk: { kty: "EC" }, tokenSet: { sub: "did:plc:one" } } as never;
store.sharedSessionStore({ origin: B, tag: "spaces" }).set("did:plc:one", rec);
eq("stamped record -> its client, whatever the cookie says", store.storedSessionClient("did:plc:one", A, "default"), { origin: B, tag: "spaces" });
const restored = await oauth.getSessionOAuthClient("did:plc:one", "default");
eq("restore picks host B's spaces client", restored.client.clientMetadata.client_id, oauth.spacesClientMetadata(B).client_id);
const raw = store.sharedSessionStore().get("did:plc:one") as unknown as Record<string, unknown>;
check("SDK fields kept beside the stamp", !!raw.dpopJwk && !!raw.tokenSet, raw);
store.sharedSessionStore({ origin: C, tag: "default" }).set("did:plc:one", rec);
eq("a newer grant (host C) replaces the stamp", store.storedSessionClient("did:plc:one", A, "spaces"), { origin: C, tag: "default" });
store.sharedSessionStore().set("did:plc:legacy", rec);
eq("legacy record, cookie default -> primary default", store.storedSessionClient("did:plc:legacy", A, "default"), { origin: A, tag: "default" });
eq("legacy record, cookie spaces -> primary spaces", store.storedSessionClient("did:plc:legacy", A, "spaces"), { origin: A, tag: "spaces" });
const legacyRestore = await oauth.getSessionOAuthClient("did:plc:legacy", undefined);
eq("legacy restore uses the primary default client", legacyRestore.client.clientMetadata.client_id, oauth.clientMetadata(A).client_id);
eq("no record -> primary, cookie tag", store.storedSessionClient("did:plc:none", A, "spaces"), { origin: A, tag: "spaces" });
store.sharedSessionStore().set("did:plc:junk", { ...(rec as object), tvlogClient: { origin: 5, tag: "admin" } } as never);
eq("malformed stamp -> primary, cookie tag", store.storedSessionClient("did:plc:junk", A, "default"), { origin: A, tag: "default" });

// The SDK's own store adapter (toDpopKeyStore) must pass the stamp through on
// read and write the record back through our wrapper (which re-stamps it).
const client = await oauth.getOAuthClient("default", C);
const sdkStore = (client as unknown as { sessionGetter?: { store?: { set(k: string, v: unknown): Promise<void> } } })
  .sessionGetter?.store;
if (sdkStore) {
  const { JoseKey } = await import("@atproto/jwk-jose");
  const dpopKey = await JoseKey.generate(["ES256"]);
  await sdkStore.set("did:plc:sdk", { dpopKey, tokenSet: { sub: "did:plc:sdk" } });
  eq("a write through the SDK client's store is stamped with that client", store.storedSessionClient("did:plc:sdk", A, "spaces"), { origin: C, tag: "default" });
} else {
  console.log("  skip SDK session-getter store not reachable in this SDK version");
}

// Link previews: crawlers fetch the card and icons without cookies, so the
// sign-in gate must let them through (a 307 to /login would lose the image).
const { isPublicPath } = await import("../src/lib/authGate.ts");
for (const p of ["/og/tvlog-card.png", "/favicon.ico", "/icon.svg", "/apple-icon.png", "/icons/icon-32.png", "/icons/icon-192.png"]) {
  check(`link-preview asset ${p} is public`, isPublicPath(p));
}

console.log(`\n${failures === 0 ? "all checks passed" : `${failures} check(s) failed`}`);
process.exit(failures ? 1 : 0);
