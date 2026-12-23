/**
 * Offline checks for the sign-in routes' edges:
 *  - POST /api/auth/login with a JSON body that isn't an object (malformed,
 *    null, a string, an array) is the same "missing" redirect as an empty
 *    one, never a 500.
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

if (failures) {
  console.log(`\n${failures} check(s) FAILED`);
  process.exit(1);
}
console.log("\nall auth-login checks passed");
