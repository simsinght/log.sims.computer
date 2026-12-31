/**
 * Offline checks for the show page's "Finished" dates (src/lib/seasonFinish.ts)
 * and their History-style stamp (src/lib/timeBuckets.ts historyDate): which
 * log's date is a season's and a show's finish, at what precision, and when
 * there is none. No network, no accounts. Run: node scripts/season-finish-check.ts
 */
import { seasonFinishes, showHasEnded, periodEndMs } from "../src/lib/seasonFinish.ts";
import { historyDate } from "../src/lib/timeBuckets.ts";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

// Stamps are in the viewer's zone: pin one for the check.
process.env.TZ = "America/Los_Angeles";
type W = { season: number; episode: number; watchedAt: string; watchedAtPrecision?: "day" | "month" | "year" };

const day = (d: string) => new Date(`${d}T20:00:00Z`).toISOString();
// Episodes 1..n of `season`, a day apart from `start`.
function run(season: number, n: number, start: string): W[] {
  const t0 = Date.parse(`${start}T20:00:00Z`);
  return Array.from({ length: n }, (_, i) => ({ season, episode: i + 1, watchedAt: new Date(t0 + i * 86_400_000).toISOString() }));
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// A whole show, every episode exact.
{
  const ws = [...run(1, 10, "2021-10-01"), ...run(2, 12, "2021-10-11"), ...run(0, 2, "2022-01-01")];
  const f = seasonFinishes(ws, { 0: 2, 1: 10, 2: 12 });
  check("season 1 finishes at its last first watch", same(f.seasons[1], { watchedAt: day("2021-10-10") }), f.seasons[1]);
  check("season 2 finishes at its last first watch", same(f.seasons[2], { watchedAt: day("2021-10-22") }), f.seasons[2]);
  check("specials get their own finish", same(f.seasons[0], { watchedAt: day("2022-01-02") }), f.seasons[0]);
  check("the show's finish ignores specials", same(f.show, { watchedAt: day("2021-10-22") }), f.show);
}

// Out of order: the latest first watch, not the last episode's.
{
  const ws = run(1, 3, "2021-01-01");
  ws[1].watchedAt = day("2021-02-01");
  const f = seasonFinishes(ws, { 1: 3 });
  check("latest first watch wins over the last episode", same(f.seasons[1], { watchedAt: day("2021-02-01") }), f.seasons[1]);
}

// A rewatch never moves the finish.
{
  const ws = [...run(1, 3, "2021-01-01"), { season: 1, episode: 3, watchedAt: day("2024-05-05") }];
  const f = seasonFinishes(ws, { 1: 3 });
  check("rewatch ignored", same(f.seasons[1], { watchedAt: day("2021-01-03") }), f.seasons[1]);
  check("rewatch ignored for the show", same(f.show, { watchedAt: day("2021-01-03") }), f.show);
}

// Incomplete or unknown: no date rather than a guess.
{
  const f = seasonFinishes(run(1, 9, "2021-01-01"), { 1: 10 });
  check("a missing episode: no season date", f.seasons[1] === undefined, f.seasons[1]);
  check("a missing episode: no show date", f.show === null, f.show);
  const undated = run(1, 3, "2021-01-01");
  undated[0].watchedAt = "";
  const g = seasonFinishes(undated, { 1: 3 });
  check("an undated first watch: no season date", g.seasons[1] === undefined, g.seasons[1]);
  // Undated first, then a dated rewatch: the first watch is still undated.
  const h = seasonFinishes([...undated, { season: 1, episode: 1, watchedAt: day("2022-01-01") }], { 1: 3 });
  check("undated first watch + dated rewatch: still no date", h.seasons[1] === undefined, h.seasons[1]);
  const k = seasonFinishes([...run(1, 2, "2021-01-01"), ...run(2, 1, "2021-02-01")], { 1: 2, 2: 2 });
  check("one season done, the next not: season date only", same(k.seasons[1], { watchedAt: day("2021-01-02") }) && k.show === null, k);
  check("nothing aired: nothing", seasonFinishes(run(1, 2, "2021-01-01"), { 1: 0 }).show === null);
  check("episodes beyond the aired count don't matter", same(seasonFinishes(run(1, 3, "2021-01-01"), { 1: 2 }).seasons[1], { watchedAt: day("2021-01-02") }));
}

// Coarse dates: compared by their period's end, shown at their precision.
{
  // Logger in Los Angeles: a month's / year's start is local midnight.
  const march = new Date(2019, 2, 1).toISOString();
  const y2019 = new Date(2019, 0, 1).toISOString();
  const ws: W[] = [
    { season: 1, episode: 1, watchedAt: y2019, watchedAtPrecision: "year" },
    { season: 1, episode: 2, watchedAt: new Date(2019, 2, 5, 21).toISOString() },
  ];
  const f = seasonFinishes(ws, { 1: 2 });
  check("a year-only episode: the season finishes in that year", same(f.seasons[1], { watchedAt: y2019, watchedAtPrecision: "year" }), f.seasons[1]);
  check("  stamped as the year", historyDate(f.seasons[1], new Date(2026, 11, 30)) === "2019");
  const g = seasonFinishes(
    [
      { season: 1, episode: 1, watchedAt: march, watchedAtPrecision: "month" },
      { season: 1, episode: 2, watchedAt: new Date(2019, 3, 2, 21).toISOString() },
    ],
    { 1: 2 },
  );
  check("a month-only episode before an exact one: the exact one", same(g.seasons[1], { watchedAt: new Date(2019, 3, 2, 21).toISOString() }), g.seasons[1]);
  const h = seasonFinishes(
    [
      { season: 1, episode: 1, watchedAt: new Date(2019, 2, 3, 21).toISOString() },
      { season: 1, episode: 2, watchedAt: march, watchedAtPrecision: "month" },
    ],
    { 1: 2 },
  );
  check("an exact one inside a month-only one's month: the month", same(h.seasons[1], { watchedAt: march, watchedAtPrecision: "month" }), h.seasons[1]);
  check("  stamped as the month", historyDate(h.seasons[1], new Date(2026, 11, 30)) === "Mar 2019", historyDate(h.seasons[1], new Date(2026, 11, 30)));
  const d = new Date(2019, 2, 5).toISOString();
  const i = seasonFinishes(
    [
      { season: 1, episode: 1, watchedAt: new Date(2019, 2, 5, 9).toISOString() },
      { season: 1, episode: 2, watchedAt: d, watchedAtPrecision: "day" },
    ],
    { 1: 2 },
  );
  check("a day-only one ends after the same day's exact one", same(i.seasons[1], { watchedAt: d, watchedAtPrecision: "day" }), i.seasons[1]);
  check("  stamped as the day, no time", historyDate(i.seasons[1], new Date(2026, 11, 30)) === "Mar 5, 2019", historyDate(i.seasons[1], new Date(2026, 11, 30)));
  // A month's length is its own: all of February ends before March 2.
  const feb = new Date(2019, 1, 1).toISOString();
  check("February ends before March 2", periodEndMs({ watchedAt: feb, watchedAtPrecision: "month" }) < Date.parse(new Date(2019, 2, 2).toISOString()));
}

// History's stamp convention: the year only when it isn't this one.
{
  const now = new Date(2026, 11, 30, 12);
  check("this year: no year", historyDate({ watchedAt: new Date(2026, 10, 12, 21).toISOString() }, now) === "Nov 12");
  check("another year: with it", historyDate({ watchedAt: new Date(2021, 9, 22, 14).toISOString() }, now) === "Oct 22, 2021");
  check("undated: empty", historyDate({ watchedAt: "" }, now) === "");
}

check("Ended counts as ended", showHasEnded("Ended"));
check("Canceled counts as ended", showHasEnded("Canceled"));
check("Returning Series does not", !showHasEnded("Returning Series"));
check("unknown does not", !showHasEnded(null));

console.log(failures ? `\n${failures} failure(s)` : "\nall ok");
process.exit(failures ? 1 : 0);
