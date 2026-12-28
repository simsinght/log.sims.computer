/**
 * The show page's tagline line (TMDB's `tagline`, from the cached show
 * detail): shown above the synopsis unless it says nothing new. Pure,
 * relative imports only (scripts/show-tagline-check.ts).
 */

// Lowercase letters and digits only: "It only gets stranger..." → "itonlygetsstranger".
function plain(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

/** The tagline to show, or null: none, or one that repeats the title or the overview's first sentence. */
export function showTagline(tagline: string, title: string, overview: string): string | null {
  const t = tagline.trim();
  const p = plain(t);
  if (!p) return null;
  if (p === plain(title)) return null;
  const first = overview.trim().split(/(?<=[.!?…])\s+/)[0] ?? "";
  if (first && plain(first).startsWith(p)) return null;
  return t;
}
