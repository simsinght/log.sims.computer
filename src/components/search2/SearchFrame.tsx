"use client";

import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { CloseIcon } from "@/components/ui/icons/CloseIcon";
import { SearchIcon } from "@/components/ui/icons/SearchIcon";

/**
 * The search page's frame: the full-screen
 * view (the same .search-view / .search-bar CSS as today's search, so the
 * glass bar rides above the iOS keyboard), one scroll area for the content,
 * and the bar: field, clear, close. No scope button: shows and people come
 * back in one answer.
 *
 * What makes it feel quick and steady (vs. the old SearchView):
 *  - the query lives in the URL through history.replaceState (no router
 *    navigation, so no server render per query), written 400ms after typing;
 *  - the scroll position is kept per query in sessionStorage and put back
 *    when the view comes back (Back from a show) with the same query;
 *  - the field is focused on arrival only when there is no query: coming
 *    back to results leaves the keyboard down and the results in view.
 *
 * The visualViewport tracking and scroll lock are the old SearchView's.
 */

const KEYBOARD_THRESHOLD = 80;
const SCROLL_KEY = "tvlog.search.scroll.v1";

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
      const layoutHeight = root.offsetHeight + top + bottom;
      let nextTop = 0;
      let nextBottom = 0;
      if (vv) {
        if (vv.scale > 1.01) return;
        nextTop = Math.max(0, Math.round(vv.offsetTop));
        nextBottom = Math.max(0, Math.round(layoutHeight - (vv.height + vv.offsetTop)));
      } else {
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
    function onWindowScroll() {
      if (window.scrollY !== 0) window.scrollTo(0, 0);
      schedule();
    }
    vv?.addEventListener("resize", schedule);
    vv?.addEventListener("scroll", schedule);
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", onWindowScroll, { passive: true });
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

function useScrollLock() {
  useLayoutEffect(() => {
    const html = document.documentElement;
    const { body } = document;
    const prev = { h: html.style.overflow, b: body.style.overflow, o: html.style.overscrollBehavior };
    html.style.overflow = "hidden";
    body.style.overflow = "hidden";
    html.style.overscrollBehavior = "none";
    return () => {
      html.style.overflow = prev.h;
      body.style.overflow = prev.b;
      html.style.overscrollBehavior = prev.o;
    };
  }, []);
}

/** The saved scroll offset for this query, if the view is coming back to it. */
function savedScroll(key: string): number | null {
  try {
    const raw = sessionStorage.getItem(SCROLL_KEY);
    const v = raw ? (JSON.parse(raw) as { key: string; top: number }) : null;
    return v && v.key === key ? v.top : null;
  } catch {
    return null;
  }
}

export default function SearchFrame({
  value,
  onChange,
  onClose,
  placeholder = "Search shows",
  scrollKey,
  restoreReady,
  onUrl = true,
  children,
}: {
  value: string;
  onChange: (v: string) => void;
  onClose: () => void;
  placeholder?: string;
  /** What the scroll position belongs to (the folded query; "" for the empty state). */
  scrollKey: string;
  /** True once the content for `scrollKey` is drawn, so a kept position can be put back. */
  restoreReady: boolean;
  /**
   * False between the floating button's tap and the router reaching /search
   * (SearchOverlay): the URL is still the opener's, so `?q=` waits.
   */
  onUrl?: boolean;
  children: ReactNode;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  useScrollLock();
  useVisualViewportInsets(rootRef);

  // Arrival: focus only a fresh, empty search (a tap that opened it can raise
  // the keyboard; Back to results should not).
  useLayoutEffect(() => {
    if (!inputRef.current?.value) inputRef.current?.focus({ preventScroll: true });
  }, []);

  // Put a kept scroll position back once, when its content is there.
  const restored = useRef(false);
  useLayoutEffect(() => {
    if (restored.current || !restoreReady) return;
    restored.current = true;
    const top = savedScroll(scrollKey);
    if (top && scrollRef.current) scrollRef.current.scrollTop = top;
  }, [restoreReady, scrollKey]);

  // A new query starts at the top.
  const lastKey = useRef(scrollKey);
  useEffect(() => {
    if (lastKey.current === scrollKey) return;
    lastKey.current = scrollKey;
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [scrollKey]);

  // The query into the URL (no navigation), a moment after typing settles.
  useEffect(() => {
    if (!onUrl) return;
    const id = setTimeout(() => {
      const url = new URL(window.location.href);
      const q = value.trim();
      if ((url.searchParams.get("q") ?? "") === q) return;
      if (q) url.searchParams.set("q", q);
      else url.searchParams.delete("q");
      window.history.replaceState(window.history.state, "", url);
    }, 400);
    return () => clearTimeout(id);
  }, [value, onUrl]);

  // Escape closes search.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      e.preventDefault();
      inputRef.current?.blur();
      onClose();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  function onScroll() {
    try {
      sessionStorage.setItem(SCROLL_KEY, JSON.stringify({ key: scrollKey, top: scrollRef.current?.scrollTop ?? 0 }));
    } catch {
      // Not kept: Back lands at the top.
    }
  }

  return (
    <div ref={rootRef} role="dialog" aria-modal="true" aria-label="Search" className="search-view z-50 bg-background text-foreground">
      <div
        ref={scrollRef}
        onScroll={onScroll}
        onTouchMove={() => {
          if (document.activeElement === inputRef.current) inputRef.current?.blur();
        }}
        className="search-results absolute inset-0 overflow-y-auto overscroll-contain px-4"
      >
        <div className="mx-auto flex min-h-full max-w-3xl flex-col">{children}</div>
      </div>
      <div aria-hidden="true" className="search-fade pointer-events-none absolute inset-x-0 bottom-0" />
      <div className="search-bar absolute inset-x-0 px-4">
        <div className="relative mx-auto flex max-w-3xl items-center gap-2.5">
          <form
            role="search"
            onSubmit={(e) => {
              e.preventDefault();
              inputRef.current?.blur();
            }}
            className="glass flex h-[52px] min-w-0 flex-1 items-center rounded-full pl-4 pr-1 transition-shadow focus-within:ring-2 focus-within:ring-white/25"
          >
            <SearchIcon strokeWidth={2.2} className="h-5 w-5 shrink-0 text-gray-400" />
            <input
              ref={inputRef}
              type="search"
              inputMode="search"
              enterKeyHint="search"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              value={value}
              onChange={(e) => onChange(e.target.value)}
              aria-label={placeholder}
              placeholder={placeholder}
              className="search-input h-full min-w-0 flex-1 bg-transparent pl-2.5 pr-1 text-base text-foreground placeholder-gray-500 outline-none"
            />
            {value && (
              <button
                type="button"
                onPointerDown={(e) => e.preventDefault()}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onChange("");
                  inputRef.current?.focus();
                }}
                aria-label="Clear search"
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-white/70"
              >
                <span className="flex h-[22px] w-[22px] items-center justify-center rounded-full bg-white/25 text-background">
                  <CloseIcon strokeWidth={2.2} className="h-3.5 w-3.5" />
                </span>
              </button>
            )}
          </form>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close search"
            className="glass flex h-[52px] w-[52px] shrink-0 items-center justify-center rounded-full text-gray-200 outline-none transition-colors hover:text-white focus-visible:ring-2 focus-visible:ring-white/70"
          >
            <CloseIcon strokeWidth={2.2} className="h-5 w-5" />
          </button>
        </div>
      </div>
    </div>
  );
}
