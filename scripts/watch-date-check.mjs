// Offline check for coarse log dates (at.stim.tv.log#watchedAtPrecision):
// the record helpers and stamp formatting in src/lib/watchDate.ts, and how
// /history groups and stamps coarse logs (src/lib/timeBuckets.ts). Imports
// the exact pure functions the app uses. Run: node scripts/watch-date-check.mjs
import {
  airDateNoon,
  coarsePeriod,
  formatCoarse,
  earlierWhen,
  formatWatchWhen,
  isTimed,
  localDateKey,
  periodStart,
  readPrecision,
  toWatchWhen,
  withPrecision,
} from "../src/lib/watchDate.ts";
import { UNDATED_LABEL, groupByTimeBucket } from "../src/lib/timeBuckets.ts";

// Everything local is in the viewer's zone: pin one.
process.env.TZ = "America/Los_Angeles";

let failed = 0;
function eq(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}: ${JSON.stringify(got)}${ok ? "" : `  want ${JSON.stringify(want)}`}`);
}

// --- writing: the period's local start, as a UTC ISO instant ------------
const picked = new Date(2019, 2, 5, 21, 40); // Mar 5 2019, 9:40 PM local
eq("write exact", toWatchWhen(picked, "exact"), { watchedAt: "2019-03-06T05:40:00.000Z" });
eq("write day", toWatchWhen(picked, "day"), { watchedAt: "2019-03-05T08:00:00.000Z", watchedAtPrecision: "day" });
eq("write month", toWatchWhen(picked, "month"), { watchedAt: "2019-03-01T08:00:00.000Z", watchedAtPrecision: "month" });
eq("write year", toWatchWhen(picked, "year"), { watchedAt: "2019-01-01T08:00:00.000Z", watchedAtPrecision: "year" });
eq("periodStart across DST (Nov 3 2024)", periodStart(new Date(2024, 10, 3, 23), "day").toISOString(), "2024-11-03T07:00:00.000Z");

// --- reading -------------------------------------------------------------
eq("read: known values", ["year", "month", "day"].map((p) => readPrecision(p, "2019-01-01T08:00:00Z")), ["year", "month", "day"]);
eq("read: unknown value -> exact", readPrecision("decade", "2019-01-01T08:00:00Z"), undefined);
eq("read: not a string -> exact", readPrecision(3, "2019-01-01T08:00:00Z"), undefined);
eq("read: no watchedAt -> undated (no precision)", readPrecision("year", undefined), undefined);
eq("read: unparseable watchedAt -> undated", readPrecision("year", "nope"), undefined);
eq("withPrecision: exact has no key", withPrecision({ watchedAt: "2019-01-01T08:00:00Z" }), {});
eq("withPrecision: coarse", withPrecision({ watchedAt: "2019-01-01T08:00:00Z", watchedAtPrecision: "month" }), { watchedAtPrecision: "month" });
eq("isTimed", [
  isTimed({ watchedAt: "2019-01-01T08:00:00Z" }),
  isTimed({ watchedAt: "2019-01-01T08:00:00Z", watchedAtPrecision: "day" }),
  isTimed({ watchedAt: "2019-01-01T08:00:00Z", watchedAtPrecision: "month" }),
  isTimed({ watchedAt: "2019-01-01T08:00:00Z", watchedAtPrecision: "year" }),
  isTimed({ watchedAt: "" }),
], [true, true, false, false, false]);
const und = { watchedAt: "" };
const yr = { watchedAt: "2019-01-01T08:00:00.000Z", watchedAtPrecision: "year" };
const ex = { watchedAt: "2018-06-01T20:00:00.000Z" };
eq("earlierWhen: undated earliest", [earlierWhen(yr, und) === und, earlierWhen(und, yr) === und], [true, true]);
eq("earlierWhen: by watchedAt", [earlierWhen(yr, ex) === ex, earlierWhen(ex, yr) === ex], [true, true]);

// --- the one stamp helper --------------------------------------------------
const exactFmt = (d) => `exact ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
eq("stamp: year", formatWatchWhen(yr, exactFmt), "2019");
eq("stamp: month", formatWatchWhen({ watchedAt: "2019-03-01T08:00:00.000Z", watchedAtPrecision: "month" }, exactFmt), "Mar 2019");
eq("stamp: day (default date, no time)", formatWatchWhen({ watchedAt: "2019-03-05T08:00:00.000Z", watchedAtPrecision: "day" }, exactFmt), "Mar 5, 2019");
eq("stamp: day (caller's date style)", formatWatchWhen({ watchedAt: "2019-03-05T08:00:00.000Z", watchedAtPrecision: "day" }, exactFmt, () => "D"), "D");
eq("stamp: exact uses the caller's", formatWatchWhen({ watchedAt: "2019-03-06T05:40:00.000Z" }, exactFmt), "exact 21:40");
eq("stamp: undated", formatWatchWhen(und, exactFmt), "");

