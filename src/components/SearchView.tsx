"use client";

import {
  useCallback,
  useId,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { SLOW_DOWN_MESSAGE } from "@/lib/tiers/messages";
import { personHref, profileHref } from "@/lib/routes";
import type { TmdbPersonSearchResult } from "@/lib/personSearch";
import { RELATION_LABEL, type MemberResult } from "@/lib/members";
import {
  SCOPE_LABEL,
  SCOPE_PLACEHOLDER,
  SEARCH_SCOPES,
  memberQuery,
  parseSearchScope,
  searchHref,
  type SearchScope,
} from "@/lib/searchScope";

interface SearchResult {
  tmdbId: number;
  mediaType: "tv";
  title: string;
  year: string | null;
  posterPath: string | null;
  overview: string;
}

const POSTER_BASE = "https://image.tmdb.org/t/p/w342";

function PosterCard({ result }: { result: SearchResult }) {
  return (
    <Link
      href={`/show/${result.tmdbId}`}
      prefetch={false}
      className="group block rounded-md outline-none focus-visible:ring-2 focus-visible:ring-white/70 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0a0a0a]"
    >
      <div className="relative aspect-[2/3] w-full overflow-hidden rounded-md bg-gray-800">
        {result.posterPath ? (
          <Image
            src={`${POSTER_BASE}${result.posterPath}`}
            alt={result.title}
            fill
            sizes="(max-width: 640px) 33vw, (max-width: 768px) 25vw, 160px"
            className="object-cover"
          />
        ) : (
          <div className="flex h-full items-center justify-center p-2 text-center text-xs text-gray-500">
            No poster
          </div>
        )}
      </div>
      <div className="mt-2">
        <p className="truncate text-sm font-medium" title={result.title}>
          {result.title}
        </p>
        {result.year && <p className="text-xs text-gray-500">{result.year}</p>}
      </div>
    </Link>
  );
}

function SignInPrompt() {
  return (
    <div className="flex flex-1 flex-col items-center justify-center bg-[#0a0a0a] px-6 text-center text-[#ededed]">
      <h1 className="text-2xl font-semibold tracking-tight">Sign in to search</h1>
      <p className="mt-2 text-gray-400">Search is available once you sign in.</p>
      <Link
        href="/login"
        className="mt-8 rounded-full bg-white px-8 py-3 text-base font-semibold text-black transition-colors hover:bg-gray-200"
      >
        Sign in
      </Link>
    </div>
  );
}

/** Above this many px of viewport loss we treat the on-screen keyboard as up. */
const KEYBOARD_THRESHOLD = 80;

/**
 * Keep the search view sized to the *visible* area. iOS Safari (and the
 * standalone PWA) never shrinks the layout viewport for the on-screen
 * keyboard, so a `position: fixed; bottom: 0` bar would sit behind it. The
 * visual viewport does shrink (and may pan, `offsetTop`), so we pin the
 * view's top/bottom to it: `--vv-top` = how far the visual viewport is
 * panned down, `--kb` = layout viewport height − (visual height + offsetTop),
 * i.e. how much of the layout viewport the keyboard covers. Written straight
 * to the DOM (no React state) and rAF-throttled, so a keyboard animation
 * costs at most one style write per frame.
 */
function useVisualViewportInsets(rootRef: React.RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const vv = window.visualViewport;
    let frame = 0;
    let top = 0;
    let bottom = 0;

    function measure() {
      frame = 0;
      if (!root) return;
      // The root is position: fixed against the layout viewport; adding back
      // the insets we applied gives the full layout viewport height.
      const layoutHeight = root.offsetHeight + top + bottom;
      let nextTop = 0;
      let nextBottom = 0;
      if (vv) {
        // Pinch-zoomed: leave the layout alone rather than chase the zoom.
        if (vv.scale > 1.01) return;
        nextTop = Math.max(0, Math.round(vv.offsetTop));
        nextBottom = Math.max(
          0,
          Math.round(layoutHeight - (vv.height + vv.offsetTop))
        );
      } else {
        // No visualViewport: browsers that do shrink window.innerHeight for
        // the keyboard still get the bar above it.
        nextBottom = Math.max(0, Math.round(layoutHeight - window.innerHeight));
      }
      if (nextTop === top && nextBottom === bottom) return;
      top = nextTop;
      bottom = nextBottom;
      root.style.setProperty("--vv-top", `${top}px`);
      root.style.setProperty("--kb", `${bottom}px`);
      root.toggleAttribute("data-keyboard", bottom > KEYBOARD_THRESHOLD);
    }

    function schedule() {
      if (!frame) frame = requestAnimationFrame(measure);
    }

    // iOS may still scroll the (locked) document to "reveal" the input;
    // undo that so nothing behind jumps — the view follows the visual
    // viewport instead.
    function onWindowScroll() {
      if (window.scrollY !== 0) window.scrollTo(0, 0);
      schedule();
    }

    vv?.addEventListener("resize", schedule);
    vv?.addEventListener("scroll", schedule);
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", onWindowScroll, { passive: true });
    // Keyboard show/hide without a visualViewport event (fallback path).
    document.addEventListener("focusin", schedule);
    document.addEventListener("focusout", schedule);
    schedule();

    return () => {
      if (frame) cancelAnimationFrame(frame);
      vv?.removeEventListener("resize", schedule);
      vv?.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", onWindowScroll);
      document.removeEventListener("focusin", schedule);
      document.removeEventListener("focusout", schedule);
    };
  }, [rootRef]);
}

