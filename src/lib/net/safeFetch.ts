/**
 * Requests to URLs a stranger chose (the PDS a DID document names, a did:web
 * host, an OAuth authorization server). The server sits on a home network
 * (and a tailnet), so a hostile account must not be able to point it at
 * anything inside. Three entry points share the rules: guardedGetJson /
 * guardedRequestJson (one JSON request) and guardedFetch (a drop-in `fetch`
 * for SDKs: the OAuth client, AtpAgent). The rules:
 *
 *  - https only, default port, no credentials, no IP literals, no local
 *    names (.local, .internal, .lan, .home.arpa, …);
 *  - the name is resolved ONCE, and every address it returns must be public
 *    (isPrivateAddress); the connection then goes to the first of those exact
 *    addresses, with the original name for SNI, certificate checking and the
 *    Host header, so no second resolution (DNS rebinding) can happen
 *    (guardedFetch: the vetted answer is the one its pooled keep-alive
 *    connection is opened to; every new connection is vetted again);
 *  - redirects are not followed (any 3xx is an error), a timeout covers the
 *    whole request, and the body is capped.
 *
 * Errors carry a name and a status only (no URL). Node built-ins only, so
 * the checks (scripts/friends-check.ts, scripts/identity-check.ts) load it
 * under Node's strip-types; the lookup, the address rule and the CA are
 * injectable for them.
 */
import dns from "node:dns/promises";
import https from "node:https";
import net from "node:net";
import zlib from "node:zlib";

export interface GuardedOptions {
  /** One DNS resolution of `host` (all addresses). Default: dns.lookup(all). */
  lookup?: (host: string) => Promise<{ address: string; family: number }[]>;
  /** Address rule (tests only; default: !isPrivateAddress). */
  allowAddress?: (ip: string) => boolean;
  /** Extra trusted CA (tests only). */
  ca?: string;
  /** Ports allowed besides the default 443 (tests only). */
  ports?: number[];
  timeoutMs?: number;
  maxBytes?: number;
  /** Error name prefix for logs ("CatchUp", "DidResolve"). */
  name?: string;
}

const LOCAL_SUFFIX = /(^|\.)(local|localhost|internal|intranet|lan|home|corp|private|arpa|test|invalid|example|onion|ts\.net)$/;

function err(name: string, status?: number): Error {
  return Object.assign(new Error("request failed"), { name, status });
}

function v4Private(ip: string): boolean {
  const p = ip.split(".").map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b, c] = p;
  return (
    a === 0 || // 0.0.0.0/8
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // CGNAT 100.64/10 (tailnets)
    (a === 169 && b === 254) || // link-local
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) || // IETF, TEST-NET-1
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224 // multicast, reserved, broadcast
  );
}

