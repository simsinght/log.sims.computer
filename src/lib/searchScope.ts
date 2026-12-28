/**
 * The old search's scopes (Shows, Cast & crew, Members) and its /search
 * URL. The search page now answers all three in one list
 * (src/components/search2/Search.tsx), so only memberQuery is used (by GET
 * /api/search); the rest stays for links that still carry `?scope=` and
 * for scripts/search-scopes-check.ts.
 *
 * Pure, no imports: scripts/search-scopes-check.ts loads it under Node.
 */

export const SEARCH_SCOPES = ["shows", "cast", "members"] as const;
export type SearchScope = (typeof SEARCH_SCOPES)[number];

export const SCOPE_LABEL: Record<SearchScope, string> = {
  shows: "Shows",
  cast: "Cast & crew",
  members: "Members",
};

export const SCOPE_PLACEHOLDER: Record<SearchScope, string> = {
  shows: "Search shows",
  cast: "Search cast & crew",
  members: "Search members",
};

/** `?scope=` to a scope: anything unknown (or absent) is Shows. */
export function parseSearchScope(raw: string | null | undefined): SearchScope {
  const v = (raw ?? "").trim().toLowerCase();
  return (SEARCH_SCOPES as readonly string[]).includes(v) ? (v as SearchScope) : "shows";
}

/** The /search URL for a query in a scope (Shows and an empty query are left out). */
export function searchHref(query: string, scope: SearchScope = "shows"): string {
  const params = new URLSearchParams();
  if (scope !== "shows") params.set("scope", scope);
  if (query) params.set("q", query);
  const s = params.toString();
  return s ? `/search?${s}` : "/search";
}

/**
 * The Members query as sent to /api/members/search: trimmed, leading @s
 * dropped, at most 64 characters; null when nothing is left (the empty
 * state, or the viewer's tvlog people as suggestions).
 */
export function memberQuery(value: string): string | null {
  const q = [...value.trim().replace(/^@+/, "").trim()].slice(0, 64).join("").trim();
  return q.length >= 1 ? q : null;
}
