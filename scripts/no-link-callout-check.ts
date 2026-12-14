/**
 * The app's links and images have no browser long-press (src/app/globals.css):
 * no iOS link preview / menu, no image Save-to-Photos callout, no drag-out;
 * links leaving tvlog (target="_blank") and data-allow-callout keep the
 * system menu; selection in text and fields is untouched. Run with
 * `node scripts/no-link-callout-check.ts`.
 */
import fs from "node:fs";

let failures = 0;
function check(name: string, cond: boolean): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}`);
  }
}

const css = fs.readFileSync(new URL("../src/app/globals.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const rule = /a:not\(\[target="_blank"\]\):not\(\[data-allow-callout\]\),\s*img:not\(\[data-allow-callout\]\)\s*\{([^}]*)\}/.exec(css);
check("in-app links and images: a rule exists", !!rule);
check("…-webkit-touch-callout: none", !!rule && /-webkit-touch-callout:\s*none/.test(rule[1]));
check("…-webkit-user-drag: none", !!rule && /-webkit-user-drag:\s*none/.test(rule[1]));
check("…and it doesn't touch selection (note text, inputs keep copy)", !!rule && !/user-select/.test(rule[1]));
check(
  "links that leave tvlog keep the system menu, their images too",
  /a\[target="_blank"\] img,\s*\[data-allow-callout\] img\s*\{\s*-webkit-touch-callout:\s*default;/.test(css),
);
check("no global selection kill on body / html / *", !/(^|\})\s*(html|body|\*)\s*\{[^}]*user-select:\s*none/.test(css));

if (failures) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall no-link-callout checks passed");
