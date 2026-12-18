"use client";

import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { usePathname } from "next/navigation";

/**
 * The one switch. false: pages render exactly as before (no wrappers, no
 * listeners, no animation).
 */
export const PAGE_PUSH = true;

/** How long a push takes: a little slower than a native push (tried on the phone), with its quick-out ease. */
export const PAGE_PUSH_MS = 450;
const EASING = "cubic-bezier(0.32, 0.72, 0, 1)";

/**
 * Pages that never slide in: /search's root is a full-screen fixed view that
 * measures itself against the viewport as it mounts.
 */
const NO_PUSH = new Set(["/search"]);

/** Dispatched on window when a push has finished (or was cut short). */
export const PAGE_PUSH_END = "tvlog:page-push-end";

// The pathname the last history.pushState went to (a new page, no #hash),
// until the page it pushed has committed. Cleared by any popstate.
let pushedTo: string | null = null;
let pushing = false;

/**
 * True while a page is sliding in: anything measured against an element
 * outside the page (the header) is off by the slide until PAGE_PUSH_END.
 */
export function pagePushing(): boolean {
  return pushing;
}

function samePath(a: string, b: string): boolean {
  const d = (p: string) => {
    try {
      return decodeURIComponent(p);
    } catch {
      return p;
    }
  };
  return d(a) === d(b);
}

/**
 * Forward navigation as a native push: the new page slides in from the
 * right over the app background (PAGE_PUSH_MS), while the header and floating
 * buttons (outside this wrapper, in AppChrome) stay put. Enter only: the old
 * page is already gone when the new one commits.
 *
 * Push, not traverse: Next writes the address in the same commit as the new
 * page (history.pushState for a push, replaceState otherwise), before any
 * layout effect. A patched pushState notes where it went; the layout effect
 * for the new pathname animates only if that matches. Back/forward (the iOS
 * edge swipe, which brings its own animation, browser back, history.back)
 * fire popstate and never call pushState, so they never animate; nor do
 * router.replace, query-only changes, #hash links (they scroll), reduced
 * motion, a locked page (a sheet open) or a page that isn't at the top.
 *
 * Runs in the commit's layout phase, after Next has scrolled the new page to
 * the top and before it paints, so nothing waits on it and the old page
 * never shows again. While it runs the page's box ends at the bottom of
 * the screen (a transformed box re-anchors position: fixed children, the
 * /history search bar and the note composer, so its bottom must be the
 * screen's) and is clipped sideways, then everything is put back.
 */
export default function PagePush({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const shown = useRef(pathname);

  useEffect(() => {
    if (!PAGE_PUSH) return;
    const h = window.history;
    const prev = h.pushState;
    const ours: History["pushState"] = (data, unused, url) => {
      pushedTo = null;
      if (url != null) {
        try {
          const to = new URL(url, window.location.href);
          if (!to.hash && to.origin === window.location.origin && !samePath(to.pathname, window.location.pathname)) {
            pushedTo = to.pathname;
          }
        } catch {
          // Not a URL we can read: no animation.
        }
      }
      return prev.call(h, data, unused, url);
    };
    h.pushState = ours;
    const onPop = () => {
      pushedTo = null;
    };
    window.addEventListener("popstate", onPop);
    return () => {
      if (h.pushState === ours) h.pushState = prev;
      window.removeEventListener("popstate", onPop);
    };
  }, []);

  useLayoutEffect(() => {
    if (!PAGE_PUSH || shown.current === pathname) return;
    shown.current = pathname;
    const target = pushedTo;
    pushedTo = null;
    const o = outer.current;
    const el = inner.current;
    if (!target || !samePath(target, pathname) || !o || !el) return;
    if (NO_PUSH.has(pathname)) return;
    if (typeof el.animate !== "function" || !CSS.supports("overflow", "clip")) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    if (window.scrollY > 1 || document.body.style.position === "fixed") return;

    const top = el.getBoundingClientRect().top;
    // Sideways only: a page may reach up under the header (show heroes,
    // the History title), and that must slide in with it.
    o.style.overflowX = "clip";
    el.style.flex = "none";
    el.style.minHeight = "0";
    el.style.height = `${Math.max(0, window.innerHeight - top)}px`;
    // The slide makes the page one stacking context, under the header
    // (z-40) as a whole. A title pulled up beside the wordmark
    // (.title-in-header, z-50) has to stay above it, so the page goes over
    // the header, which it otherwise never overlaps; except a page whose
    // picture runs up under the (then transparent) header: the wordmark
    // stays on top of that.
    if (!el.querySelector(".hero-under-header")) {
      el.style.position = "relative";
      el.style.zIndex = "41";
    }
    pushing = true;
    const anim = el.animate(
      [{ transform: "translate3d(100%, 0, 0)" }, { transform: "translate3d(0, 0, 0)" }],
      { duration: PAGE_PUSH_MS, easing: EASING },
    );
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      o.style.overflowX = "";
      el.style.flex = "";
      el.style.minHeight = "";
      el.style.height = "";
      el.style.position = "";
      el.style.zIndex = "";
      pushing = false;
      window.dispatchEvent(new Event(PAGE_PUSH_END));
    };
    anim.onfinish = end;
    anim.oncancel = end;
    // The next page (or leaving) cuts this one short.
    return () => {
      anim.cancel();
      end();
    };
  }, [pathname]);

  if (!PAGE_PUSH) return <>{children}</>;
  return (
    <div ref={outer} data-page-push className="flex flex-1 flex-col">
      <div ref={inner} className="flex flex-1 flex-col">
        {children}
      </div>
    </div>
  );
}