/** "::ffff:7f00:1" → 8 numeric hextets (null if not IPv6). An embedded dotted v4 tail is converted. */
function v6Hextets(ip: string): number[] | null {
  let s = ip.toLowerCase().replace(/%.*$/, "");
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (dotted) {
    const p = dotted[1].split(".").map(Number);
    if (p.some((n) => n > 255)) return null;
    s = s.slice(0, -dotted[1].length) + `${((p[0] << 8) | p[1]).toString(16)}:${((p[2] << 8) | p[3]).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0) return null;
  const all = [...head, ...Array(fill).fill("0"), ...tail];
  if (all.length !== 8) return null;
  const out = all.map((h) => (/^[0-9a-f]{1,4}$/.test(h) ? parseInt(h, 16) : NaN));
  return out.some(Number.isNaN) ? null : out;
}

/**
 * True for any address that isn't plainly public: loopback, private,
 * CGNAT/tailnet, link-local, unique-local, multicast, unspecified,
 * documentation and benchmarking ranges, and v4 ranges reached through
 * v4-mapped / v4-compatible / NAT64 v6 forms. Unparseable counts as private.
 */
export function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) return v4Private(ip);
  if (!net.isIPv6(ip)) return true;
  const h = v6Hextets(ip);
  if (!h) return true;
  const v4 = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  const zeros = (n: number) => h.slice(0, n).every((x) => x === 0);
  if (zeros(8)) return true; // ::
  if (zeros(7) && h[7] === 1) return true; // ::1
  if (zeros(5) && h[5] === 0xffff) return v4Private(v4(h[6], h[7])); // ::ffff:a.b.c.d
  if (zeros(6)) return true; // ::a.b.c.d (deprecated compat) — never public
  if (h[0] === 0x64 && h[1] === 0xff9b) return v4Private(v4(h[6], h[7])); // NAT64
  if ((h[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
  if ((h[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((h[0] & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local
  if ((h[0] & 0xff00) === 0xff00) return true; // multicast
  if (h[0] === 0x2001 && h[1] === 0x0db8) return true; // documentation
  if (h[0] === 0x2002) return v4Private(v4(h[1], h[2])); // 6to4
  if (h[0] === 0x2001 && h[1] === 0) return true; // Teredo
  return false;
}

/** The URL's checks before any lookup. Throws UnsafeHost. */
export function vetUrl(raw: string | URL, ports: number[] = []): URL {
  let u: URL;
  try {
    u = new URL(String(raw));
  } catch {
    throw err("UnsafeHost");
  }
  const host = u.hostname.toLowerCase();
  if (
    String(raw).length > 2048 ||
    u.protocol !== "https:" ||
    u.username ||
    u.password ||
    (u.port !== "" && !ports.includes(Number(u.port))) ||
    net.isIP(host.replace(/^\[|\]$/g, "")) !== 0 ||
    !host.includes(".") ||
    host.length > 253 ||
    LOCAL_SUFFIX.test(host)
  ) {
    throw err("UnsafeHost");
  }
  return u;
}

/**
 * GET JSON from a stranger-chosen https URL, pinned to the one vetted
 * address. Throws (name + status only) on anything unsafe or unexpected.
 */
export async function guardedGetJson(raw: string | URL, opts: GuardedOptions = {}): Promise<unknown> {
  const name = opts.name ?? "Guarded";
  const r = await guardedRequestJson(raw, {}, opts);
  if (r.status !== 200) throw err(name, r.status);
  return r.json;
}

/**
 * One request (GET, or POST with a JSON body) to a stranger-chosen https
 * URL under the same rules as guardedGetJson, answering the status and the
 * parsed JSON body whatever the status (an XRPC error body is how a space
 * read says "not a member" or "credential expired"). A 3xx, an unsafe host,
 * a timeout, an oversized or unparseable 200 body still throw (name and
 * status only). Extra `headers` are sent as given (Authorization included:
 * the caller decides what goes to that host).
 */
export async function guardedRequestJson(
  raw: string | URL,
  req: { method?: "GET" | "POST"; headers?: Record<string, string>; body?: unknown },
  opts: GuardedOptions = {},
): Promise<{ status: number; json: unknown }> {
  const payload = req.body === undefined ? undefined : Buffer.from(JSON.stringify(req.body), "utf8");
  const extra: Record<string, string> = { ...(req.headers ?? {}) };
  if (payload) {
    extra["Content-Type"] = "application/json";
    extra["Content-Length"] = String(payload.length);
  }
  return request(raw, req.method ?? "GET", extra, payload, opts);
}

async function request(
  raw: string | URL,
  method: "GET" | "POST",
  extraHeaders: Record<string, string>,
  payload: Buffer | undefined,
  opts: GuardedOptions,
): Promise<{ status: number; json: unknown }> {
  const name = opts.name ?? "Guarded";
  const u = vetUrl(raw, opts.ports);
  const host = u.hostname.toLowerCase();
  const allow = opts.allowAddress ?? ((ip: string) => !isPrivateAddress(ip));
  const lookup = opts.lookup ?? ((h: string) => dns.lookup(h, { all: true, verbatim: true }));
  let addrs: { address: string; family: number }[];
  try {
    addrs = await lookup(host);
  } catch {
    throw err("UnresolvedHost");
  }
  if (!addrs.length || addrs.some((a) => !allow(a.address))) throw err("UnsafeHost");
  const pinned = addrs[0];
  const timeoutMs = opts.timeoutMs ?? 8_000;
  const maxBytes = opts.maxBytes ?? 1024 * 1024;

  return new Promise<{ status: number; json: unknown }>((resolve, reject) => {
    let settled = false;
    const fail = (e: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      req.destroy();
      reject(e);
    };
    const req = https.request({
      method,
      // The vetted address itself: no name for Node to resolve again.
      host: pinned.address,
      family: pinned.family,
      port: u.port ? Number(u.port) : 443,
      path: `${u.pathname}${u.search}`,
      // TLS SNI and certificate identity are checked against the name.
      servername: host,
      headers: {
        ...extraHeaders,
        Host: u.port ? `${host}:${u.port}` : host,
        Accept: "application/json",
        "User-Agent": "tvlog",
      },
      ca: opts.ca,
      agent: false,
      // Belt and braces: should anything ask to resolve, it gets the pinned address.
      lookup: ((_h: string, o: unknown, cb: (e: null, a: string | { address: string; family: number }[], f?: number) => void) => {
        const all = (o as { all?: boolean } | undefined)?.all;
        if (all) cb(null, [{ address: pinned.address, family: pinned.family }]);
        else cb(null, pinned.address, pinned.family);
      }) as never,
    });
    const timer = setTimeout(() => fail(err(`${name}Timeout`)), timeoutMs);
    req.on("error", () => fail(err(name)));
    req.on("response", (res) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400) return fail(err(`${name}Redirect`, status));
      if (status < 200 || status >= 600) return fail(err(name, status));
      if (Number(res.headers["content-length"] ?? 0) > maxBytes) return fail(err(`${name}TooLarge`));
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (c: Buffer) => {
        size += c.length;
        if (size > maxBytes) return fail(err(`${name}TooLarge`));
        chunks.push(c);
      });
      res.on("error", () => fail(err(name)));
      res.on("end", () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        let json: unknown = null;
        try {
          json = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch {
          // An error status may come with any body; a 200 must be JSON.
          if (status === 200) return reject(err(`${name}BadJson`));
        }
        resolve({ status, json });
      });
    });
    req.end(payload);
  });
}

type LookupCallback = (
  e: Error | null,
  address?: string | { address: string; family: number }[],
  family?: number,
) => void;

const GUARD_ERRORS = new Set(["UnsafeHost", "UnresolvedHost"]);
export const GUARDED_FETCH_TIMEOUT_MS = 30_000;
export const GUARDED_FETCH_MAX_BYTES = 10 * 1024 * 1024;

/**
 * A drop-in `fetch` under the rules above, for SDKs that take one: the OAuth
 * client (identity resolution, PDS and authorization-server metadata, PAR,
 * tokens, and every request of an OAuth session) and AtpAgent (app-password
 * sessions, bare PDS reads). Unlike the platform fetch: https to a public
 * address on the default port only (UnsafeHost before anything is sent); a
 * 3xx is an error and is never followed, whatever `init.redirect` says; one
 * timeout covers the whole exchange, body included (the caller's signal
 * still applies); the response body is capped after decompression; and
 * Next's fetch cache is never involved. Connections are kept alive per host;
 * each new connection's DNS answer is vetted, and it connects only to
 * addresses from that vetted answer.
 */
export function createGuardedFetch(opts: GuardedOptions = {}): typeof fetch {
  const name = opts.name ?? "Guarded";
  const allow = opts.allowAddress ?? ((ip: string) => !isPrivateAddress(ip));
  const lookupAll = opts.lookup ?? ((h: string) => dns.lookup(h, { all: true, verbatim: true }));
  const timeoutMs = opts.timeoutMs ?? GUARDED_FETCH_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? GUARDED_FETCH_MAX_BYTES;
  const agent = new https.Agent({ keepAlive: true, ca: opts.ca });

  // Called by Node for every new connection (a pooled one is reused as is).
  const vettedLookup = (host: string, options: unknown, cb: LookupCallback) => {
    const o = (typeof options === "object" && options ? options : {}) as { all?: boolean; family?: number };
    lookupAll(host).then(
      (addrs) => {
        if (!addrs.length || addrs.some((a) => !allow(a.address))) return cb(err("UnsafeHost"));
        const fam = o.family === 4 || o.family === 6 ? addrs.filter((a) => a.family === o.family) : addrs;
        if (!fam.length) return cb(err("UnresolvedHost"));
        if (o.all) cb(null, fam.map((a) => ({ address: a.address, family: a.family })));
        else cb(null, fam[0].address, fam[0].family);
      },
      () => cb(err("UnresolvedHost")),
    );
  };

  async function guardedFetchImpl(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const request = new Request(input, init);
    const u = vetUrl(request.url, opts.ports);
    const signal = request.signal;
    signal.throwIfAborted();
    const payload =
      request.method === "GET" || request.method === "HEAD" ? undefined : Buffer.from(await request.arrayBuffer());
    const headers: Record<string, string> = {};
    request.headers.forEach((v, k) => {
      headers[k] = v;
    });
    headers["accept"] ??= "*/*";
    headers["user-agent"] ??= "tvlog";
    headers["accept-encoding"] = "gzip, deflate, br";
    if (payload) headers["content-length"] = String(payload.length);

    return new Promise<Response>((resolve, reject) => {
      let settled = false;
      let res: import("node:http").IncomingMessage | undefined;
      let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
      };
      const fail = (e: unknown) => {
        done();
        req.destroy();
        res?.destroy();
        if (!settled) {
          settled = true;
          reject(e);
        } else {
          try {
            stream?.error(e);
          } catch {
            // already closed or errored
          }
        }
      };
      const onAbort = () => fail(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
      const timer = setTimeout(() => fail(err(`${name}Timeout`)), timeoutMs);

      const req = https.request({
        method: request.method,
        // The name, not an address: Node resolves it through vettedLookup and
        // uses it for SNI, the certificate check and Host.
        host: u.hostname,
        port: u.port ? Number(u.port) : 443,
        path: `${u.pathname}${u.search}`,
        headers,
        agent,
        lookup: vettedLookup as never,
      });
      req.on("error", (e) => fail(GUARD_ERRORS.has(e?.name) ? err(e.name) : err(name)));
      req.on("response", (r) => {
        res = r;
        const status = r.statusCode ?? 0;
        if (status >= 300 && status < 400) return fail(err(`${name}Redirect`, status));
        if (status < 200 || status > 599) return fail(err(name, status));
        if (Number(r.headers["content-length"] ?? 0) > maxBytes) return fail(err(`${name}TooLarge`));
        const enc = String(r.headers["content-encoding"] ?? "").trim().toLowerCase();
        const decoder =
          enc === "gzip" || enc === "x-gzip"
            ? zlib.createGunzip()
            : enc === "deflate"
              ? zlib.createInflate()
              : enc === "br"
                ? zlib.createBrotliDecompress()
                : null;
        const out = new Headers();
        for (let i = 0; i + 1 < r.rawHeaders.length; i += 2) {
          const k = r.rawHeaders[i].toLowerCase();
          if (decoder && (k === "content-encoding" || k === "content-length")) continue;
          try {
            out.append(r.rawHeaders[i], r.rawHeaders[i + 1]);
          } catch {
            // a header the Headers class refuses: dropped
          }
        }
        const noBody = request.method === "HEAD" || status === 204 || status === 205 || status === 304;
        let body: ReadableStream<Uint8Array> | null = null;
        if (noBody) {
          done();
          r.resume();
        } else {
          const src: NodeJS.ReadableStream = decoder ? r.pipe(decoder) : r;
          let size = 0;
          body = new ReadableStream<Uint8Array>({
            start(controller) {
              stream = controller;
              src.on("data", (c: Buffer) => {
                size += c.length;
                if (size > maxBytes) return fail(err(`${name}TooLarge`));
                controller.enqueue(new Uint8Array(c.buffer, c.byteOffset, c.byteLength));
              });
              src.on("end", () => {
                done();
                try {
                  controller.close();
                } catch {
                  // errored meanwhile
                }
              });
              src.on("error", () => fail(err(name)));
            },
            cancel() {
              done();
              req.destroy();
              r.destroy();
            },
          });
        }
        let response: Response;
        try {
          response = new Response(body, { status, statusText: r.statusMessage ?? "", headers: out });
        } catch {
          return fail(err(name, status));
        }
        Object.defineProperty(response, "url", { value: request.url });
        settled = true;
        resolve(response);
      });
      req.end(payload);
    });
  }
  return guardedFetchImpl as typeof fetch;
}

/** The shared guarded fetch (30 s, 10 MB). */
export const guardedFetch: typeof fetch = createGuardedFetch();
