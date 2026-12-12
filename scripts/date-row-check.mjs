// Offline check for the log sheet's Date row value (src/lib/dateRowLabel.ts):
// each precision spelled out (never "Now"), and the short form without the
// weekday. Imports the exact pure function the app uses.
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

const us = { locale: "en-US" };
const at = (date, precision, undated, opts = us) => dateRowLabel({ date, precision, undated }, opts);

eq("a new log: the moment, spelled out", at(new Date(2026, 11, 11, 17, 49), "exact"), "Fri, Dec 11, 2026 · 5:49 PM");
eq("time on the hour", at(new Date(2024, 8, 8, 21), "exact"), "Sun, Sep 8, 2024 · 9 PM");
eq("time, 24h locale", at(new Date(2026, 11, 8, 21, 41), "exact", false, { locale: "en-GB" }), "Tue, Dec 8, 2026 · 21:41");
eq("day", at(new Date(2026, 11, 11, 12), "day"), "Fri, Dec 11, 2026");
eq("day, another year", at(new Date(2024, 8, 8, 12), "day"), "Sun, Sep 8, 2024");
eq("month", at(new Date(2026, 11, 1), "month"), "December 2026");
eq("year", at(new Date(2026, 0, 1), "year"), "2026");
eq("year, Unknown row", at(new Date(2026, 0, 1), "year", true), "Unknown");
eq("undated only counts at Year", at(new Date(2026, 11, 8, 12), "day", true), "Tue, Dec 8, 2026");
eq("short form drops the weekday, keeps the year (time)", at(new Date(2026, 11, 11, 17, 49), "exact", false, { weekday: false, locale: "en-US" }), "Dec 11, 2026 · 5:49 PM");
eq("short form (day)", at(new Date(2024, 8, 8, 12), "day", false, { weekday: false, locale: "en-US" }), "Sep 8, 2024");
eq("never the word Now", [at(new Date(), "exact"), at(new Date(), "day")].some((l) => /now/i.test(l)), false);

if (failed) {
  console.log(`\n${failed} failed`);
  process.exit(1);
}
console.log("\nall passed");
