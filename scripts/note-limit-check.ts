/**
 * Offline check for the app's note limit: one exported constant
 * (MAX_NOTE_GRAPHEMES in src/lib/watchEdit.ts, 1000 graphemes) that every
 * editor and write route uses, counted in graphemes (an emoji or a letter
 * with combining marks is one), with the lexicons' 30000-byte cap behind it,
 * and never above what the lexicons allow (at.stim.tv.log#note,
 * at.stim.tv.note#text). Run: node scripts/note-limit-check.ts
 */
import "./app-loader.ts";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const { MAX_NOTE_GRAPHEMES, checkNote, graphemeCount } = await import("../src/lib/watchEdit.ts");

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = (p: string) => fs.readFileSync(path.join(ROOT, p), "utf8");

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

check("the limit is 1000 graphemes", MAX_NOTE_GRAPHEMES === 1000, MAX_NOTE_GRAPHEMES);

const ascii = (n: number) => "x".repeat(n);
check("1000 characters accepted, whole", (() => {
  const r = checkNote(ascii(1000));
  return r.ok && r.value.length === 1000;
})());
const over = checkNote(ascii(1001));
check("1001 refused with the message", !over.ok && over.error === "Notes can be up to 1000 characters.", over);
check("surrounding space is trimmed before counting", checkNote(`  ${ascii(1000)}\n`).ok);

// Graphemes, not UTF-16 units or code points.
const family = "👨‍👩‍👧‍👦"; // 7 code points, 11 UTF-16 units, 25 bytes, one grapheme
const accented = "é"; // e + combining acute
check("a ZWJ family emoji is one grapheme", graphemeCount(family) === 1, graphemeCount(family));
check("a letter with a combining mark is one grapheme", graphemeCount(accented) === 1);
check("1000 family emoji (25000 bytes) accepted", checkNote(family.repeat(1000)).ok);
check("1001 family emoji refused", !checkNote(family.repeat(1001)).ok);
check("1000 accented letters accepted", checkNote(accented.repeat(1000)).ok);
check("mixed 999 + 1 emoji accepted", checkNote(ascii(999) + "🎬").ok);
// The byte cap: 1000 graphemes that are each 40 bytes (a letter with 20
// combining marks) exceed the lexicons' 30000 bytes.
const heavy = "a" + "́".repeat(20);
check("…but not beyond the lexicons' 30000 bytes", graphemeCount(heavy.repeat(1000)) === 1000 && !checkNote(heavy.repeat(1000)).ok);

// Never above what the lexicons allow.
for (const [file, field] of [
  ["lexicons/at.stim.tv.log.json", "note"],
  ["lexicons/at.stim.tv.note.json", "text"],
] as const) {
  const lex = JSON.parse(src(file));
  const prop = lex.defs.main.record.properties[field];
  check(`${file} ${field} allows the limit (${prop.maxGraphemes} graphemes, ${prop.maxLength} bytes)`, prop.maxGraphemes >= MAX_NOTE_GRAPHEMES && prop.maxLength >= 30000);
}

// One constant, used everywhere a note is written or edited.
check("PUT /api/log/note uses the shared check (no limit of its own)", /checkNote\(body\.note\)/.test(src("src/app/api/log/note/route.ts")) && !/MAX_NOTE_GRAPHEMES = /.test(src("src/app/api/log/note/route.ts")));
check("POST /api/log checks the note", /checkNote\(body\.note\)/.test(src("src/app/api/log/route.ts")));
check("PUT /api/log/watch checks the note", /checkNote\(body\.note\)/.test(src("src/app/api/log/watch/route.ts")));
check("the note editors use the shared limit", /const MAX_NOTE = MAX_NOTE_GRAPHEMES;/.test(src("src/components/DiaryNotes.tsx")));
check("the log sheet uses the shared limit", /MAX_NOTE_GRAPHEMES/.test(src("src/components/LogDialog.tsx")) && /checkNote\(noteText\)/.test(src("src/components/LogDialog.tsx")));
check("no other note limit of 300 left in src", !/(MAX_NOTE[A-Z_]*\s*=\s*300\b)|up to 300 characters/.test(
  ["src/lib/watchEdit.ts", "src/app/api/log/note/route.ts", "src/components/DiaryNotes.tsx", "src/components/LogDialog.tsx"].map(src).join("\n"),
));

if (failures) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall note-limit checks passed");
