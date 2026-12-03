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
 * The year is left off when it's the viewer's current one. Pure: callers
 * pass `now` and run it only after mount (the server can't know the
 * viewer's timezone). Null when either end is missing or invalid.
 */
export function watchRangeLines(
  fromIso: string | null | undefined,
  toIso: string | null | undefined,
  now: Date,
): string[] | null {
  if (!fromIso || !toIso) return null;
  let from = new Date(fromIso);
  let to = new Date(toIso);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return null;
  if (to < from) [from, to] = [to, from];

  const md = (d: Date) => `${d.toLocaleDateString("en-US", { month: "short" })} ${d.getDate()}`;
  const fy = from.getFullYear();
  const ty = to.getFullYear();

  if (fy !== ty) return [`${md(from)} ${fy} –`, `${md(to)} ${ty}`];
  const year = ty === now.getFullYear() ? "" : ` ${ty}`;
  if (from.getMonth() === to.getMonth() && from.getDate() === to.getDate()) {
    return [`${md(to)}${year}`];
  }
  return [`${md(from)} –`, `${md(to)}${year}`];
}
