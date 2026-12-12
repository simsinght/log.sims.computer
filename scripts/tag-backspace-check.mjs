// Offline check for Backspace removing the last tag chip
// (src/lib/tagBackspace.ts): one chip per press, only for a press that began
// with the field empty, never from an auto-repeat (marked or not), with or
// without keyup. Imports the exact pure functions the app uses.
// Run: node scripts/tag-backspace-check.mjs
await import("./app-loader.ts");
const { STREAM_GAP_MS, backspacePressed, backspaceReleased, draftChanged, initialBackspaceState } =
  await import("../src/lib/tagBackspace.ts");

let failed = 0;
function eq(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}: ${JSON.stringify(got)}${ok ? "" : `  want ${JSON.stringify(want)}`}`);
}

// A tiny driver: a field with chips and a draft, fed timed events.
function field(chips, draft = "") {
  let s = initialBackspaceState(draft === "");
  const f = {
    chips: [...chips],
    draft,
    // A delete event at time t (keydown or beforeinput); returns whether a chip went.
    del(t, repeat) {
      const r = backspacePressed(s, { now: t, repeat, draftEmpty: f.draft === "" });
      s = r.state;
      if (r.removeChip) f.chips.pop();
      else if (f.draft) {
        f.draft = f.draft.slice(0, -1);
        s = draftChanged(s, f.draft, t + 2);
      }
      return r.removeChip;
    },
    up() {
      s = backspaceReleased(s);
    },
    type(text, t) {
      f.draft += text;
      s = draftChanged(s, f.draft, t);
    },
  };
  return f;
}

// Desktop: keydown with `repeat`, and keyup.
{
  const f = field(["a", "b", "c"]);
  f.del(1000); f.up();
  eq("one press on an empty field removes the last chip", f.chips, ["a", "b"]);
  f.del(1100); f.up(); f.del(1200); f.up();
  eq("quick separate presses (with keyup) remove one chip each", f.chips, []);
}
{
  const f = field(["a", "b", "c"]);
  f.del(1000);
  for (let t = 1500; t < 3000; t += 33) f.del(t, true);
  f.up();
  eq("holding Backspace on an empty field removes one chip only", f.chips, ["a", "b"]);
}
{
  const f = field(["a", "b"], "");
  f.type("abc", 500);
  f.del(1000);
  for (let t = 1500; t < 4000; t += 33) f.del(t, true);
  f.up();
  eq("holding Backspace through a draft (repeat marked) leaves the chips", [f.chips, f.draft], [["a", "b"], ""]);
  f.del(5000); f.up();
  eq("…then a fresh press removes one", f.chips, ["a"]);
}

// iOS-like: deletes with no `repeat` mark and no keyup; repeats ~100 ms apart
// after a ~500 ms delay.
{
  const f = field(["a", "b"], "");
  f.type("abc", 500);
  f.del(1000);
  for (let t = 1500; t < 4000; t += 100) f.del(t);
  eq("held software Backspace through a draft (no repeat flag, no keyup) leaves the chips", [f.chips, f.draft], [["a", "b"], ""]);
  f.del(4000 + 100 + STREAM_GAP_MS);
  eq("…a new tap after the gap removes one chip", f.chips, ["a"]);
  f.del(4000 + 200 + STREAM_GAP_MS);
  eq("…a tap within the gap counts as the same press (no second chip)", f.chips, ["a"]);
}
{
  const f = field(["a", "b", "c"]);
  f.del(1000);
  for (let t = 1500; t < 4000; t += 100) f.del(t);
  eq("held software Backspace on an empty field removes one chip only", f.chips, ["a", "b"]);
}
{
  const f = field(["a"], "x");
  f.del(1000); // erases "x"
  f.del(1300); // same stream: the field was not empty when it began
  eq("a press that emptied the draft never takes a chip, even a beat later", [f.chips, f.draft], [["a"], ""]);
}
{
  const f = field([], "");
  eq("no chips: nothing to remove", f.del(1000), true);
  eq("…and the list stays empty", f.chips, []);
}
{
  // keydown then beforeinput for the same press (1 ms apart): one chip at most.
  const f = field(["a", "b"]);
  f.del(1000); f.del(1001);
  eq("keydown + beforeinput of one press remove one chip", f.chips, ["a"]);
}

if (failed) {
  console.log(`\n${failed} failed`);
  process.exit(1);
}
console.log("\nall passed");
