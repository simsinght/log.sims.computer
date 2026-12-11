// Offline check for the date wheels' hour column (src/lib/wheelHour.ts):
// the hours a day has (DST days of 23 and 25), the strip of days the column
// scrolls through and how it wraps across midnight, month and year ends and
// leap days, the "never in the future" clamp, and what a pick writes
// (watchDate.toWatchWhen + watchEdit.parseNewWhen). Imports the exact pure
// functions the app uses. Run: node scripts/wheel-hour-check.mjs
process.env.TZ = "America/Los_Angeles";
await import("./app-loader.ts");

const {
  addDays,
  clampPick,
  floorHour,
  hourLabel,
  hourRowIndex,
  hourWindow,
  hoursOfDay,
  pickHourRow,
  timeLabel,
} = await import("../src/lib/wheelHour.ts");
const { toWatchWhen } = await import("../src/lib/watchDate.ts");
const { parseNewWhen } = await import("../src/lib/watchEdit.ts");

let failed = 0;
function eq(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}: ${JSON.stringify(got)}${ok ? "" : `  want ${JSON.stringify(want)}`}`);
}

const FAR_FUTURE = new Date(2100, 0, 1);
const EARLIEST = new Date(1950, 0, 1);
const labels = (rows) => rows.map((r) => (r.at ? hourLabel(r.at, "en-US") : `– ${r.day.getMonth() + 1}/${r.day.getDate()}`));
const local = (d) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;

// --- the hours of a day ----------------------------------------------------
eq("ordinary day has 24 hours", hoursOfDay(new Date(2024, 8, 8), FAR_FUTURE).length, 24);
const spring = hoursOfDay(new Date(2024, 2, 10), FAR_FUTURE);
eq("spring-forward day (Mar 10 2024) has 23", spring.length, 23);
eq("…and no 2 AM", spring.slice(0, 4).map((d) => hourLabel(d, "en-US")), ["12 AM", "1 AM", "3 AM", "4 AM"]);
const fall = hoursOfDay(new Date(2024, 10, 3), FAR_FUTURE);
eq("fall-back day (Nov 3 2024) has 25", fall.length, 25);
eq("…with 1 AM twice, an hour apart", [fall.slice(0, 4).map((d) => hourLabel(d, "en-US")), fall[2] - fall[1]], [["12 AM", "1 AM", "1 AM", "2 AM"], 3600000]);
const now = new Date(2026, 11, 11, 15, 20);
eq("today stops at the current hour", labels(hourWindow(now, now, 0, EARLIEST)).slice(-2), ["2 PM", "3 PM"]);
eq("today has 16 hours by 3:20 PM", hoursOfDay(now, now).length, 16);

// --- the strip and its wrap ------------------------------------------------
const sep8 = new Date(2024, 8, 8, 12);
const strip = hourWindow(sep8, FAR_FUTURE, 2, EARLIEST);
eq("strip: 5 days of a – row and 24 hours", strip.length, 5 * 25);
const elevenPm = strip.findIndex((r) => r.at && r.at.getTime() === new Date(2024, 8, 8, 23).getTime());
eq("after 11 PM: the next day's – row, then its 12 AM", labels(strip.slice(elevenPm, elevenPm + 3)), ["11 PM", "– 9/9", "12 AM"]);
const nextMidnight = pickHourRow(strip[elevenPm + 2], sep8);
eq("scrolling on past 11 PM picks 12 AM the next day", [local(nextMidnight.date), nextMidnight.timed], ["2024-9-9 0:00", true]);
const dash = strip.findIndex((r) => !r.at && r.day.getDate() === 8);
const prevEleven = pickHourRow(strip[dash - 1], sep8);
eq("scrolling back past 12 AM picks 11 PM the day before", [local(prevEleven.date), prevEleven.timed], ["2024-9-7 23:00", true]);
const dashPick = pickHourRow(strip[elevenPm + 1], sep8);
eq("a – row is its day with no time (time of day kept, not written)", [local(dashPick.date), dashPick.timed], ["2024-9-9 12:00", false]);

function wrapForward(y, m, d) {
  const rows = hourWindow(new Date(y, m, d), FAR_FUTURE, 1, EARLIEST);
  const i = rows.findIndex((r) => r.at && r.at.getTime() === new Date(y, m, d, 23).getTime());
  return local(pickHourRow(rows[i + 2], new Date(y, m, d)).date);
}
function wrapBack(y, m, d) {
  const rows = hourWindow(new Date(y, m, d), FAR_FUTURE, 1, EARLIEST);
  const i = rows.findIndex((r) => !r.at && r.day.getTime() === new Date(y, m, d).getTime());
  return local(pickHourRow(rows[i - 1], new Date(y, m, d)).date);
}
eq("month end: Sep 30 11 PM -> Oct 1 12 AM", wrapForward(2024, 8, 30), "2024-10-1 0:00");
eq("month end back: Oct 1 -> Sep 30 11 PM", wrapBack(2024, 9, 1), "2024-9-30 23:00");
eq("year end: Dec 31 2024 -> Jan 1 2025", wrapForward(2024, 11, 31), "2025-1-1 0:00");
eq("year end back: Jan 1 2025 -> Dec 31 2024 11 PM", wrapBack(2025, 0, 1), "2024-12-31 23:00");
eq("leap year: Feb 28 2024 -> Feb 29", wrapForward(2024, 1, 28), "2024-2-29 0:00");
eq("leap year: Feb 29 2024 -> Mar 1", wrapForward(2024, 1, 29), "2024-3-1 0:00");
eq("no leap day: Feb 28 2023 -> Mar 1", wrapForward(2023, 1, 28), "2023-3-1 0:00");
eq("leap year back: Mar 1 2024 -> Feb 29 11 PM", wrapBack(2024, 2, 1), "2024-2-29 23:00");
eq("DST spring: Mar 10 2024 11 PM -> Mar 11", wrapForward(2024, 2, 10), "2024-3-11 0:00");
eq("DST fall back: Nov 4 2024 -> Nov 3 11 PM", wrapBack(2024, 10, 4), "2024-11-3 23:00");
eq("addDays across a month", local(addDays(new Date(2024, 0, 31, 15), 1)), "2024-2-1 0:00");

eq("strip never goes past today", labels(hourWindow(now, now, 2, EARLIEST)).filter((l) => l.startsWith("–")), ["– 12/9", "– 12/10", "– 12/11"]);
eq("strip never goes before the wheel's first day", labels(hourWindow(new Date(1950, 0, 1), FAR_FUTURE, 2, EARLIEST)).filter((l) => l.startsWith("–")), ["– 1/1", "– 1/2", "– 1/3"]);

// --- which row shows a value -----------------------------------------------
const rowsSep8 = hourWindow(sep8, FAR_FUTURE, 1, EARLIEST);
const at = (i) => (rowsSep8[i].at ? local(rowsSep8[i].at) : `– ${local(rowsSep8[i].day)}`);
eq("no time chosen: the day's – row", at(hourRowIndex(rowsSep8, new Date(2024, 8, 8, 12), false)), "– 2024-9-8 0:00");
eq("9:41 PM shows 9 PM (rounded down)", at(hourRowIndex(rowsSep8, new Date(2024, 8, 8, 21, 41), true)), "2024-9-8 21:00");
eq("12:05 AM shows 12 AM, not the – row", at(hourRowIndex(rowsSep8, new Date(2024, 8, 8, 0, 5), true)), "2024-9-8 0:00");
eq("a day outside the strip: -1", hourRowIndex(rowsSep8, new Date(2024, 8, 20), false), -1);
const fallRows = hourWindow(new Date(2024, 10, 3), FAR_FUTURE, 0, EARLIEST);
const secondOneThirty = new Date(Date.UTC(2024, 10, 3, 9, 30)); // 1:30 AM PST (after fall-back)
eq("fall-back: the second 1:30 AM shows the second 1 AM", hourRowIndex(fallRows, secondOneThirty, true), 3);
eq("floorHour keeps the real instant on fall-back", floorHour(secondOneThirty).toISOString(), "2024-11-03T09:00:00.000Z");

// --- never in the future -----------------------------------------------------
eq("timed, later today -> the current hour", local(clampPick(new Date(2026, 11, 11, 21), true, now)), "2026-12-11 15:00");
eq("timed, earlier this hour: unchanged (an untouched Now log)", local(clampPick(new Date(2026, 11, 11, 15, 10), true, now)), "2026-12-11 15:10");
eq("timed, tomorrow -> the current hour", local(clampPick(new Date(2026, 11, 12, 9), true, now)), "2026-12-11 15:00");
eq("no time, tomorrow -> today (time of day kept)", local(clampPick(new Date(2026, 11, 12, 12), false, now)), "2026-12-11 12:00");
eq("no time, today noon after now: kept (only the day is written)", local(clampPick(new Date(2026, 11, 11, 18), false, now)), "2026-12-11 18:00");
eq("past: unchanged", local(clampPick(new Date(2024, 8, 8, 21), true, now)), "2024-9-8 21:00");

// --- what gets written ---------------------------------------------------------
const nine = pickHourRow(strip[strip.findIndex((r) => r.at && r.at.getHours() === 21 && r.day.getDate() === 8)], sep8);
eq("an hour: watchedAt at that local hour, no precision", toWatchWhen(nine.date, nine.timed ? "exact" : "day"), { watchedAt: "2024-09-09T04:00:00.000Z" });
eq("…as the log route takes it", parseNewWhen("2024-09-09T04:00:00.000Z", undefined), { ok: true, value: { watchedAt: "2024-09-09T04:00:00.000Z" } });
eq("no hour: the day's start with precision day (as before)", toWatchWhen(dashPick.date, dashPick.timed ? "exact" : "day"), { watchedAt: "2024-09-09T07:00:00.000Z", watchedAtPrecision: "day" });
eq("hour on a fall-back day (second 1 AM)", toWatchWhen(fall[2], "exact"), { watchedAt: "2024-11-03T09:00:00.000Z" });

// --- labels ---------------------------------------------------------------------
eq("en-US hours", [0, 9, 12, 21].map((h) => hourLabel(new Date(2024, 8, 8, h), "en-US")), ["12 AM", "9 AM", "12 PM", "9 PM"]);
eq("en-GB hours (24h)", [0, 9, 21].map((h) => hourLabel(new Date(2024, 8, 8, h), "en-GB")), ["00:00", "09:00", "21:00"]);
eq("date line time: whole hour", timeLabel(new Date(2024, 8, 8, 21), "en-US"), "9 PM");
eq("date line time: an existing log's minutes", timeLabel(new Date(2024, 8, 8, 21, 41), "en-US"), "9:41 PM");
eq("date line time: 24h with minutes", timeLabel(new Date(2024, 8, 8, 21, 41), "en-GB"), "21:41");

if (failed) {
  console.log(`\n${failed} failed`);
  process.exit(1);
}
console.log("\nall passed");
