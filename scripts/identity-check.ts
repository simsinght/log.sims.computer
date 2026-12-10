/**
 * Offline checks for identity resolution and the SSRF guard on every
 * stranger-chosen host (src/lib/atproto/identity.ts, src/lib/net/safeFetch.ts
 * guardedFetch): DID document validation, did:web and PDS URL rules, private
 * addresses, redirects, timeouts, the body cap and decompression against a
 * local TLS server, and source checks that the OAuth client, every AtpAgent
 * and the unauthenticated PDS reads use the guard. No network.
 * Run: node scripts/identity-check.ts
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import https from "node:https";
import zlib from "node:zlib";
import { execFileSync } from "node:child_process";
import { resolveIdentity, pdsFromDoc } from "../src/lib/atproto/identity.ts";
import { createGuardedFetch, guardedGetJson } from "../src/lib/net/safeFetch.ts";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}
const nameOf = async (p: Promise<unknown>) => p.then(() => "ok", (e: { name?: string }) => e?.name ?? "?");
const msgOf = async (p: Promise<unknown>) => p.then(() => "ok", (e: { message?: string }) => e?.message ?? "?");

const PLC = "did:plc:abcdefghijklmnopqrstuvwx";
const doc = (did: string, endpoint: unknown, extra: Record<string, unknown> = {}) => ({
  id: did,
  alsoKnownAs: ["at://alice.example.com"],
  service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: endpoint }],
  ...extra,
});

console.log("identity resolution");
{
  const calls: string[] = [];
  const deps = {
    fetchJson: async (url: string) => {
      calls.push(url);
      if (url.includes("resolveHandle")) return { status: 200, body: { did: PLC } };
      return { status: 200, body: doc(PLC, "https://pds.example.com/") };
    },
    guardedJson: async () => {
      throw new Error("not used");
    },
  };
  const id = await resolveIdentity("@Alice.Example.com", deps);
  check("handle → DID through the fixed resolver, then plc.directory", calls[0] === "https://bsky.social/xrpc/com.atproto.identity.resolveHandle?handle=alice.example.com" && calls[1] === `https://plc.directory/${PLC}`, calls);
  check("...answering the DID, the handle and the PDS (no trailing slash)", id.did === PLC && id.handle === "alice.example.com" && id.pdsUrl === "https://pds.example.com", id);

  const web: string[] = [];
  const webDeps = {
    fetchJson: async () => ({ status: 500, body: null }),
    guardedJson: async (url: string) => {
      web.push(url);
      return doc("did:web:alice.example.com", "https://pds.example.com");
    },
  };
  const w = await resolveIdentity("did:web:alice.example.com", webDeps);
  check("did:web: the host's well-known document, through the guard", web[0] === "https://alice.example.com/.well-known/did.json" && w.pdsUrl === "https://pds.example.com", web);
  web.length = 0;
  for (const bad of ["did:web:localhost%3A3000", "did:web:example.com:user:alice", "did:web:a/b", "did:key:z6Mk", "did:plc:short"]) {
    const m = await msgOf(resolveIdentity(bad, webDeps));
    check(`refused before any request: ${bad}`, m !== "ok" && web.length === 0, m);
  }

  // Through the real guard: a did:web host that resolves to a private address.
  let lookups = 0;
  const viaGuard = {
    fetchJson: async () => ({ status: 500, body: null }),
    guardedJson: (url: string) =>
      guardedGetJson(url, { name: "DidResolve", lookup: async () => { lookups++; return [{ address: "192.168.1.20", family: 4 }]; } }),
  };
  const priv = await msgOf(resolveIdentity("did:web:nas.attacker.net", viaGuard));
  check("did:web host resolving to a private address: refused", /Could not resolve DID document/.test(priv) && lookups === 1, priv);
  const ip = await msgOf(resolveIdentity("did:web:10.0.0.2", { ...viaGuard }));
  check("did:web IP literal: refused, no lookup", ip !== "ok" && lookups === 1, ip);
}

console.log("DID document validation");
{
  const bad = (d: unknown) => {
    try {
      pdsFromDoc(d, PLC);
      return false;
    } catch {
      return true;
    }
  };
  check("a public https PDS passes", !bad(doc(PLC, "https://pds.sims.computer")));
  check("the full-DID service id form passes", !bad({ id: PLC, service: [{ id: `${PLC}#atproto_pds`, serviceEndpoint: "https://pds.example.com" }] }));
  for (const [label, d] of [
    ["http PDS", doc(PLC, "http://pds.example.com")],
    ["IP literal PDS", doc(PLC, "https://127.0.0.1")],
    ["v6 literal PDS", doc(PLC, "https://[::1]")],
    ["local name PDS", doc(PLC, "https://pds.local")],
    ["tailnet PDS", doc(PLC, "https://nas.tail1234.ts.net")],
    ["custom port PDS", doc(PLC, "https://pds.example.com:8443")],
    ["credentials in PDS URL", doc(PLC, "https://u:p@pds.example.com")],
    ["non-string endpoint", doc(PLC, { uri: "https://pds.example.com" })],
    ["no service", { id: PLC }],
    ["service not an array", { id: PLC, service: "x" }],
    ["null service entries", { id: PLC, service: [null, 1, "x"] }],
    ["document for another DID", doc("did:plc:zzzzzzzzzzzzzzzzzzzzzzzz", "https://pds.example.com")],
    ["not an object", "nope"],
  ] as [string, unknown][]) {
    check(`refused: ${label}`, bad(d));
  }
}

console.log("guardedFetch");
{
  const fetchPrivate = createGuardedFetch({ lookup: async () => [{ address: "10.0.0.2", family: 4 }] });
  check("a name resolving to a private address: UnsafeHost", (await nameOf(fetchPrivate("https://pds.attacker.net/xrpc/x"))) === "UnsafeHost");
  const fetchMixed = createGuardedFetch({ lookup: async () => [{ address: "8.8.8.8", family: 4 }, { address: "100.100.1.1", family: 4 }] });
  check("...a mixed public + tailnet answer too", (await nameOf(fetchMixed("https://pds.attacker.net/xrpc/x"))) === "UnsafeHost");
  for (const u of ["http://pds.example.com/", "https://127.0.0.1/", "https://localhost/", "https://pds.example.com:8080/", "file:///etc/passwd"]) {
    check(`URL refused before any lookup: ${u}`, (await nameOf(fetchPrivate(u))) === "UnsafeHost");
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "identity-tls-"));
  const HOST = "pds.tvlog-check.net";
  let tlsOk = false;
  try {
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", path.join(dir, "k.pem"), "-out", path.join(dir, "c.pem"), "-days", "1", "-subj", `/CN=${HOST}`, "-addext", `subjectAltName=DNS:${HOST}`], { stdio: "ignore" });
    tlsOk = true;
  } catch {
    console.log("       (openssl unavailable: live-connection checks skipped)");
    // CI must not pass by skipping them.
    check("openssl is available (required under CI)", !process.env.CI);
  }
  if (tlsOk) {
    const cert = fs.readFileSync(path.join(dir, "c.pem"), "utf8");
    const seen: { host?: string; sni?: string; path?: string; method?: string; body?: string }[] = [];
    const srv = https.createServer({ key: fs.readFileSync(path.join(dir, "k.pem")), cert }, (req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        seen.push({ host: req.headers.host, sni: (req.socket as unknown as { servername?: string }).servername, path: req.url, method: req.method, body: Buffer.concat(chunks).toString() });
        if (req.url === "/redirect") {
          res.writeHead(302, { Location: "https://169.254.169.254/latest/meta-data" });
          return res.end();
        }
        if (req.url === "/slow") return; // never answers
        if (req.url === "/big") {
          res.writeHead(200, { "content-type": "application/json" });
          return res.end(JSON.stringify({ x: "y".repeat(5000) }));
        }
        if (req.url === "/gzip") {
          res.writeHead(200, { "content-type": "application/json", "content-encoding": "gzip", "dpop-nonce": "n1" });
          return res.end(zlib.gzipSync(JSON.stringify({ zipped: true })));
        }
        if (req.url === "/bomb") {
          res.writeHead(200, { "content-type": "application/json", "content-encoding": "gzip" });
          return res.end(zlib.gzipSync(Buffer.alloc(200_000, 32)));
        }
        if (req.url === "/empty") {
          res.writeHead(204);
          return res.end();
        }
        res.writeHead(req.url === "/err" ? 401 : 200, { "content-type": "application/json", "www-authenticate": 'DPoP error="use_dpop_nonce"' });
        res.end(JSON.stringify({ ok: true, method: req.method }));
      });
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
    const port = (srv.address() as { port: number }).port;
    let calls = 0;
    const base = {
      lookup: async () => {
        calls++;
        return [{ address: "127.0.0.1", family: 4 }];
      },
      allowAddress: (ip: string) => ip === "127.0.0.1",
      ca: cert,
      ports: [port],
    };
    const f = createGuardedFetch(base);
    const url = (p: string) => `https://${HOST}:${port}${p}`;

    const ok = await f(url("/ok"));
    check("GET: status, JSON and headers come through", ok.status === 200 && (await ok.json()).ok === true && ok.headers.get("www-authenticate")?.includes("use_dpop_nonce") === true);
    check("...connected with the original name for SNI and Host", seen[0]?.sni === HOST && seen[0]?.host === `${HOST}:${port}`, seen[0]);
    check("...and response.url is the request URL", ok.url === url("/ok"));
    const post = await f(url("/post"), { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ a: "1" }) });
    check("POST: the body arrives", post.status === 200 && seen.at(-1)?.method === "POST" && seen.at(-1)?.body === "a=1", seen.at(-1));
    const e401 = await f(url("/err"));
    check("an error status is answered, not thrown (the SDKs read the body)", e401.status === 401 && (await e401.json()).ok === true);
    const gz = await f(url("/gzip"));
    check("gzip is decoded and its encoding header dropped", gz.headers.get("content-encoding") === null && (await gz.json()).zipped === true && gz.headers.get("dpop-nonce") === "n1");
    const empty = await f(url("/empty"));
    check("204: no body", empty.status === 204 && (await empty.text()) === "");

    const before = seen.length;
    const redirect = await nameOf(f(url("/redirect")));
    check("a redirect is an error and is not followed", redirect === "GuardedRedirect" && seen.length === before + 1, { redirect });
    const redirectManual = await nameOf(f(url("/redirect"), { redirect: "follow" }));
    check("...whatever init.redirect asks", redirectManual === "GuardedRedirect");

    const fSmall = createGuardedFetch({ ...base, maxBytes: 1000 });
    const big = await fSmall(url("/big")).then((r) => r.text()).then(() => "ok", (e: { name?: string }) => e?.name);
    check("the body cap holds", big === "GuardedTooLarge", big);
    const bomb = await fSmall(url("/bomb")).then((r) => r.text()).then(() => "ok", (e: { name?: string }) => e?.name);
    check("...counted after decompression (a gzip bomb)", bomb === "GuardedTooLarge", bomb);

    const fFast = createGuardedFetch({ ...base, timeoutMs: 300 });
    const t0 = Date.now();
    const slow = await nameOf(fFast(url("/slow")));
    check("a hung server times out", slow === "GuardedTimeout" && Date.now() - t0 < 3000, { slow, ms: Date.now() - t0 });
    const aborted = await nameOf(f(url("/slow"), { signal: AbortSignal.timeout(200) }));
    check("...and the caller's own signal still applies", aborted === "TimeoutError" || aborted === "AbortError", aborted);

    const other = await nameOf(f(`https://other.tvlog-check.net:${port}/ok`));
    check("a certificate for another name is refused", other === "Guarded", other);

    // Rebinding: the second lookup of the name answers a private address.
    let n = 0;
    const rebinding = createGuardedFetch({
      ...base,
      lookup: async () => (++n === 1 ? [{ address: "127.0.0.1", family: 4 }] : [{ address: "10.0.0.66", family: 4 }]),
    });
    const first = await rebinding(url("/ok"), { headers: { connection: "close" } });
    await first.text();
    check("first connection: vetted and served", first.status === 200);
    check("a new connection is vetted again (a rebinding name is refused)", (await nameOf(rebinding(url("/ok")))) === "UnsafeHost" && n === 2, n);
    srv.close();
  }
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log("wiring (source)");
{
  const read = (p: string) => fs.readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");
  const oauth = read("lib/atproto/oauth.ts");
  check("the OAuth client fetches through guardedFetch", /new NodeOAuthClient\(\{[\s\S]*fetch: guardedFetch,[\s\S]*\}\)/.test(oauth));
  const walk = (d: string): string[] =>
    fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(d, e.name)] : []));
  const srcDir = new URL("../src/", import.meta.url).pathname;
  const unguardedAgents: string[] = [];
  for (const file of walk(srcDir)) {
    const s = fs.readFileSync(file, "utf8");
    for (const m of s.matchAll(/new AtpAgent\(\{[^}]*\}/g)) {
      if (!/fetch: guardedFetch/.test(m[0])) unguardedAgents.push(path.relative(srcDir, file));
    }
  }
  check("every AtpAgent (a PDS from a DID document) fetches through guardedFetch", unguardedAgents.length === 0, unguardedAgents);
  const identity = read("lib/atproto/identity.ts");
  check("identity.ts: the only plain fetch is the fixed-host helper (bsky.social, plc.directory)", (identity.match(/\bfetch\(/g) ?? []).length === 1 && /async function fixedHostJson/.test(identity) && /guardedGetJson\(url, \{ name: "DidResolve"/.test(identity));
  check("unauthenticated settings read and spaces probe default to guardedFetch", /fetchImpl: FetchLike = guardedFetch/.test(read("lib/atproto/diaryMode.ts")) && /fetchImpl: FetchLike = guardedFetch/.test(read("lib/atproto/spaces-support.ts")));
}

if (failures) {
  console.log(`\n${failures} check(s) FAILED`);
  process.exit(1);
}
console.log("\nall identity checks passed");
