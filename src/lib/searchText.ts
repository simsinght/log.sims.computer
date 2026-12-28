/**
 * Text helpers for the redesigned search (src/lib/showSearch.ts on the
 * server, src/components/search2 on the client): one folding of a title or
 * a query so "Shōgun" matches "shogun", "The  Office" matches "the office",
 * plus a small edit distance for the "did you mean" fallback.
 *
 * Pure, no imports: safe in server and client bundles.
 */

/** Lowercase, accents and macrons dropped, punctuation to spaces, spaces collapsed. */
export function foldText(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** Every word of the query starts a word of the text (prefix match, folded). */
export function matchesAllWords(text: string, query: string): boolean {
  const words = foldText(query).split(" ").filter(Boolean);
  if (words.length === 0) return false;
  const flat = foldText(text);
  const hay = flat.split(" ").filter(Boolean);
  // CJK and other unspaced scripts: a substring test for those words only.
  return words.every((w) => hay.some((h) => h.startsWith(w)) || (!/^[\p{Script=Latin}\p{N}]+$/u.test(w) && flat.includes(w)));
}

/** Optimal string alignment distance (Levenshtein plus adjacent swaps), capped. */
export function editDistance(a: string, b: string, cap = 4): number {
  if (Math.abs(a.length - b.length) > cap) return cap + 1;
  const prev2: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      cur.push(v);
      rowMin = Math.min(rowMin, v);
    }
    if (rowMin > cap) return cap + 1;
    prev2.splice(0, prev2.length, ...prev);
    prev = cur;
  }
  return prev[b.length];
}

/**
 * A near miss of the query (a typo): the folded title, or its start of the
 * same length, within a distance that grows with the query (1 up to 5
 * letters, 2 up to 9, then 3).
 */
export function nearMiss(title: string, query: string): boolean {
  const q = foldText(query);
  const t = foldText(title);
  if (q.length < 4 || !t) return false;
  const allowed = q.length <= 5 ? 1 : q.length <= 9 ? 2 : 3;
  if (editDistance(t, q, allowed) <= allowed) return true;
  // A longer title: compare its opening to the query ("sevrance" ~ "severance: ...").
  const head = t.slice(0, q.length + 1);
  return editDistance(head, q, allowed) <= allowed || editDistance(t.slice(0, q.length), q, allowed) <= allowed;
}

const COUNTRY: Record<string, string> = {
  US: "US", GB: "UK", JP: "Japan", KR: "Korea", CN: "China", TW: "Taiwan", HK: "Hong Kong",
  FR: "France", DE: "Germany", ES: "Spain", IT: "Italy", SE: "Sweden", DK: "Denmark", NO: "Norway",
  FI: "Finland", IS: "Iceland", NL: "Netherlands", BE: "Belgium", IE: "Ireland", PL: "Poland",
  TR: "Turkey", IN: "India", CA: "Canada", AU: "Australia", NZ: "NZ", BR: "Brazil", MX: "Mexico",
  AR: "Argentina", CO: "Colombia", RU: "Russia", IL: "Israel", TH: "Thailand", PH: "Philippines",
};

/** A short country name for a row's context line ("UK", "Japan"), or the code. */
export function countryLabel(code: string): string {
  return COUNTRY[code] ?? code;
}

/** TMDB TV genres that say what kind of show it is (a row's context line). */
export const KIND_GENRES: Record<number, string> = {
  16: "Animation",
  10762: "Kids",
  10764: "Reality",
  10767: "Talk",
  10763: "News",
  99: "Documentary",
  10766: "Soap",
};
