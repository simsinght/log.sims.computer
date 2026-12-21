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

/** How far the page being left moves (native: about a third of the way), and how far it dims. */
const LEAVE_SHIFT = "-30%";
const LEAVE_OPACITY = 0.6;
/** The new page's leading edge: a short black shadow, no colour of its own. */
const EDGE_SHADOW = "-10px 0 12px -6px rgb(0 0 0 / 0.6)";
/** A copy bigger than this (elements) costs more than it shows: the push goes without one. */
const COPY_MAX_ELEMENTS = 2500;

/**
 * Pages that never slide in: /search's root is a full-screen fixed view that
 * measures itself against the viewport as it mounts.
 */
const NO_PUSH = new Set(["/search"]);

/** Dispatched on window when a push has finished (or was cut short). */
export const PAGE_PUSH_END = "tvlog:page-push-end";

// The pathname the last history.pushState went to (a new page, #hash or not),
// until the page it pushed has committed. Cleared by any popstate.
let pushedTo: string | null = null;
let pushing = false;

// A copy of the page being left (copyPage), taken in that same pushState,
// until the new page commits. Cleared by any popstate.
type PageCopy = { box: HTMLDivElement; sources: Element[]; scrolls: [Element, Element][] };
let leaving: PageCopy | null = null;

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

/** The checks that don't depend on the new page: supported, motion allowed, no sheet open. */
function canAnimate(el: HTMLElement): boolean {
  return (
    typeof el.animate === "function" &&
    CSS.supports("overflow", "clip") &&
    !window.matchMedia("(prefers-reduced-motion: reduce)").matches &&
    document.body.style.position !== "fixed"
  );
}

// Never copied: they would run or hold nothing to see.
const SKIP = new Set(["SCRIPT", "TEMPLATE", "NOSCRIPT"]);
// Copied as an empty box of their size: they would play, load or draw.
const BLANK = new Set(["VIDEO", "AUDIO", "IFRAME", "CANVAS", "OBJECT", "EMBED"]);

/**
 * A static, inert copy of what the page shows right now, in a fixed box
 * over the viewport (not yet in the document). Only what is on screen is
 * copied: whole parts above the viewport become empty boxes of the same
 * size (so what follows stays where it was) and parts below it are left
 * out, so a long, scrolled list costs about a screenful. Elements that are
 * fixed or sticky (and their ancestors) are always copied. Ids, names and
 * autofocus are dropped (no duplicate ids, no radio group joined), and so
 * is what the document reacts to through body:has(...) (.hero-under-header,
 * whose pulled-up margin stays inline, and data-floating-nav). null when it
 * would pass COPY_MAX_ELEMENTS.
 */
