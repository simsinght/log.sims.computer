"use client";

import { useEffect, useState } from "react";

/**
 * Bluesky's public, unauthenticated actor typeahead, called straight from
 * the browser (CORS-open; no tvlog server involved, no cookies, no referrer,
 * so no viewer identity is sent). Used by the sign-in / Find friends field
 * (HandleTypeahead) only: the main search's Members scope lists tvlog
 * members alone and asks the server (/api/members/search).
 * Every failure is silent: an empty, settled list.
 */

const TYPEAHEAD_URL = "https://public.api.bsky.app/xrpc/app.bsky.actor.searchActorsTypeahead";

export interface Suggestion {
  did: string;
  handle: string;
  displayName?: string;
  avatar?: string;
}

const EMPTY: Suggestion[] = [];

// cdn.bsky.app serves a small variant of the same avatar blob.
export function thumbnail(url: string | undefined): string | undefined {
  return url?.replace("/img/avatar/plain/", "/img/avatar_thumbnail/plain/");
}

/**
 * Suggestions for `q` (null: none wanted), after `debounceMs`. `settled` is
 * true once the answer for exactly this `q` is in (an empty list on
 * failure); a stale list never shows.
 */
export function useActorTypeahead(
  q: string | null,
  { limit = 5, debounceMs = 170 }: { limit?: number; debounceMs?: number } = {},
): { list: Suggestion[]; settled: boolean } {
  const [results, setResults] = useState<{ q: string; list: Suggestion[] }>({ q: "", list: [] });
  useEffect(() => {
    if (!q) return;
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      let list: Suggestion[] = [];
      try {
        const res = await fetch(`${TYPEAHEAD_URL}?q=${encodeURIComponent(q)}&limit=${limit}`, {
          signal: ctrl.signal,
          credentials: "omit",
          referrerPolicy: "no-referrer",
        });
        if (res.ok) {
          const body = (await res.json()) as { actors?: Suggestion[] };
          list = (body.actors ?? [])
            .filter((a) => a.did && a.handle && a.handle !== "handle.invalid")
            .slice(0, limit)
            .map(({ did, handle, displayName, avatar }) => ({
              did,
              handle,
              displayName: displayName?.trim() || undefined,
              avatar: thumbnail(avatar),
            }));
        }
      } catch {
        if (ctrl.signal.aborted) return;
        // Offline: no suggestions.
      }
      if (!ctrl.signal.aborted) setResults({ q, list });
    }, debounceMs);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [q, limit, debounceMs]);
  const settled = Boolean(q) && results.q === q;
  return { list: settled ? results.list : EMPTY, settled };
}