/** Lock document scrolling while search is open; restore on close. */
function useScrollLock() {
  useLayoutEffect(() => {
    const html = document.documentElement;
    const { body } = document;
    const prev = {
      htmlOverflow: html.style.overflow,
      bodyOverflow: body.style.overflow,
      overscroll: html.style.overscrollBehavior,
    };
    html.style.overflow = "hidden";
    body.style.overflow = "hidden";
    html.style.overscrollBehavior = "none";
    return () => {
      html.style.overflow = prev.htmlOverflow;
      body.style.overflow = prev.bodyOverflow;
      html.style.overscrollBehavior = prev.overscroll;
    };
  }, []);
}

/**
 * After closing, hand focus back to whatever opens search on the page we
 * return to (the floating button, or the header field on wide screens). The
 * trigger lives outside this route, so wait a few frames for it to mount.
 */
function restoreTriggerFocus(root: HTMLElement | null) {
  let frames = 0;
  function attempt() {
    const candidates = document.querySelectorAll<HTMLElement>(
      '[data-search-trigger], button[aria-label="Search"], header input[type="search"]'
    );
    for (const el of candidates) {
      if (root?.isConnected && root.contains(el)) continue;
      if (el.getClientRects().length === 0) continue; // hidden (e.g. sm:flex)
      el.focus({ preventScroll: true });
      return;
    }
    if (++frames < 90) requestAnimationFrame(attempt);
  }
  requestAnimationFrame(attempt);
}

function SearchIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <circle cx="11" cy="11" r="7" />
      <path d="m21 21-4.3-4.3" />
    </svg>
  );
}

function CloseIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  );
}

// Three horizontal lines, shortening (History's Filters icon before it became
// a funnel): the scope switch. 24 grid, 2px stroke like the bar's icons.
function ScopeIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M4 7h16M7 12h10M10 17h4" />
    </svg>
  );
}

function CheckIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="m5 12.5 4.5 4.5L19 7.5" />
    </svg>
  );
}

const rowLink =
  "flex min-h-14 items-center gap-3 rounded-lg py-1.5 outline-none focus-visible:ring-2 focus-visible:ring-white/70";
const avatarBox =
  "relative flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#1c1c1c] text-sm font-semibold uppercase text-gray-400";

