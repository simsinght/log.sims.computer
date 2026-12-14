/**
 * Which pills History's filter groups show (src/components/FilterPills.tsx):
 * pure, relative imports only (scripts/genre-filter-check.ts tests it).
 */
export interface PillItem {
  key: string;
  label: string;
  // How much it is used (logs for a tag, shows for a genre): the order, most first.
  count: number;
}

// Pills shown under the field: the chosen ones first, then the most used,
// this many in all (one or two rows at phone width); "Show all" lists the rest.
export const PILL_COUNT = 6;

/** The pills to show: chosen first (in choice order), then the most used, PILL_COUNT in all (or the matches for a search). */
export function visiblePills(items: readonly PillItem[], selected: readonly string[], query: string): PillItem[] {
  const q = query.trim().toLowerCase();
  if (q) return items.filter((i) => i.label.toLowerCase().includes(q)).slice(0, PILL_COUNT);
  const byKey = new Map(items.map((i) => [i.key, i]));
  const chosen = selected.map((k) => byKey.get(k) ?? { key: k, label: k, count: 0 });
  const rest = items.filter((i) => !selected.includes(i.key));
  return [...chosen, ...rest].slice(0, Math.max(PILL_COUNT, chosen.length));
}
