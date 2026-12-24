/**
 * Offline checks for the docs (README.md and docs/**.md): every relative link
 * (and HTML image src / srcset) points at a file that exists, every #anchor names a heading in its target
 * (GitHub's slug rule), every ```mermaid block starts with a diagram type
 * GitHub renders, and no doc prints the owner's DID (read from the default in
 * src/lib/tiers/limits.ts; docs say "the owner's DID"). No network.
 * Run: node scripts/docs-links-check.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

const walk = (d) =>
  fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith(".md") ? [path.join(d, e.name)] : [],
  );
const docs = [path.join(ROOT, "README.md"), ...walk(path.join(ROOT, "docs"))];

// Code spans and fenced blocks don't hold links or headings.
function prose(text) {
  return text.replace(/^```[\s\S]*?^```/gm, "").replace(/`[^`\n]*`/g, "");
}

// GitHub's heading anchors: lower-case, drop punctuation but hyphens and
// underscores, spaces to hyphens, a -1, -2 … suffix on repeats.
function slugs(text) {
  const seen = new Map();
  const out = new Set();
  for (const m of text.replace(/^```[\s\S]*?^```/gm, "").matchAll(/^#{1,6}\s+(.+?)\s*#*\s*$/gm)) {
    const base = m[1]
      .replace(/<[^>]+>/g, "")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, "")
      .replace(/\s/g, "-");
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    out.add(n ? `${base}-${n}` : base);
  }
  return out;
}

const anchorCache = new Map();
const anchorsOf = (file) => {
  if (!anchorCache.has(file)) anchorCache.set(file, slugs(fs.readFileSync(file, "utf8")));
  return anchorCache.get(file);
};

const broken = [];
let links = 0;
for (const file of docs) {
  const text = fs.readFileSync(file, "utf8");
  const hrefs = [
    ...[...prose(text).matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)].map((m) => m[1]),
    // HTML images (a <picture> with light and dark sources).
    ...[...text.replace(/^```[\s\S]*?^```/gm, "").matchAll(/\b(?:src|srcset)="([^"]+)"/g)].map((m) => m[1]),
  ];
  for (const href of hrefs) {
    if (/^(https?:|mailto:)/.test(href)) continue;
    links++;
    const [target, anchor] = href.split("#");
    const resolved = target ? path.resolve(path.dirname(file), decodeURI(target)) : file;
    const where = `${path.relative(ROOT, file)} -> ${href}`;
    if (!fs.existsSync(resolved)) {
      broken.push(`${where} (no such file)`);
      continue;
    }
    if (anchor && resolved.endsWith(".md") && !anchorsOf(resolved).has(decodeURIComponent(anchor))) {
      broken.push(`${where} (no such heading)`);
    }
  }
}
console.log("docs links");
check("found the docs and their links", docs.length >= 10 && links >= 50, { docs: docs.length, links });
check("every relative link and anchor resolves", broken.length === 0, broken);

const TYPES = /^(flowchart|graph|sequenceDiagram|erDiagram|stateDiagram(-v2)?|classDiagram|gantt|pie|journey|timeline|mindmap)\b/;
const badBlocks = [];
let blocks = 0;
for (const file of docs) {
  const text = fs.readFileSync(file, "utf8");
  for (const m of text.matchAll(/^```mermaid\n([\s\S]*?)^```/gm)) {
    blocks++;
    const first = m[1].split("\n").find((l) => l.trim() && !l.trim().startsWith("%%"));
    if (!first || !TYPES.test(first.trim())) badBlocks.push(`${path.relative(ROOT, file)}: ${first}`);
  }
}
check("every mermaid block starts with a diagram type", blocks > 0 && badBlocks.length === 0, badBlocks);

const limits = fs.readFileSync(path.join(ROOT, "src/lib/tiers/limits.ts"), "utf8");
const ownerDid = limits.match(/TVLOG_OWNER_DID["'],\s*["'](did:[a-z]+:[A-Za-z0-9._:%-]+)["']/)?.[1];
check("found the owner DID default in limits.ts", Boolean(ownerDid));
const printing = ownerDid ? docs.filter((f) => fs.readFileSync(f, "utf8").includes(ownerDid)).map((f) => path.relative(ROOT, f)) : [];
check("no doc prints the owner's DID", printing.length === 0, printing);

if (failures) {
  console.log(`\n${failures} check(s) FAILED`);
  process.exit(1);
}
console.log("\nall docs-links checks passed");