/** A Cast & crew row: photo, name, the TV titles they're known for. */
function PersonRow({ person }: { person: TmdbPersonSearchResult }) {
  const line = person.knownForTv.length
    ? person.knownForTv.join(", ")
    : person.department;
  return (
    <li>
      <Link href={personHref(person.tmdbId)} prefetch={false} className={rowLink}>
        <span className={avatarBox}>
          {person.profileUrl ? (
            <Image src={person.profileUrl} alt="" fill sizes="40px" className="object-cover" />
          ) : (
            <span aria-hidden="true">{person.name.charAt(0)}</span>
          )}
        </span>
        <span className="min-w-0 flex-1 leading-tight">
          <span className="block truncate text-[15px] text-gray-100">{person.name}</span>
          {line && <span className="block truncate text-sm text-gray-500">{line}</span>}
        </span>
      </Link>
    </li>
  );
}

/** A Members row: avatar, name, @handle, and a quiet "Friends" / "Following" / "Follows you". */
function MemberRow({ member }: { member: MemberResult }) {
  const name = member.name || member.handle;
  return (
    <li>
      <Link href={profileHref(member.handle)} prefetch={false} className={rowLink}>
        <span className={avatarBox}>
          {member.avatar ? (
            // eslint-disable-next-line @next/next/no-img-element -- a small third-party avatar; no optimizer round trip
            <img
              src={member.avatar}
              alt=""
              width={40}
              height={40}
              referrerPolicy="no-referrer"
              className="h-10 w-10 object-cover"
            />
          ) : (
            <span aria-hidden="true">{name.charAt(0)}</span>
          )}
        </span>
        <span className="min-w-0 flex-1 leading-tight">
          <span className="block truncate text-[15px] text-gray-100">{name}</span>
          <span className="block truncate text-sm text-gray-500">
            @{member.handle}
            {member.relation && ` · ${RELATION_LABEL[member.relation]}`}
          </span>
        </span>
      </Link>
    </li>
  );
}

type Results =
  | { scope: "shows"; query: string; items: SearchResult[] }
  | { scope: "cast"; query: string; items: TmdbPersonSearchResult[] }
  | { scope: "members"; query: string; items: MemberResult[] };

// Keep the field focused (and the iOS keyboard up) through a tap on a
// control: no focus move on press, the click still lands.
const keepFocus = {
  onPointerDown: (e: React.PointerEvent) => e.preventDefault(),
  onMouseDown: (e: React.MouseEvent) => e.preventDefault(),
};

/**
 * The full-screen search view. It is rendered by SearchOverlay in the root
 * layout, not by the /search page, so the floating search button can mount it
 * and focus its field inside the tap itself (see SearchOverlay).
 *
 * `onUrl` is false for the moment between that tap and the router reaching
 * /search: the view is already on screen but the URL is still the page it was
 * opened from, so `?q=` must not be written yet (a replace then would overwrite
 * the opener's history entry). The pending query is committed on arrival.
 *
 * Scopes (src/lib/searchScope.ts): Shows (the default), Cast & crew (TMDB
 * people) and Members (tvlog's own users only, searched on the server:
 * /api/members/search; with no query, the viewer's tvlog people). The round button beside
 * the field opens a small menu above the bar; picking a scope keeps the
 * field focused and the text, and re-runs the same query. `?scope=` rides in
 * the URL beside `?q=` (Shows is never written), so a fresh open is Shows.
 */
