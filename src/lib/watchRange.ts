import { formatWatchWhen, type WatchPrecision, type WatchWhen } from "./watchDate.ts";

/**
 * A show's watch date range for its /history Shows row, short, in the
 * viewer's local timezone (local Date getters) against `now`. A range of
 * days is always two lines, start then end, so the right-hand column stays
 * narrow:
 *
 *   one day       ["Nov 27"]
 *   same year     ["Jun 22 –", "Nov 1"]       ["Nov 16 –", "Nov 27"]
 *   past year     ["Jun 22 –", "Nov 1 2024"]  (the year once, at the end)
 *   across years  ["Jun 22 2024 –", "Nov 1 2025"]
 *
 * The year is left off when it's the viewer's current one.
 *
 * An end known only to the month or year (watchedAtPrecision) shows just
 * that ("Mar 2021", "2019"), always with its year; the other end keeps its
 * day (year left off when it's the current one):
 *
 *   ["2019 –", "Mar 2021"]   ["Mar 2021 –", "Nov 1"]   ["2019"] (one year)
 *
 * A day-precision end is a day like any other here (the range never shows
 * times). Pure: callers pass `now` and run it only after mount (the server
 * can't know the viewer's timezone). Null when either end is missing or
 * invalid.
 */
export function watchRangeLines(
  fromEnd: string | WatchWhen | null | undefined,
  toEnd: string | WatchWhen | null | undefined,
  now: Date,
): string[] | null {
  const a = typeof fromEnd === "string" ? { watchedAt: fromEnd } : fromEnd;
  const b = typeof toEnd === "string" ? { watchedAt: toEnd } : toEnd;
  if (!a?.watchedAt || !b?.watchedAt) return null;
  let from = new Date(a.watchedAt);
  let to = new Date(b.watchedAt);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return null;
  let [fromP, toP] = [a.watchedAtPrecision, b.watchedAtPrecision];
  if (to < from) [from, to, fromP, toP] = [to, from, toP, fromP];

  const md = (d: Date) => `${d.toLocaleDateString("en-US", { month: "short" })} ${d.getDate()}`;
  const coarse = (p: WatchPrecision | undefined) => p === "month" || p === "year";
  if (coarse(fromP) || coarse(toP)) {
    const label = (d: Date, p: WatchPrecision | undefined) =>
      coarse(p)
        ? formatWatchWhen({ watchedAt: d.toISOString(), watchedAtPrecision: p }, () => "")
        : `${md(d)}${d.getFullYear() === now.getFullYear() ? "" : ` ${d.getFullYear()}`}`;
    const f = label(from, fromP);
    const t = label(to, toP);
    return f === t ? [t] : [`${f} –`, t];
  }
  const fy = from.getFullYear();
  const ty = to.getFullYear();

  if (fy !== ty) return [`${md(from)} ${fy} –`, `${md(to)} ${ty}`];
  const year = ty === now.getFullYear() ? "" : ` ${ty}`;
  if (from.getMonth() === to.getMonth() && from.getDate() === to.getDate()) {
    return [`${md(to)}${year}`];
  }
  return [`${md(from)} –`, `${md(to)}${year}`];
}
