/**
 * The account's own tags, as both /history's tag filter (GET
 * /api/history/tags) and the log sheet's suggestions (GET /api/tags) show
 * them: one usage list (historySearch.tagUsage, over readers'
 * historyFilterWatches), ordered most used first for the filter and most
 * recently used first for the sheet. The importer's provenance tag is not one
 * of the owner's tags and appears in neither.
 *
 * Erasable TS with no imports (scripts load it directly).
 */

/** The tag the Trakt importer writes on every log it creates (src/lib/import/records.ts). */
export const IMPORT_TAG = "trakt-import";

/** A tag the owner chose (not empty, not the importer's marker); `tag` already normalised. */
export function isOwnTag(tag: string): boolean {
  return tag !== "" && tag !== IMPORT_TAG;
}

/**
 * A log's tags as one quiet line ("sydney · anh · halloween"), the owner's
 * own only (no import marker), or null when there are none. Shown only to
 * the log's author (own note rows, own note page): tags often name the
 * people one watched with.
 */
export function tagLine(tags: readonly string[] | undefined): string | null {
  const own = (tags ?? []).filter(isOwnTag);
  return own.length > 0 ? own.join(" · ") : null;
}

/** One of the account's tags: on how many TV episode logs, and the newest watch among them (ms; -Infinity when all are undated). */
export interface TagUse {
  tag: string;
  count: number;
  lastMs: number;
}

const byName = (a: TagUse, b: TagUse) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0);

/** /history's filter order: most used first, ties by name. */
export function byCount(uses: readonly TagUse[]): TagUse[] {
  return [...uses].sort((a, b) => b.count - a.count || byName(a, b));
}

/** The log sheet's order: most recently used first, then most used, then by name. */
export function byRecency(uses: readonly TagUse[]): TagUse[] {
  return [...uses].sort(
    (a, b) =>
      (a.lastMs === b.lastMs ? 0 : b.lastMs > a.lastMs ? 1 : -1) ||
      b.count - a.count ||
      byName(a, b),
  );
}

/**
 * The log sheet's suggestions: the account's tags (`vocab`, in its order)
 * minus those already on the log (`chosen`), and while a tag is being typed
 * (`draft`) only those that start with it (not the exact tag typed).
 */
export function tagSuggestions(
  vocab: readonly string[],
  chosen: readonly string[],
  draft: string,
): string[] {
  const q = draft.trim().toLowerCase();
  const on = new Set(chosen);
  const pool = vocab.filter((t) => !on.has(t));
  return q ? pool.filter((t) => t.startsWith(q) && t !== q) : pool;
}

/**
 * How many of a wrapping row's items (their top edges, in order) sit within
 * its first `rows` lines: an item starts a new line when its top is below
 * the current line's (1px slack for subpixel layout).
 */
export function itemsWithinRows(tops: readonly number[], rows: number): number {
  if (tops.length === 0) return 0;
  let line = 0;
  let lineTop = tops[0];
  for (let i = 1; i < tops.length; i++) {
    if (tops[i] > lineTop + 1) {
      line++;
      lineTop = tops[i];
    }
    if (line >= rows) return i;
  }
  return tops.length;
}
