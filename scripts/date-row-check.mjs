// Offline check for the log sheet's Date row value (src/lib/dateRowLabel.ts):
// "Now", and each precision in a few words, relative to today where that
// reads better. Imports the exact pure function the app uses.
// Run: node scripts/date-row-check.mjs
process.env.TZ = "America/Los_Angeles";
await import("./app-loader.ts");

const { dateRowLabel } = await import("../src/lib/dateRowLabel.ts");

let failed = 0;
function eq(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}: ${JSON.stringify(got)}${ok ? "" : `  want ${JSON.stringify(want)}`}`);
}

const today = new Date(2026, 11, 11, 15, 20); // Fri Dec 11 2026, 3:20 PM
const at = (date, precision, undated) => dateRowLabel({ date, precision, undated }, today, "en-US");

eq("a new log: Now", dateRowLabel({ now: true }, today, "en-US"), "Now");
eq("day, today", at(new Date(2026, 11, 11, 12), "day"), "Today");
eq("day, yesterday", at(new Date(2026, 11, 10, 12), "day"), "Yesterday");
eq("day, yesterday across a year", dateRowLabel({ date: new Date(2026, 11, 31, 12), precision: "day" }, new Date(2027, 0, 1, 9), "en-US"), "Yesterday");
eq("day, this year", at(new Date(2026, 11, 8, 12), "day"), "Tue, Dec 8");
eq("day, another year", at(new Date(2024, 8, 8, 12), "day"), "Sun, Sep 8, 2024");
eq("time, today", at(new Date(2026, 11, 11, 9), "exact"), "Today · 9 AM");
eq("time, another year", at(new Date(2024, 8, 8, 21), "exact"), "Sun, Sep 8, 2024 · 9 PM");
eq("time with minutes (an edited Now log)", at(new Date(2026, 11, 8, 21, 41), "exact"), "Tue, Dec 8 · 9:41 PM");
eq("time, 24h locale", dateRowLabel({ date: new Date(2026, 11, 8, 21), precision: "exact" }, today, "en-GB"), "Tue, Dec 8 · 21:00");
eq("month", at(new Date(2026, 11, 1), "month"), "December 2026");
eq("month, another year", at(new Date(2019, 2, 1), "month"), "March 2019");
eq("year", at(new Date(2019, 0, 1), "year"), "2019");
eq("year, Unknown row", at(new Date(2026, 0, 1), "year", true), "Unknown");
eq("undated only counts at Year", at(new Date(2026, 11, 8, 12), "day", true), "Tue, Dec 8");

if (failed) {
  console.log(`\n${failed} failed`);
  process.exit(1);
}
console.log("\nall passed");
