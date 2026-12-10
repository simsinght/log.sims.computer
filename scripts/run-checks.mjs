/**
 * `npm test`: the typecheck, then every scripts/*-check.{ts,mjs} with node,
 * one after another. A failure doesn't stop the rest; a summary comes at the
 * end and the exit code is non-zero if anything failed. Each check runs
 * offline and needs no secrets or local state (CI runs them in a clean
 * environment). Pass names to run a subset: `npm test -- hosts identity`.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const only = process.argv.slice(2);
const checks = fs
  .readdirSync(path.join(ROOT, "scripts"))
  .filter((f) => /-check\.(ts|mjs)$/.test(f))
  .filter((f) => !only.length || only.some((o) => f.startsWith(`${o}-check.`)))
  .sort();

const steps = [];
if (!only.length) {
  steps.push({ name: "typecheck", cmd: process.execPath, args: [path.join("node_modules", "typescript", "bin", "tsc"), "--noEmit"] });
}
for (const f of checks) {
  steps.push({ name: f, cmd: process.execPath, args: ["--no-warnings", path.join("scripts", f)] });
}

const results = [];
for (const step of steps) {
  const t0 = Date.now();
  process.stdout.write(`\n=== ${step.name}\n`);
  const r = spawnSync(step.cmd, step.args, { cwd: ROOT, stdio: "inherit", env: process.env });
  if (r.error) console.log(`  could not start: ${r.error.message}`);
  const ok = r.status === 0 && !r.signal;
  results.push({ name: step.name, ok, ms: Date.now() - t0, code: r.status ?? r.signal });
}

const failed = results.filter((r) => !r.ok);
console.log("\n=== summary");
for (const r of results) {
  console.log(`  ${r.ok ? "pass" : "FAIL"}  ${r.name}  (${(r.ms / 1000).toFixed(1)} s)${r.ok ? "" : `  exit ${r.code}`}`);
}
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
