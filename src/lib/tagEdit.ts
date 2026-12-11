/**
 * Editing a log's tags as a change, not a replacement: the edit sheet sends
 * the tags the owner added and the ones they explicitly removed (by tapping
 * a chip's x), and PUT /api/log/watch applies that to the record's tags as
 * stored now. A tag the sheet never knew about (a stale copy, a write from
 * elsewhere) is kept, so adding a tag can never drop the others.
 *
 * Pure, no imports: used by LogDialog, the route and
 * scripts/tag-edit-check.ts.
 */

export interface TagEdit {
  addTags?: string[];
  removeTags?: string[];
}

const norm = (t: string) => t.trim().toLowerCase();

/**
 * What changed between the tags the sheet loaded (`was`) and the tags it
 * would save (`now`); null when nothing was added or removed (order alone
 * is not a change).
 */
export function tagEditBetween(was: string[], now: string[]): TagEdit | null {
  const wasSet = new Set(was.map(norm));
  const nowSet = new Set(now.map(norm));
  const addTags = now.filter((t) => !wasSet.has(norm(t)));
  const removeTags = was.filter((t) => !nowSet.has(norm(t)));
  if (addTags.length === 0 && removeTags.length === 0) return null;
  return {
    ...(addTags.length > 0 ? { addTags } : {}),
    ...(removeTags.length > 0 ? { removeTags } : {}),
  };
}

/**
 * The record's tags after the edit: its current tags in their order, minus
 * the removed ones, then the added ones not already there (tags compare
 * trimmed and lowercased, as they are stored).
 */
export function applyTagEdit(current: unknown, add: string[], remove: string[]): string[] {
  const removed = new Set(remove.map(norm));
  const out: string[] = [];
  const seen = new Set<string>();
  const base = Array.isArray(current)
    ? current.filter((t): t is string => typeof t === "string" && t.trim() !== "")
    : [];
  for (const t of base) {
    const k = norm(t);
    if (removed.has(k) || seen.has(k)) continue;
    seen.add(k);
    out.push(t);
  }
  for (const t of add) {
    const k = norm(t);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(k);
  }
  return out;
}
