/**
 * Lets a standalone check import the app's own modules: a resolve hook maps
 * the "@/" alias to src/, transforms (not just strips) their TypeScript, and
 * swaps the few modules that need a running server (session, auth, the
 * appview service, guest tiers) for inert stubs. A check's fake agent goes in
 * globalThis.__tvlogFakeAgent (what getAuthedAgent / requireAgent answer),
 * and its session, if it needs one, in globalThis.__tvlogFakeSession (what
 * getSession answers; {} otherwise).
 * TMDB stays off the disk (TVLOG_TMDB_CACHE=off) with a dummy key; a check
 * stubs fetch itself. A guest's TMDB allowance (takeGuestLookup) always
 * admits unless a check sets globalThis.__tvlogGuestLookup; every account is
 * a friend-tier one (tierFor) unless it sets globalThis.__tvlogFakeTier. The
 * appview's getStore answers globalThis.__tvlogFakeStore (null otherwise),
 * readyStore globalThis.__tvlogFakeReadyStore, readyListStore
 * globalThis.__tvlogFakeReadyListStore. "server-only" (a
 * Next alias, not a package) resolves to an empty module. Import it first,
 * then the app's modules with `await import(...)` (static imports are linked
 * before the hook is registered): `import "./app-loader.ts";`.
 */
import { register } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
process.env.TVLOG_TMDB_CACHE = "off";
process.env.TMDB_API_KEY = "test-key";
delete process.env.TVLOG_DATA_DIR;

const stub = (src: string) => `data:text/javascript,${encodeURIComponent(src)}`;
const STUBS: Record<string, string> = {
  // Next aliases it per bundle layer (empty on the server, a throw in client
  // code); under plain Node it is not a package, so it is empty here.
  "server-only": stub(``),
  "@/lib/session": stub(`export async function getSession() { return globalThis.__tvlogFakeSession ?? {}; }`),
  "@/lib/atproto/agent": stub(
    `export async function getAuthedAgent() { return globalThis.__tvlogFakeAgent ?? null; }`,
  ),
  "@/lib/requireAuth": stub(
    `export async function apiUnauthorized() { return null; }
     export async function requireAgent() { return globalThis.__tvlogFakeAgent; }`,
  ),
  "@/lib/tiers/server": stub(
    `export const SLOW_DOWN_MESSAGE = "slow down";
     export async function takeGuestLookup() { return globalThis.__tvlogGuestLookup ? globalThis.__tvlogGuestLookup() : true; }
     export function tierFor() { return globalThis.__tvlogFakeTier ?? "friend"; }
     export async function takeGuestProfileRead() { return true; }
     export async function currentTier() { return null; }`,
  ),
  "@/lib/appview/service": stub(
    `export function readyStore() { return globalThis.__tvlogFakeReadyStore ?? null; }
     export function readyListStore() { return globalThis.__tvlogFakeReadyListStore ?? null; }
     export function listReadiness() { return "off"; }
     export function getStore() { return globalThis.__tvlogFakeStore ?? null; }
     export function noteIndexReadFailure() {}
     export function indexReadiness() { return "off"; }
     export function noteSignIn() {}
     export function noteRouting() {}
     export function appviewRuntime() { return null; }
     export function observeFollowChanges() {}`,
  ),
};
const hooks = `
import fs from "node:fs";
const ROOT = ${JSON.stringify(ROOT)};
const STUBS = ${JSON.stringify(STUBS)};
export async function resolve(specifier, context, next) {
  if (STUBS[specifier]) return { url: STUBS[specifier], shortCircuit: true };
  // Extensionless relative imports between app modules ("./store"): the same
  // lookup as the alias, and the same stubs (by the alias they stand for).
  const fromSrc = context.parentURL && context.parentURL.startsWith("file://" + ROOT + "/src/");
  if (fromSrc && specifier.startsWith(".") && !specifier.split("/").pop().includes(".")) {
    const abs = new URL(specifier, context.parentURL).pathname;
    const alias = "@/" + abs.slice((ROOT + "/src/").length);
    if (STUBS[alias]) return { url: STUBS[alias], shortCircuit: true };
    specifier = alias;
  }
  if (specifier.startsWith("@/")) {
    const base = ROOT + "/src/" + specifier.slice(2);
    for (const f of [base, base + ".ts", base + ".tsx", base + "/index.ts"]) {
      if (fs.existsSync(f) && fs.statSync(f).isFile()) {
        return { url: "file://" + f, shortCircuit: true };
      }
    }
  }
  // Next's subpath entry points are CommonJS files without an exports map.
  if (specifier.startsWith("next/") && !specifier.includes(".")) return next(specifier + ".js", context);
  return next(specifier, context);
}
// App modules aren't all strip-only TypeScript (tmdb.ts has a parameter
// property), so they are transformed rather than stripped.
import { stripTypeScriptTypes } from "node:module";
export async function load(url, context, next) {
  if (url.startsWith("file://" + ROOT + "/src/") && url.endsWith(".ts")) {
    const code = fs.readFileSync(new URL(url), "utf8");
    return { format: "module", source: stripTypeScriptTypes(code, { mode: "transform", sourceUrl: url }), shortCircuit: true };
  }
  return next(url, context);
}`;
register(stub(hooks), pathToFileURL(ROOT + "/"));