// --- /history grouping -----------------------------------------------------
// "now" = Sun Dec 6 2026, 1 PM local. Daily window: Nov 30 - Dec 6; monthly:
// November back to July; range "Jun – Jan"; then years.
const NOW = new Date(2026, 11, 6, 13);
const iso = (y, m, d = 1, h = 0) => new Date(y, m, d, h).toISOString();
const rows = [
  { id: "exact-today", watchedAt: iso(2026, 11, 6, 9) },
  { id: "day-today", watchedAt: iso(2026, 11, 6), watchedAtPrecision: "day" },
  { id: "month-dec26", watchedAt: iso(2026, 11, 1), watchedAtPrecision: "month" },
  { id: "exact-nov26", watchedAt: iso(2026, 10, 12, 20) },
  { id: "month-nov26", watchedAt: iso(2026, 10, 1), watchedAtPrecision: "month" },
  { id: "exact-mar26", watchedAt: iso(2026, 2, 3, 20) },
  { id: "month-mar26", watchedAt: iso(2026, 2, 1), watchedAtPrecision: "month" },
  { id: "year-2026", watchedAt: iso(2026, 0, 1), watchedAtPrecision: "year" },
  { id: "exact-2019", watchedAt: iso(2019, 4, 2, 20) },
  { id: "month-2019", watchedAt: iso(2019, 2, 1), watchedAtPrecision: "month" },
  { id: "year-2019", watchedAt: iso(2019, 0, 1), watchedAtPrecision: "year" },
  { id: "undated", watchedAt: "" },
];
const groups = groupByTimeBucket(rows, (r) => r, NOW, UNDATED_LABEL);
const shape = groups.map((g) => `${g.bucket.label}: ${g.rows.map((r) => `${r.item.id}[${r.stamp}]`).join(" ")}`);
eq("groups: headings and stamps", shape, [
  "Today: exact-today[9:00 AM] day-today[Dec 6]",
  // A month-precision log of the current month: under "December", after its days.
  "December: month-dec26[Dec 2026]",
  "November: exact-nov26[Nov 12] month-nov26[Nov 2026]",
  "Jun – Jan: exact-mar26[Mar 3] month-mar26[Mar 2026]",
  // A year-precision log of a year with finer headings: its own "2026", last.
  "2026: year-2026[2026]",
  "2019: exact-2019[May 2, 2019] month-2019[Mar 2019] year-2019[2019]",
  "Date unknown: undated[]",
]);
// Never under "Today": a month-precision log on the 1st when today is the 1st.
{
  const first = new Date(2026, 11, 1, 10);
  const g = groupByTimeBucket([{ watchedAt: iso(2026, 11, 1), watchedAtPrecision: "month" }], (r) => r, first);
  eq("groups: month precision never under a day heading", g.map((x) => [x.bucket.kind, x.bucket.label, x.rows[0].stamp]), [["month", "December", "Dec 2026"]]);
  const y = groupByTimeBucket([{ watchedAt: iso(2027, 0, 1), watchedAtPrecision: "year" }], (r) => r, new Date(2027, 0, 1, 10));
  eq("groups: year precision on Jan 1 -> the year, not Today", y.map((x) => [x.bucket.kind, x.bucket.label, x.rows[0].stamp]), [["year", "2027", "2027"]]);
}
// Plain strings still work (dateOf returning watchedAt only).
eq("groups: string dateOf unchanged", groupByTimeBucket([{ a: iso(2026, 11, 6, 9) }], (r) => r.a, NOW).map((g) => g.bucket.label), ["Today"]);