function copyPage(inner: HTMLElement): PageCopy | null {
  const vh = window.innerHeight;
  const keep = new Set<Element>();
  for (const f of inner.querySelectorAll(".fixed, .sticky")) {
    for (let e: Element | null = f; e && e !== inner && !keep.has(e); e = e.parentElement) keep.add(e);
  }
  const scrolls: [Element, Element][] = [];
  let count = 0;

  const shallow = (src: Element): HTMLElement => {
    const c = src.cloneNode(false) as HTMLElement;
    c.removeAttribute("id");
    c.removeAttribute("name");
    c.removeAttribute("autofocus");
    c.removeAttribute("data-floating-nav");
    if (c.classList.contains("hero-under-header")) {
      c.classList.remove("hero-under-header");
      c.style.marginTop = getComputedStyle(src).marginTop;
    }
    return c;
  };
  const placeholder = (src: Element, r: DOMRect): HTMLElement => {
    let c: HTMLElement;
    if (BLANK.has(src.tagName)) {
      c = document.createElement("div");
      c.className = src.getAttribute("class") ?? "";
    } else c = shallow(src);
    c.style.width = `${r.width}px`;
    c.style.height = `${r.height}px`;
    c.style.flex = "none";
    return c;
  };
  const copy = (src: Element): HTMLElement | null => {
    if (++count > COPY_MAX_ELEMENTS) return null;
    const c = shallow(src);
    if (src instanceof HTMLInputElement || src instanceof HTMLTextAreaElement || src instanceof HTMLSelectElement) {
      (c as HTMLInputElement).value = src.value;
    }
    if (src.scrollLeft || src.scrollTop) scrolls.push([src, c]);
    for (let n = src.firstChild; n; n = n.nextSibling) {
      if (!(n instanceof Element)) {
        if (n.nodeType === Node.TEXT_NODE) c.appendChild(n.cloneNode(false));
        continue;
      }
      if (SKIP.has(n.tagName)) continue;
      if (n instanceof SVGElement) {
        count++;
        c.appendChild(n.cloneNode(true));
        continue;
      }
      const r = n.getBoundingClientRect();
      // display: contents (or nothing drawn) has no box of its own to judge by.
      if (!keep.has(n) && (r.width > 0 || r.height > 0)) {
        if (r.top >= vh) continue;
        if (r.bottom <= 0 || BLANK.has(n.tagName)) {
          c.appendChild(placeholder(n, r));
          continue;
        }
      }
      const cc = copy(n);
      if (!cc) return null;
      c.appendChild(cc);
    }
    return c;
  };

  const r0 = inner.getBoundingClientRect();
  const page = copy(inner);
  if (!page) return null;
  page.style.cssText = `position:absolute;left:${r0.left}px;top:${r0.top}px;width:${r0.width}px;margin:0;`;
  const box = document.createElement("div");
  box.setAttribute("aria-hidden", "true");
  box.inert = true;
  box.style.cssText = "position:fixed;inset:0;overflow:hidden;pointer-events:none;z-index:0;contain:strict;";
  box.appendChild(page);
  return { box, sources: Array.from(inner.children), scrolls };
}

/**
 * Forward navigation as a native push: the new page slides in from the
 * right (PAGE_PUSH_MS) over the page it replaces, which moves a little to
 * the left and dims under it, while the header and floating buttons
 * (outside this wrapper, in AppChrome) stay put. The old page is gone from
 * the document when the new one commits, so what moves off is a static,
 * inert copy of it (copyPage), removed when the push ends. The new page is
 * opaque for the height of the screen and has a short shadow on its leading
 * edge, so the push reads even when both pages are mostly black. Without a
 * copy (too big, or it would have been of the new page) the new page slides
 * in alone, edge and all.
 *
 * Push, not traverse: Next writes the address in the same commit as the new
 * page (history.pushState for a push, replaceState otherwise), before any
 * layout effect, and (Next 15.5) before that commit takes the old page out
 * of the document. A patched pushState notes where it went and copies the
 * page still on screen; the layout effect for the new pathname animates
 * only if that matches, and uses the copy only if the elements it copied
 * have left the document since (if they haven't, it copied the new page).
 * Back/forward (the iOS edge swipe, which brings its own animation, browser
 * back, history.back) fire popstate and never call pushState, so they never
 * animate (popstate also drops any copy); nor do router.replace, query-only
 * changes, #hash links within the page (they scroll), reduced motion, a
 * locked page (a sheet open) or a page that isn't at the top when it
 * commits. A #hash link to another page is a push like any other: it
 * commits on the route's skeleton, where the anchor isn't yet, so the page
 * starts at the top; a page that scrolls to its anchor later (mid-slide,
 * /activity) keeps the slide's box at the bottom of the screen.
 *
 * Runs in the commit's layout phase, after Next has scrolled the new page to
 * the top and before it paints, so nothing waits on it and the old page
 * itself never shows again. While it runs the page's box ends at the bottom
 * of the screen (a transformed box re-anchors position: fixed children, the
 * /history search bar and the note composer, so its bottom must be the
 * screen's) and is clipped sideways, then everything is put back and the
 * copy removed: at the end, when cut short, on popstate, on unmount, and
 * at the latest a second after it should have ended.
 */
