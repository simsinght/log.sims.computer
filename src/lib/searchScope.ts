/**
 * The main search's scopes (src/components/SearchView.tsx): Shows (TMDB TV
 * search, the default), Cast & crew (TMDB person search) and Members
 * (tvlog's own users, searched on the server: src/lib/members.ts). The URL carries the scope beside the query,
 * `/search?scope=members&q=sim`, so Back from a result lands on the same
 * results; Shows is never written (a bare /search is Shows), which is also
 * why opening search fresh always starts in Shows.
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
