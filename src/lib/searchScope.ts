/**
 * The main search's scopes (src/components/SearchView.tsx): Shows (TMDB TV
 * search, the default), Cast & crew (TMDB person search) and Members (people
 * on Bluesky/tvlog). The URL carries the scope beside the query,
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
 * The Members query for Bluesky's typeahead (which also matches display
 * names, so spaces are fine), or null: under 2 characters, a DID or a URL.
 */
export function memberQuery(value: string): string | null {
  const q = [...value.trim().replace(/^@+/, "")].slice(0, 64).join("").trim();
  if (q.length < 2) return null;
  if (/^did:/i.test(q) || /^[a-z][a-z0-9+.-]*:\/\//i.test(q)) return null;
  return q;
}

export interface MemberResult {
  did: string;
  handle: string;
  displayName?: string;
  avatar?: string;
  onTvlog: boolean;
}

/**
 * The Members list: the viewer's own tvlog people who match (local, from the
 * server) first, then the typeahead's accounts known to be on tvlog, then
 * the rest, each group in its source's order, one row per account, at most
 * `limit`. Accounts without a handle are dropped (the row links by handle).
 */
export function rankMembers(
  local: Omit<MemberResult, "onTvlog">[],
  typeahead: Omit<MemberResult, "onTvlog">[],
  known: ReadonlySet<string>,
  limit = 15,
): MemberResult[] {
  const seen = new Set<string>();
  const out: MemberResult[] = [];
  const add = (m: Omit<MemberResult, "onTvlog">, onTvlog: boolean) => {
    if (!m.handle || seen.has(m.did)) return;
    seen.add(m.did);
    out.push({ ...m, onTvlog });
  };
  for (const m of local) add(m, known.has(m.did));
  for (const m of typeahead) if (known.has(m.did)) add(m, true);
  for (const m of typeahead) add(m, false);
  return out.slice(0, limit);
}
