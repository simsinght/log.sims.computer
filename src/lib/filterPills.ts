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

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * Where the Show-all popover goes: below its anchor when it fits there, else
 * above, else on whichever side has more room (its height cut to that room);
 * right-aligned with the anchor, kept `margin` inside the usable viewport
 * (`view`: the visual viewport less the safe areas). `side` keeps the side it
 * first opened on (the keyboard coming up must not flip it). Opening above,
 * its bottom edge never sits below the view, so a search row there stays
 * above the keyboard even when the keyboard covers the anchor.
 */
export function popoverPlacement(
  anchor: Rect,
  view: Rect,
  size: { width: number; height: number },
  side?: "above" | "below",
  gap = 8,
  margin = 12,
): { left: number; top: number; maxHeight: number; above: boolean } {
  const below = view.bottom - margin - (anchor.bottom + gap);
  const aboveEdge = Math.min(anchor.top - gap, view.bottom - margin);
  const aboveRoom = aboveEdge - (view.top + margin);
  const above = side ? side === "above" : size.height > below && aboveRoom > below;
  const maxHeight = Math.max(0, Math.min(size.height, above ? aboveRoom : below));
  const top = above ? aboveEdge - maxHeight : anchor.bottom + gap;
  const width = Math.min(size.width, view.right - view.left - 2 * margin);
  const left = Math.min(Math.max(anchor.right - width, view.left + margin), view.right - margin - width);
  return { left, top, maxHeight, above };
}

/**
 * The popover's rows in display order: the chosen ones first, then the most
 * used, read from the search row outwards. Opening above, the search row is at
 * the bottom, so the order is flipped (the most relevant nearest the thumb,
 * as iOS menus do when they open upwards).
 */
export function popoverRows<T extends { key: string }>(items: readonly T[], selected: readonly string[], above: boolean): T[] {
  const chosen = items.filter((i) => selected.includes(i.key));
  const rest = items.filter((i) => !selected.includes(i.key));
  const ordered = [...chosen, ...rest];
  return above ? ordered.reverse() : ordered;
}