export default function SearchView({
  onUrl,
  onClose,
}: {
  onUrl: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const query = onUrl ? (searchParams.get("q") ?? "").trim() : "";
  const urlScope: SearchScope = onUrl
    ? parseSearchScope(searchParams.get("scope"))
    : "shows";

  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const [input, setInput] = useState(() => searchParams.get("q") ?? "");
  // The scope in effect now; the URL follows it (like `input` and `?q=`).
  const [scope, setScope] = useState<SearchScope>(() =>
    parseSearchScope(searchParams.get("scope"))
  );
  const [menuOpen, setMenuOpen] = useState(false);
  const menuOpenRef = useRef(false);
  useEffect(() => {
    menuOpenRef.current = menuOpen;
  }, [menuOpen]);

  // The latest answer (of any scope); shown only while it is this scope's.
  const [results, setResults] = useState<Results | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A guest out of lookups for the minute (429): a calm line, not an error.
  const [slowDown, setSlowDown] = useState(false);
  const [signedIn, setSignedIn] = useState<boolean | null>(null);

  useScrollLock();
  useVisualViewportInsets(rootRef);

  // Focus on mount. iOS only raises the keyboard for a focus() made inside
  // the user's tap: the floating search button mounts this view with
  // flushSync, so this layout effect runs (and focuses) while its click
  // handler is still on the stack. A direct load of /search, or Back from a
  // show page, mounts it the ordinary way. preventScroll stops iOS panning
  // the page to reveal the bottom bar; the visualViewport tracking moves the
  // bar above the keyboard instead.
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    const end = el.value.length;
    el.setSelectionRange(end, end);
  }, []);

  useEffect(() => {
    fetch("/api/auth/session")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => setSignedIn(Boolean(data?.authenticated)))
      .catch(() => setSignedIn(false));
  }, []);

  // The URL (`?q=`, `?scope=`) is the committed query: typing rewrites it
  // (debounced, replace — no history entry per keystroke) and results follow
  // the URL's query, so Back from a result lands on the same results.
  const commit = useCallback(
    (next: string, nextScope: SearchScope) => {
      if (!onUrl || (next === query && nextScope === urlScope)) return;
      router.replace(searchHref(next, nextScope), { scroll: false });
    },
    [onUrl, query, urlScope, router]
  );

  useEffect(() => {
    const trimmed = input.trim();
    const id = setTimeout(() => commit(trimmed, scope), 300);
    return () => clearTimeout(id);
  }, [input, scope, commit]);

  // Shows and Cast & crew: the TMDB search endpoint.
  useEffect(() => {
    setError(null);
    setSlowDown(false);
    if (!signedIn || !query || scope === "members") return;

    const controller = new AbortController();
    const params = new URLSearchParams({ q: query });
    if (scope === "cast") params.set("type", "person");
    fetch(`/api/tmdb/search?${params.toString()}`, {
      signal: controller.signal,
    })
      .then(async (res) => {
        if (res.status === 429) {
          setSlowDown(true);
          return { results: [] };
        }
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw new Error(body.error ?? "Search failed");
        }
        return res.json();
      })
      .then((data: { results: never[] }) => {
        setResults({ scope, query, items: data.results } as Results);
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setError(err instanceof Error ? err.message : "Search failed");
        setResults({ scope, query, items: [] } as Results);
      });

    return () => controller.abort();
  }, [query, scope, signedIn]);

  // Members: one local search on the server (tvlog members only). A failed
  // or refused call is an empty answer, like no match.
  const memberQ =
    signedIn && scope === "members" && query ? memberQuery(query) : null;
  useEffect(() => {
    if (scope !== "members" || !query) return;
    if (!memberQ) {
      setResults({ scope: "members", query, items: [] });
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetch(`/api/members/search?q=${encodeURIComponent(memberQ)}`, { signal: controller.signal })
        .then((res) => {
          if (res.status === 429) setSlowDown(true);
          return res.ok ? res.json() : { results: [] };
        })
        .then((data: { results?: MemberResult[] }) =>
          setResults({ scope: "members", query, items: data.results ?? [] }),
        )
        .catch((err: unknown) => {
          if (err instanceof DOMException && err.name === "AbortError") return;
          setResults({ scope: "members", query, items: [] });
        });
    }, 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [scope, query, memberQ]);

  // Members with nothing typed: the viewer's tvlog people (friends, then
  // following, then followers), once per open of the scope. None: the
  // plain empty state.
  const [suggestions, setSuggestions] = useState<MemberResult[] | null>(null);
  const wantSuggestions = Boolean(signedIn) && scope === "members" && !query;
  useEffect(() => {
    if (!wantSuggestions || suggestions !== null) return;
    const controller = new AbortController();
    fetch("/api/members/search", { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : { results: [] }))
      .then((data: { results?: MemberResult[] }) => setSuggestions(data.results ?? []))
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setSuggestions([]);
      });
    return () => controller.abort();
  }, [wantSuggestions, suggestions]);

  const close = useCallback(() => {
    inputRef.current?.blur();
    onClose();
    restoreTriggerFocus(rootRef.current);
  }, [onClose]);

  // Escape closes the scope menu, else search; Tab stays inside the view.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        if (menuOpenRef.current) {
          setMenuOpen(false);
          inputRef.current?.focus({ preventScroll: true });
          return;
        }
        close();
        return;
      }
      if (e.key !== "Tab" || !rootRef.current) return;
      const focusables = Array.from(
        rootRef.current.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      ).filter((el) => el.getClientRects().length > 0);
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === first || !rootRef.current.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !rootRef.current.contains(active))) {
        e.preventDefault();
        first.focus();
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [close]);

  function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    commit(input.trim(), scope);
    setMenuOpen(false);
    // The keyboard's Search key: dismiss the keyboard, keep the results.
    inputRef.current?.blur();
  }

  function onClear() {
    setInput("");
    commit("", scope);
    inputRef.current?.focus();
  }

  // Inside the tap: the field keeps (or takes back) focus, so the iOS
  // keyboard stays up, and the same text runs in the new scope at once.
  function pickScope(next: SearchScope) {
    setMenuOpen(false);
    if (next !== scope) {
      setScope(next);
      commit(input.trim(), next);
    }
    inputRef.current?.focus({ preventScroll: true });
  }

  function onScopeButton(e: React.MouseEvent) {
    const opening = !menuOpen;
    setMenuOpen(opening);
    // Opened from the keyboard (Enter/Space: no pointer, detail 0): move
    // focus into the menu. A tap leaves it in the field.
    if (opening && e.detail === 0) {
      requestAnimationFrame(() =>
        menuRef.current
          ?.querySelector<HTMLElement>('[aria-checked="true"]')
          ?.focus()
      );
    }
  }

  function onMenuKey(e: React.KeyboardEvent) {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? []
    );
    const i = items.indexOf(document.activeElement as HTMLElement);
    const next = e.key === "ArrowDown" ? (i + 1) % items.length : (i <= 0 ? items.length - 1 : i - 1);
    items[next]?.focus();
  }

  // Dragging the results dismisses the keyboard, like iOS lists.
  function onResultsTouchMove() {
    if (document.activeElement === inputRef.current) inputRef.current?.blur();
  }

  if (signedIn === false) {
    return <SignInPrompt />;
  }

  // This scope's answer (possibly for an earlier query, dimmed while the new
  // one loads); another scope's is never shown.
  const shown = results && results.scope === scope && query ? results : null;
  const loading =
    Boolean(signedIn && query) && !error && !slowDown && shown?.query !== query;
  const count = shown?.items.length ?? 0;
  const noResults =
    !loading && !error && !slowDown && shown !== null && count === 0;
  const status = loading
    ? ""
    : slowDown
      ? SLOW_DOWN_MESSAGE
      : noResults
      ? `No results for “${query}”`
      : count > 0
        ? `${count} result${count === 1 ? "" : "s"}`
        : "";
  const idleLabel = scope === "shows" ? "Search TV shows" : SCOPE_PLACEHOLDER[scope];
  const showSuggestions = wantSuggestions && suggestions !== null && suggestions.length > 0;
  // The no-results line's other scopes, people first: a name typed into
  // Shows is the usual dead end.
  const otherScopes = (["members", "cast", "shows"] as const).filter(
    (s) => s !== scope
  );

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-label="Search"
      className="search-view z-50 bg-[#0a0a0a] text-[#ededed]"
    >
      <div
        className="search-results absolute inset-0 overflow-y-auto overscroll-contain px-4"
        onTouchMove={onResultsTouchMove}
      >
        <div className="mx-auto flex min-h-full max-w-3xl flex-col">
          {error && (
            <div className="rounded-lg border border-red-900/60 bg-red-950/30 px-4 py-3 text-sm text-red-300">
              {error}
            </div>
          )}

          {slowDown && (
            <div className="flex flex-1 flex-col items-center justify-center pb-16 text-center">
              <p className="text-sm text-gray-500">{SLOW_DOWN_MESSAGE}</p>
            </div>
          )}

          {loading && count === 0 && (
            <p className="text-sm text-gray-500">Searching…</p>
          )}

          {!query && !error && showSuggestions && (
            <ul className="flex flex-col" aria-label="Your tvlog people">
              {suggestions.map((m) => (
                <MemberRow key={m.did} member={m} />
              ))}
            </ul>
          )}

          {!query && !error && !showSuggestions && (
            <div className="flex flex-1 flex-col items-center justify-center pb-16 text-center">
              <SearchIcon className="h-9 w-9 text-gray-700" />
              <p className="mt-3 text-sm text-gray-500">{idleLabel}</p>
            </div>
          )}

          {noResults && (
            <div className="flex flex-1 flex-col items-center justify-center pb-16 text-center">
              <p className="text-base font-medium text-gray-300">No results</p>
              <p className="mt-1 max-w-full break-words text-sm text-gray-500">
                {scope === "members" ? (
                  <>No members match &ldquo;{query}&rdquo;.</>
                ) : (
                  <>Nothing matches &ldquo;{query}&rdquo;.</>
                )}
              </p>
              {/* The dead end a name typed into Shows hits: the other scopes,
                  one tap away, with the same text. */}
              <p className="mt-3 text-sm text-gray-500">
                {otherScopes.map((s, i) => (
                  <span key={s}>
                    {i > 0 && <span aria-hidden="true"> · </span>}
                    <button
                      type="button"
                      {...keepFocus}
                      onClick={() => pickScope(s)}
                      className="rounded text-gray-400 underline decoration-gray-700 underline-offset-4 outline-none hover:text-gray-200 focus-visible:ring-2 focus-visible:ring-white/70"
                    >
                      {SCOPE_PLACEHOLDER[s]}
                    </button>
                  </span>
                ))}
              </p>
            </div>
          )}

          {shown?.scope === "shows" && count > 0 && (
            <div
              className={`grid grid-cols-3 gap-4 transition-opacity sm:grid-cols-4 md:grid-cols-5 ${
                loading ? "opacity-60" : ""
              }`}
            >
              {shown.items.map((result) => (
                <PosterCard
                  key={`${result.mediaType}-${result.tmdbId}`}
                  result={result}
                />
              ))}
            </div>
          )}

          {shown?.scope === "cast" && count > 0 && (
            <ul className={`flex flex-col transition-opacity ${loading ? "opacity-60" : ""}`}>
              {shown.items.map((p) => (
                <PersonRow key={p.tmdbId} person={p} />
              ))}
            </ul>
          )}

          {shown?.scope === "members" && count > 0 && (
            <ul className={`flex flex-col transition-opacity ${loading ? "opacity-60" : ""}`}>
              {shown.items.map((m) => (
                <MemberRow key={m.did} member={m} />
              ))}
            </ul>
          )}
        </div>
      </div>

      {/* Darken whatever scrolls under the bar so the glass stays legible. */}
      <div aria-hidden="true" className="search-fade pointer-events-none absolute inset-x-0 bottom-0" />

      {/* While the scope menu is open, a tap anywhere else just closes it
          (on click, so the tap can't fall through to a result). */}
      {menuOpen && (
        <div
          aria-hidden="true"
          className="absolute inset-0"
          {...keepFocus}
          onClick={() => setMenuOpen(false)}
        />
      )}

      <p role="status" aria-live="polite" className="sr-only">
        {status}
      </p>

      <div className="search-bar absolute inset-x-0 px-4">
        <div className="relative mx-auto flex max-w-3xl items-center gap-2.5">
          {menuOpen && (
            <div
              ref={menuRef}
              id={menuId}
              role="menu"
              aria-label="Search in"
              onKeyDown={onMenuKey}
              className="search-menu glass absolute bottom-full right-[62px] mb-2.5 w-52 rounded-2xl py-1.5"
            >
              {SEARCH_SCOPES.map((s) => (
                <button
                  key={s}
                  type="button"
                  role="menuitemradio"
                  aria-checked={s === scope}
                  {...keepFocus}
                  onClick={() => pickScope(s)}
                  className="flex h-11 w-full items-center justify-between px-4 text-left text-[15px] text-gray-100 outline-none active:bg-white/[0.12] focus-visible:bg-white/[0.08]"
                >
                  {SCOPE_LABEL[s]}
                  {s === scope && <CheckIcon className="h-4 w-4 text-gray-200" />}
                </button>
              ))}
            </div>
          )}
          <form
            role="search"
            onSubmit={onSubmit}
            className="glass flex h-[52px] min-w-0 flex-1 items-center rounded-full pl-4 pr-1 transition-shadow focus-within:ring-2 focus-within:ring-white/25"
          >
            <SearchIcon className="h-5 w-5 shrink-0 text-gray-400" />
            <input
              ref={inputRef}
              type="search"
              inputMode="search"
              enterKeyHint="search"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              aria-label={SCOPE_PLACEHOLDER[scope]}
              placeholder={SCOPE_PLACEHOLDER[scope]}
              className="search-input h-full min-w-0 flex-1 bg-transparent pl-2.5 pr-1 text-base text-[#ededed] placeholder-gray-500 outline-none"
            />
            {input && (
              <button
                type="button"
                {...keepFocus}
                onClick={onClear}
                aria-label="Clear search"
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-white/70"
              >
                <span className="flex h-[22px] w-[22px] items-center justify-center rounded-full bg-white/25 text-[#0a0a0a]">
                  <CloseIcon className="h-3.5 w-3.5" />
                </span>
              </button>
            )}
          </form>
          <button
            type="button"
            {...keepFocus}
            onClick={onScopeButton}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-controls={menuOpen ? menuId : undefined}
            aria-label={`Search in: ${SCOPE_LABEL[scope]}`}
            title="Search in"
            className={`glass relative flex h-[52px] w-[52px] shrink-0 items-center justify-center rounded-full outline-none transition-colors focus-visible:ring-2 focus-visible:ring-white/70 ${
              menuOpen || scope !== "shows" ? "text-white" : "text-gray-200 hover:text-white"
            }`}
          >
            <ScopeIcon className="h-5 w-5" />
            {scope !== "shows" && (
              <span
                aria-hidden="true"
                className="absolute right-[10px] top-[10px] h-2 w-2 rounded-full bg-[#f5f5f7]"
              />
            )}
          </button>
          <button
            type="button"
            onClick={close}
            aria-label="Close search"
            className="glass flex h-[52px] w-[52px] shrink-0 items-center justify-center rounded-full text-gray-200 outline-none transition-colors hover:text-white focus-visible:ring-2 focus-visible:ring-white/70"
          >
            <CloseIcon className="h-5 w-5" />
          </button>
        </div>
      </div>
    </div>
  );
}
