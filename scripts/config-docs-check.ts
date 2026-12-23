/**
 * docs/config.md lists every environment variable the app reads: greps src/
 * and next.config.ts for process.env.X, env.X, process.env["X"] and the
 * tiers' envStr/envInt("X") helpers, and fails on a name the doc doesn't
 * mention (or a documented name nothing reads any more), or on a
 * process.env read outside src/lib/config.ts and its listed exceptions.
 * No network.
 * Run: node scripts/config-docs-check.ts
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

const walk = (d: string): string[] =>
  fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(d, e.name)) : /\.(ts|tsx|mjs|js)$/.test(e.name) ? [path.join(d, e.name)] : [],
  );
const files = [...walk(path.join(ROOT, "src")), path.join(ROOT, "next.config.ts")];
const PATTERNS = [
  /\bprocess\.env\.([A-Z][A-Z0-9_]+)/g,
  /\bprocess\.env\[\s*["']([A-Z][A-Z0-9_]+)["']\s*\]/g,
  /\benv\.([A-Z][A-Z0-9_]+)/g,
  /\benv(?:Str|Int)\(\s*["']([A-Z][A-Z0-9_]+)["']/g,
  /DATA_DIR_ENV = ["']([A-Z][A-Z0-9_]+)["']/g,
];
// The files that may read process.env: the config module, and the few it
// lists as read elsewhere on purpose (src/lib/config.ts header).
const ENV_READERS = new Set([
  "src/lib/config.ts",
  "src/lib/env.ts",
  "src/lib/sessionOptions.ts",
  "src/lib/debugRoutes.ts",
  "src/instrumentation.ts",
  "src/lib/offlineHeaders.ts",
  "src/components/ServiceWorkerRegister.tsx",
  "next.config.ts",
]);
const read = new Map<string, string>();
const strays: string[] = [];
for (const f of files) {
  // Code only: drop line and block comments (names mentioned in prose don't count).
  const src = fs.readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  for (const re of PATTERNS) for (const m of src.matchAll(re)) if (!read.has(m[1])) read.set(m[1], path.relative(ROOT, f));
  if (/\bprocess\.env\b/.test(src) && !ENV_READERS.has(path.relative(ROOT, f))) strays.push(path.relative(ROOT, f));
}
const doc = fs.readFileSync(path.join(ROOT, "docs/config.md"), "utf8");
const documented = new Set([...doc.matchAll(/`([A-Z][A-Z0-9_]+)`/g)].map((m) => m[1]));

console.log("config docs");
check("found the variables the code reads", read.size >= 30, [...read.keys()]);
const missing = [...read.keys()].filter((k) => !documented.has(k)).map((k) => `${k} (${read.get(k)})`);
check("every variable the code reads is in docs/config.md", missing.length === 0, missing);
const rows = [...doc.matchAll(/^\| `([A-Z][A-Z0-9_]+)`/gm)].map((m) => m[1]);
const stale = rows.filter((k) => !read.has(k));
check("every documented row is still read somewhere", stale.length === 0, stale);
check("process.env is read only in src/lib/config.ts and its listed exceptions", strays.length === 0, strays);
check("the README links the table", /docs\/config\.md/.test(fs.readFileSync(path.join(ROOT, "README.md"), "utf8")));

if (failures) {
  console.log(`\n${failures} check(s) FAILED`);
  process.exit(1);
}
console.log("\nall config-docs checks passed");
