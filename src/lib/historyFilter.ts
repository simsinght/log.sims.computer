/**
 * /history's search and filters, as the URL carries them and both sides read
 * them: `?q=` (text), `?tag=` (repeatable: any of them), `?binge=` (any /
 * smoldering / flickering / kindling / fire: BINGE_STAGES, each value named
 * for its picture, so links from before the fourth level still pick the same
 * drawing). Pure, no I/O: the page, the API routes and
 * the client share it, and scripts/history-filters-check.ts tests it. The
 * matching itself is src/lib/historySearch.ts (server only).
 *
 * Only relative imports (with .ts extensions), so the check can load it
 * under Node's native TS strip-types.
 */
import { BINGE_STAGES, bingeStage, type BingeStage } from "./showStats.ts";

export type BingeFilter = "any" | BingeStage;

export interface HistoryFilter {
  // Trimmed, whitespace collapsed; "" = no search.
  q: string;
  // Lowercase, distinct, in the order given; [] = no tag filter.
  tags: string[];
  binge: BingeFilter | null;
}

export const NO_FILTER: HistoryFilter = { q: "", tags: [], binge: null };

// Bounds on what a URL may ask for (anything longer is cut, not refused).
export const Q_MAX = 100;
export const TAGS_MAX = 20;
// The lexicon's tag bound (maxLength 640 bytes, 64 graphemes).
const TAG_MAX = 640;

export const BINGE_FILTERS: readonly BingeFilter[] = ["any", ...BINGE_STAGES];

interface ParamsLike {
  get(name: string): string | null;
  getAll(name: string): string[];
}

/** The filter a query string asks for; anything malformed is just left out. */
export function parseHistoryFilter(params: ParamsLike): HistoryFilter {
  const q = (params.get("q") ?? "").replace(/\s+/g, " ").trim().slice(0, Q_MAX);
  const tags: string[] = [];
  for (const raw of params.getAll("tag")) {
    const t = raw.trim().toLowerCase();
    if (t && t.length <= TAG_MAX && !tags.includes(t)) tags.push(t);
    if (tags.length >= TAGS_MAX) break;
  }
  const b = params.get("binge");
  const binge = (BINGE_FILTERS as readonly string[]).includes(b ?? "")
    ? (b as BingeFilter)
    : null;
  return { q, tags, binge };
}

/** Next's page `searchParams` object as a ParamsLike. */
export function paramsFromRecord(
  rec: Record<string, string | string[] | undefined>
): ParamsLike {
  const all = (k: string) => {
    const v = rec[k];
    return v === undefined ? [] : Array.isArray(v) ? v : [v];
  };
  return { get: (k) => all(k)[0] ?? null, getAll: all };
}

/** The query string for `f` (no leading "?"), in one canonical order; "" when nothing is set. */
export function filterQuery(f: HistoryFilter): string {
  const p = new URLSearchParams();
  if (f.q) p.set("q", f.q);
  for (const t of f.tags) p.append("tag", t);
  if (f.binge) p.set("binge", f.binge);
  return p.toString();
}

export function isFilterActive(f: HistoryFilter): boolean {
  return f.q !== "" || f.tags.length > 0 || f.binge !== null;
}

/** For matching: lowercase, accents dropped, whitespace collapsed. */
export function normalizeText(s: string): string {
  return s
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** The search's words: every one must appear somewhere in what a log is matched against. */
export function queryTokens(q: string): string[] {
  return [...new Set(normalizeText(q).split(" ").filter(Boolean))];
}

/** Whether a binge level (0-4) passes the binge filter. */
export function bingeMatches(
  level: number,
  binge: BingeFilter | null
): boolean {
  if (binge === null) return true;
  const stage = bingeStage(level);
  return binge === "any" ? stage !== null : stage === binge;
}

/** "Binged", "Smoldering"…: the filter's words on the active-filter line. */
export function bingeFilterLabel(b: BingeFilter): string {
  return b === "any" ? "Binged" : b[0].toUpperCase() + b.slice(1);
}
