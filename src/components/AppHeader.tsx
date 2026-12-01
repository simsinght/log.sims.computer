"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import ProfileLink from "@/components/ProfileLink";

function searchHref(query: string): string {
  return query ? `/search?q=${encodeURIComponent(query)}` : "/search";
}

export default function AppHeader() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState(() => searchParams.get("q") ?? "");
  const navigated = useRef(query);

  const onSearchPage = pathname === "/search";
  const showsSearchInput = pathname !== "/settings";

  useEffect(() => {
    // A route change adopts that route's `q` (empty off /search), but never
    // while the user is typing — the search page rewrites its own URL on every
    // keystroke, and adopting that mid-word would drop characters.
    if (document.activeElement === inputRef.current) return;
    const adopted = new URLSearchParams(window.location.search).get("q") ?? "";
    navigated.current = adopted;
    setQuery(adopted);
  }, [pathname]);

  const go = useCallback(
    (next: string) => {
      // Only an edit the user made since the last navigation moves the URL;
      // without this, going back out of /search with the field still focused
      // would immediately push the unchanged query forward again. /search
      // owns its own field (bottom bar), so this one only opens it.
      if (next === navigated.current) return;
      navigated.current = next;
      if (next) router.push(searchHref(next));
    },
    [router]
  );

  useEffect(() => {
    const trimmed = query.trim();
    const id = setTimeout(() => go(trimmed), 300);
    return () => clearTimeout(id);
  }, [query, go]);

  function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    go(query.trim());
  }

  // Search is a full-screen view with its own bottom search bar.
  if (onSearchPage) return null;

  return (
    <header className="app-header relative z-40 border-b border-gray-900 bg-[#0a0a0a]">
      <div className="container mx-auto flex h-14 max-w-3xl items-center gap-3 px-4">
        <div className="flex shrink-0 items-center">
          <Link
            href="/"
            className="app-wordmark text-lg font-bold tracking-tight transition-colors hover:text-white"
          >
            tvlog
          </Link>
        </div>

        <div className="flex min-w-0 flex-1 justify-end">
          {showsSearchInput && (
            <form
              onSubmit={onSubmit}
              role="search"
              className="hidden min-w-0 sm:flex"
            >
              <input
                ref={inputRef}
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                aria-label="Search"
                placeholder="Search shows"
                className="h-9 w-full min-w-0 rounded-full border border-gray-800 bg-[#141414] px-4 text-base placeholder-gray-600 outline-none transition-colors focus:border-gray-600 sm:w-56 sm:text-sm"
              />
            </form>
          )}
        </div>

        {/* Desktop only: on a phone the profile icon floats above the search
            button on the home screen instead (AppChrome). */}
        <div className="hidden shrink-0 items-center sm:flex">
          <ProfileLink />
        </div>
      </div>
    </header>
  );
}