// --- air dates: the date pickers' "Air date" (log sheet and rating sheet) ---
{
  const evening = new Date(2026, 11, 23, 20); // Dec 23 2026, 8 PM Pacific = Dec 24 UTC
  const noonOf = (raw, now = evening) => {
    const d = airDateNoon(raw, now);
    return d && [localDateKey(d), d.getHours()];
  };
  eq("air: a past day -> its local noon", noonOf("2019-03-05"), ["2019-03-05", 12]);
  eq("air: today (local) -> accepted", noonOf("2026-12-23"), ["2026-12-23", 12]);
  eq("air: tomorrow local (today in UTC) -> null", noonOf("2026-12-24"), null);
  eq("air: Feb 30 doesn't roll over -> null", noonOf("2025-02-30"), null);
  eq("air: month 13 -> null", noonOf("2025-13-01"), null);
  eq("air: Feb 29 of a leap year", noonOf("2024-02-29"), ["2024-02-29", 12]);
  eq("air: malformed / missing -> null", [airDateNoon("2019-3-5", evening), airDateNoon("", evening), airDateNoon(null, evening), airDateNoon(undefined, evening)], [null, null, null, null]);
  eq("localDateKey: the local day, not UTC's", localDateKey(evening), "2026-12-23");
}

// --- coarse periods read without a timezone (the note page) -------------
{
  // Each zone's Jan 1 / Mar 1 00:00 as the instant the app writes.
  const starts = {
    "Pacific/Kiritimati (+14)": ["2018-12-31T10:00:00.000Z", "2019-02-28T10:00:00.000Z"],
    "Asia/Tokyo (+9)": ["2018-12-31T15:00:00.000Z", "2019-02-28T15:00:00.000Z"],
    "UTC": ["2019-01-01T00:00:00.000Z", "2019-03-01T00:00:00.000Z"],
    "America/Los_Angeles (-8)": ["2019-01-01T08:00:00.000Z", "2019-03-01T08:00:00.000Z"],
    "Pacific/Honolulu (-10)": ["2019-01-01T10:00:00.000Z", "2019-03-01T10:00:00.000Z"],
    "Etc/GMT+12 (-12)": ["2019-01-01T12:00:00.000Z", "2019-03-01T12:00:00.000Z"],
  };
  for (const [zone, [jan1, mar1]] of Object.entries(starts)) {
    eq(`coarse: year logged in ${zone}`, formatCoarse(jan1, "year"), "2019");
    eq(`coarse: month logged in ${zone}`, [formatCoarse(mar1, "month"), formatCoarse(mar1, "month", "long")], ["Mar 2019", "March 2019"]);
  }
  eq("coarse: period parts", coarsePeriod("2018-12-31T15:00:00.000Z"), { year: 2019, month: 1 });
  eq("coarse: unparseable -> empty", [coarsePeriod("nope"), formatCoarse("", "year")], [null, ""]);
  // Same zone as the logger (TZ above is Los Angeles): the local reading agrees.
  const la = toWatchWhen(new Date(2019, 2, 17, 23, 30), "month");
  eq("coarse: matches formatWatchWhen in the logger's zone", formatCoarse(la.watchedAt, "month"), formatWatchWhen(la, String));
}

console.log(failed ? `\n${failed} FAILED` : "\nall passed");
process.exit(failed ? 1 : 0);
