/**
 * Fractional indexing: order keys for user-ordered collections (the
 * `position` of at.stim.tv.favorite and at.stim.tv.listItem).
 *
 * A key is a base-62 fraction written without its leading "0.": digits
 * 0-9 A-Z a-z (ASCII order, so plain string comparison is numeric order),
 * 1 to MAX_KEY_LENGTH characters, never ending in "0" (so a key strictly
 * between any two keys always exists). `between(a, b)` returns a key
 * strictly between a and b (null = the open end), as short as it can be;
 * `nBetween(a, b, n)` returns n ascending keys spread evenly between them
 * (used to give many records positions at once, or to re-spread).
 *
 * Moving one item between two neighbours makes one new key; keys only grow
 * when the same gap is split over and over (about one character per six
 * splits of one gap). When a new key would pass MAX_KEY_LENGTH, `between`
 * throws KeyTooLong and the caller re-spreads that neighbourhood
 * (src/lib/ordering.ts).
 *
 * Pure, no imports (scripts load it with Node's type stripping).
 */

export const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const BASE = DIGITS.length;

/** The lexicon's maxLength for `position`. */
export const MAX_KEY_LENGTH = 64;

const KEY = /^[0-9A-Za-z]{1,64}$/;

/**
 * Whether `v` is a usable order key from someone's record: a string of
 * 1-64 base-62 digits. Anything else (another client's garbage, a hostile
 * value) is treated as "no position". A key ending in "0" is accepted for
 * reading (it sorts fine); this app never writes one.
 */
export function isOrderKey(v: unknown): v is string {
  return typeof v === "string" && KEY.test(v);
}

/** The position field of a record value, or null when absent or unusable. */
export function orderKeyOf(v: unknown): string | null {
  return isOrderKey(v) ? v : null;
}

export class KeyTooLong extends Error {
  constructor() {
    super("order key would exceed the length cap");
    this.name = "KeyTooLong";
  }
}

export class BadKeyRange extends Error {
  constructor(a: string | null, b: string | null) {
    super(`no key between ${a} and ${b}`);
    this.name = "BadKeyRange";
  }
}

function digit(c: string): number {
  return DIGITS.indexOf(c);
}

// a: "" means 0; b: null means 1. Requires a < b (as fractions), neither
// ending in "0" (a may be ""). Rocicorp's fractional-indexing midpoint, base 62.
function midpoint(a: string, b: string | null): string {
  if (b !== null) {
    let n = 0;
    while ((a[n] ?? "0") === b[n]) n++;
    if (n > 0) return b.slice(0, n) + midpoint(a.slice(n), b.slice(n));
  }
  const da = a ? digit(a[0]) : 0;
  const db = b !== null ? digit(b[0]) : BASE;
  if (db - da > 1) return DIGITS[Math.round((da + db) / 2)];
  // Consecutive first digits.
  if (b !== null && b.length > 1) return b.slice(0, 1);
  return DIGITS[da] + midpoint(a.slice(1), null);
}

/**
 * A key strictly between `a` and `b` (null: no bound on that side). Throws
 * BadKeyRange when a >= b or a key is malformed, KeyTooLong when the
 * result would be longer than `maxLength`.
 */
export function between(a: string | null, b: string | null, maxLength = MAX_KEY_LENGTH): string {
  if ((a !== null && !isOrderKey(a)) || (b !== null && !isOrderKey(b))) throw new BadKeyRange(a, b);
  if (a !== null && b !== null && a >= b) throw new BadKeyRange(a, b);
  // A bound ending in "0" (written by someone else) is the same fraction
  // without its trailing zeros; the midpoint of the trimmed bounds is still
  // strictly inside the original ones, checked below.
  const lo = a === null ? "" : a.replace(/0+$/, "");
  const hi = b === null ? null : b.replace(/0+$/, "");
  if (hi === "") throw new BadKeyRange(a, b);
  if (hi !== null && lo >= hi) throw new BadKeyRange(a, b);
  const key = midpoint(lo, hi);
  if ((a !== null && key <= a) || (b !== null && key >= b)) throw new BadKeyRange(a, b);
  if (key.length > maxLength) throw new KeyTooLong();
  return key;
}

/**
 * `n` ascending keys strictly between `a` and `b`, spread by bisection so
 * each is short (about log62(n) + 1 characters between open ends).
 */
export function nBetween(a: string | null, b: string | null, n: number, maxLength = MAX_KEY_LENGTH): string[] {
  if (n <= 0) return [];
  if (n === 1) return [between(a, b, maxLength)];
  const mid = Math.floor(n / 2);
  const m = between(a, b, maxLength);
  return [...nBetween(a, m, mid, maxLength), m, ...nBetween(m, b, n - mid - 1, maxLength)];
}