export default function PagePush({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const shown = useRef(pathname);
  const dropCopy = useRef<() => void>(() => {});

  useEffect(() => {
    if (!PAGE_PUSH) return;
    const h = window.history;
    const prev = h.pushState;
    const ours: History["pushState"] = (data, unused, url) => {
      pushedTo = null;
      leaving = null;
      if (url != null) {
        try {
          const to = new URL(url, window.location.href);
          // A #hash on another page is still a push (the home Activity
          // cards open /activity#<entry>); only one on this page scrolls.
          if (to.origin === window.location.origin && !samePath(to.pathname, window.location.pathname)) {
            pushedTo = to.pathname;
            const el = inner.current;
            if (el && !NO_PUSH.has(to.pathname) && canAnimate(el)) leaving = copyPage(el);
          }
        } catch {
          // Not a URL we can read (no animation), or a page we couldn't copy (no copy).
          leaving = null;
        }
      }
      return prev.call(h, data, unused, url);
    };
    h.pushState = ours;
    const onPop = () => {
      pushedTo = null;
      leaving = null;
      dropCopy.current();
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
    const snap = leaving;
    pushedTo = null;
    leaving = null;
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
    // A scroll mid-slide (a page going to its #anchor once its content is
    // in, or a flick) moves the box up: keep its bottom the screen's.
    const onScroll = () => {
      el.style.height = `${Math.max(0, window.innerHeight - el.getBoundingClientRect().top)}px`;
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    // Opaque for the height of the screen, with its edge: it covers the
    // page it pushes off even where both are black.
    el.style.background = "var(--background)";
    el.style.boxShadow = EDGE_SHADOW;
    // The slide makes the page one stacking context, under the header
    // (z-40) as a whole. A title pulled up beside the wordmark
    // (.title-in-header, z-50) has to stay above it, so the page goes over
    // the header, which it otherwise never overlaps; except a page whose
    // picture runs up under the (then transparent) header: the wordmark
    // stays on top of that. Either way it is above the copy of the old
    // page (z-0, earlier in the document).
    if (!el.querySelector(".hero-under-header")) {
      el.style.position = "relative";
      el.style.zIndex = "41";
    }

    // The page being left, if what was copied has left the document.
    let copy: HTMLDivElement | null = null;
    let leave: Animation | null = null;
    if (snap && snap.sources.every((n) => !n.isConnected)) {
      copy = snap.box;
      o.parentNode?.insertBefore(copy, o);
      for (const [from, to] of snap.scrolls) {
        to.scrollLeft = from.scrollLeft;
        to.scrollTop = from.scrollTop;
      }
      leave = copy.animate(
        [
          { transform: "translate3d(0, 0, 0)", opacity: 1 },
          { transform: `translate3d(${LEAVE_SHIFT}, 0, 0)`, opacity: LEAVE_OPACITY },
        ],
        { duration: PAGE_PUSH_MS, easing: EASING, fill: "forwards" },
      );
    }
    const removeCopy = () => {
      leave?.cancel();
      copy?.remove();
      copy = null;
    };
    dropCopy.current = removeCopy;

    pushing = true;
    const anim = el.animate(
      [{ transform: "translate3d(100%, 0, 0)" }, { transform: "translate3d(0, 0, 0)" }],
      { duration: PAGE_PUSH_MS, easing: EASING },
    );
    let ended = false;
    let failsafe = 0;
    const end = () => {
      if (ended) return;
      ended = true;
      window.clearTimeout(failsafe);
      window.removeEventListener("scroll", onScroll);
      removeCopy();
      dropCopy.current = () => {};
      o.style.overflowX = "";
      el.style.flex = "";
      el.style.minHeight = "";
      el.style.height = "";
      el.style.background = "";
      el.style.boxShadow = "";
      el.style.position = "";
      el.style.zIndex = "";
      pushing = false;
      window.dispatchEvent(new Event(PAGE_PUSH_END));
    };
    anim.onfinish = end;
    anim.oncancel = end;
    // Never leave the copy behind, even if the animation never reports back.
    failsafe = window.setTimeout(end, PAGE_PUSH_MS + 1000);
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
