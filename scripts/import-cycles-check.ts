/**
 * No import cycles in src/: a module that (through others) imports itself can
 * see an import as `undefined` at load time, depending on which module the
 * bundler or Node happens to load first. Builds the graph of static imports
 * and re-exports (type-only ones included, as madge counts them; dynamic
 * import() is lazy and left out), resolving "@/" and relative paths, and
 * fails on any cycle not listed in KNOWN below.
 *
 * The lower layers tell the appview what they see through observers it
 * registers (src/lib/atproto/routing.ts observeRouting, spaces.ts
 * observeSignIn, appview/service.ts observeFollowChanges) instead of
 * importing it; a new cycle usually wants the same move, or a shared type
 * moved down a layer.
 *
 * No network. Run: node scripts/import-cycles-check.ts
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC = path.join(ROOT, "src");
let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail, null, 1)}`}`);
  }
}

// Cycles that are known and accepted, as their sorted member lists.
const KNOWN = new Set<string>([
  // HistoryShows uses HistoryView's context hook (useHistoryView), and
  // HistoryView renders HistoryShows. Fix: the context in its own module.
  ["src/components/HistoryShows.tsx", "src/components/HistoryView.tsx"].join(" "),
]);

const walk = (d: string): string[] =>
  fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(d, e.name)) : /\.(ts|tsx)$/.test(e.name) && !e.name.endsWith(".d.ts") ? [path.join(d, e.name)] : [],
  );
const files = walk(SRC);
const known = new Set(files);

function resolve(from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = path.join(SRC, spec.slice(2));
  else if (spec.startsWith(".")) base = path.resolve(path.dirname(from), spec);
  else return null; // a package
  for (const c of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), path.join(base, "index.tsx")]) {
    if (known.has(c)) return c;
  }
  return null;
}

// Static `import ... from "x"`, `import "x"`, `export ... from "x"`; comments dropped first.
const IMPORT_RE = /(?:^|[\n;])\s*(?:import|export)\s+(?:type\s+)?(?:[\w*{}\s,$]+?\s+from\s+)?["']([^"']+)["']/g;
const graph = new Map<string, string[]>();
let edges = 0;
for (const f of files) {
  const src = fs.readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  const deps = new Set<string>();
  for (const m of src.matchAll(IMPORT_RE)) {
    const to = resolve(f, m[1]);
    if (to && to !== f) deps.add(to);
  }
  graph.set(f, [...deps]);
  edges += deps.size;
}

// Tarjan's strongly connected components: every component with more than
// one module is a cycle (a self-import is dropped above).
const index = new Map<string, number>();
const low = new Map<string, number>();
const onStack = new Set<string>();
const stack: string[] = [];
const sccs: string[][] = [];
let next = 0;
function strong(v: string): void {
  index.set(v, next);
  low.set(v, next);
  next++;
  stack.push(v);
  onStack.add(v);
  for (const w of graph.get(v) ?? []) {
    if (!index.has(w)) {
      strong(w);
      low.set(v, Math.min(low.get(v)!, low.get(w)!));
    } else if (onStack.has(w)) {
      low.set(v, Math.min(low.get(v)!, index.get(w)!));
    }
  }
  if (low.get(v) === index.get(v)) {
    const comp: string[] = [];
    let w: string;
    do {
      w = stack.pop()!;
      onStack.delete(w);
      comp.push(w);
    } while (w !== v);
    if (comp.length > 1) sccs.push(comp.map((c) => path.relative(ROOT, c)).sort());
  }
}
for (const f of files) if (!index.has(f)) strong(f);

console.log("import cycles");
check("read the import graph", files.length > 200 && edges > 500, { files: files.length, edges });
const found = sccs.map((c) => c.join(" "));
const unknown = found.filter((c) => !KNOWN.has(c));
check("no import cycles in src/ beyond the known ones", unknown.length === 0, unknown);
const gone = [...KNOWN].filter((k) => !found.includes(k));
check("every known cycle still exists (else drop it from KNOWN)", gone.length === 0, gone);

if (failures) {
  console.log(`\n${failures} check(s) FAILED`);
  process.exit(1);
}
console.log("\nall import-cycle checks passed");
