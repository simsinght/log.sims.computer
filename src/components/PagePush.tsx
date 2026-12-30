"use client";

import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { savedScroll } from "@/components/RouterSettle";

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

/**
 * A mouse or trackpad is the main pointer (a laptop or desktop, at any
 * window width): pages just change, no push or pop. The slide is the
 * phone's native push; a touch screen (phone, iPad) keeps it. The same media
 * query engine as CSS, read at the tap and in the commit's layout phase, so
 * nothing slides for a frame first.
 */
const NO_SLIDE = "(hover: hover) and (pointer: fine)";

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

/** A tapped push with no commit by now gives up and puts the page back (PressFeedback's pending look lasts as long). */
const EARLY_MAX_MS = 10_000;

// A push started by the tap (pushOnTap), until its page commits or it is
// called off: the copy of the page being left, moving off; the empty panel
// sliding in where the new page will be.
type Early = {
  o: HTMLDivElement;
  el: HTMLDivElement;
  box: HTMLDivElement | null;
  leave: Animation | null;
  panel: HTMLDivElement;
  slide: Animation;
  failsafe: number;
};
let early: Early | null = null;
// The mounted wrapper (outer, inner), for a push started outside React.
let mountedWrapper: { o: HTMLDivElement; el: HTMLDivElement } | null = null;

// A pop the Back button armed (popOnTap), until the page it goes to commits:
// a copy of the page being left, laid over it, that slides off to the right
// when the page Back lands on commits. One-shot: any other navigation, a
// second popstate, a forward tap or EARLY_MAX_MS without a commit drops it.
type Pop = {
  to: string;
  box: HTMLDivElement;
  leavingHero: boolean;
  /** "back": waits for its popstate; "home": a replace, no popstate. */
  popped: boolean;
  failsafe: number;
};
let pop: Pop | null = null;

function dropPop(): void {
  const p = pop;
  if (!p) return;
  pop = null;
  window.clearTimeout(p.failsafe);
  p.box.remove();
  if (mountedWrapper) mountedWrapper.el.style.visibility = "";
}

/**
 * The Back button was tapped (useHistoryBack with `pop`), just before it
 * calls router.back() (`to`: the entry it lands on, src/lib/client/
 * historyIndex.ts) or router.replace("/") (`to` "/", `replace`): the reverse of a push,
 * as a native pop. The page on screen is swapped for its copy now (the real
 * one hidden under it); when the page Back lands on commits, the copy
 * slides off to the right with the push's edge while that page comes in
 * from a third of the way left, dimmed, as the page a push leaves goes.
 * Only for the button: the iOS swipe, browser back and history.back never
 * call this, so they never animate. Not without a destination, to the same
 * path, to or from /search, with reduced motion or a locked page.
 */
export function popOnTap(to: string | null, replace = false): void {
  dropPop();
  if (!PAGE_PUSH || !mountedWrapper || !to) return;
  const here = window.location.pathname;
  if (samePath(to, here) || NO_PUSH.has(to) || NO_PUSH.has(here)) return;
  const { o, el } = mountedWrapper;
  if (!canAnimate(el)) return;
  cancelEarly();
  let copy: PageCopy | null = null;
  try {
    copy = copyPage(el);
  } catch {
    copy = null;
  }
  const parent = o.parentNode;
  if (!copy || !parent) return;
  const page = copy.box.firstElementChild as HTMLElement | null;
  if (page) {
    // Opaque to the bottom of the screen, with the push's leading edge.
    page.style.background = "var(--background)";
    page.style.minHeight = `${Math.max(0, window.innerHeight - el.getBoundingClientRect().top)}px`;
    page.style.boxShadow = EDGE_SHADOW;
  }
  copy.box.style.zIndex = "42";
  parent.insertBefore(copy.box, o);
  for (const [from, toEl] of copy.scrolls) {
    toEl.scrollLeft = from.scrollLeft;
    toEl.scrollTop = from.scrollTop;
  }
  el.style.visibility = "hidden";
  pop = {
    to,
    box: copy.box,
    leavingHero: Boolean(el.querySelector(".hero-under-header")),
    popped: replace,
    failsafe: window.setTimeout(dropPop, EARLY_MAX_MS),
  };
}

function moveOff(box: HTMLDivElement): Animation {
  return box.animate(
    [
      { transform: "translate3d(0, 0, 0)", opacity: 1 },
      { transform: `translate3d(${LEAVE_SHIFT}, 0, 0)`, opacity: LEAVE_OPACITY },
    ],
    { duration: PAGE_PUSH_MS, easing: EASING, fill: "forwards" },
  );
}

const SLIDE_IN: Keyframe[] = [{ transform: "translate3d(100%, 0, 0)" }, { transform: "translate3d(0, 0, 0)" }];

/** Takes down a push started by the tap: the panel and the copy go, the page shows again. */
function dropEarly(e: Early): void {
  window.clearTimeout(e.failsafe);
  e.slide.cancel();
  e.panel.remove();
  e.leave?.cancel();
  e.box?.remove();
  e.el.style.visibility = "";
}

/** Calls off a push started by the tap that hasn't committed (back, a failed or abandoned navigation): the page as it was. */
function cancelEarly(): void {
  const e = early;
  if (!e) return;
  early = null;
  dropEarly(e);
  pushing = false;
  window.dispatchEvent(new Event(PAGE_PUSH_END));
}

/**
 * A link to another page was tapped (PressFeedback): the push starts now,
 * not when the page arrives. The page being left is swapped for its copy
 * (copyPage, the real one hidden under it until the navigation commits),
 * which moves off, and an empty panel in the page colour, with the new
 * page's edge, slides in over the whole screen (under the header). The
 * navigation hold (NavHold) keeps React from committing a skeleton
 * meanwhile; when the new page commits, the layout effect puts it in the
 * panel's place and carries on the same slide from where the panel is. Not for what wouldn't push
 * anyway (the same path, /search, reduced motion, a locked page).
 */
export function pushOnTap(href: string): void {
  if (!PAGE_PUSH || !mountedWrapper) return;
  dropPop();
  let to: URL;
  try {
    to = new URL(href, window.location.href);
  } catch {
    return;
  }
  if (to.origin !== window.location.origin || samePath(to.pathname, window.location.pathname) || NO_PUSH.has(to.pathname)) return;
  const { o, el } = mountedWrapper;
  if (!canAnimate(el)) return;
  cancelEarly();
  let copy: PageCopy | null = null;
  try {
    copy = copyPage(el);
  } catch {
    copy = null;
  }
  const parent = o.parentNode;
  if (!parent) return;
  let leave: Animation | null = null;
  if (copy) {
    parent.insertBefore(copy.box, o);
    for (const [from, toEl] of copy.scrolls) {
      toEl.scrollLeft = from.scrollLeft;
      toEl.scrollTop = from.scrollTop;
    }
    leave = moveOff(copy.box);
    el.style.visibility = "hidden";
  }
  const panel = document.createElement("div");
  panel.setAttribute("aria-hidden", "true");
  // The whole screen, header band included: the header stays on top (z-40),
  // but on a page whose picture runs up under it the header is see-through
  // (it goes by the old page, still in the document until the commit), and
  // a panel that started below it would leave the moved-off copy's picture
  // showing there, cut at the copy's edge, for as long as the page takes.
  panel.style.cssText = `position:fixed;inset:0;background:var(--background);box-shadow:${EDGE_SHADOW};z-index:1;pointer-events:none;`;
  parent.insertBefore(panel, o);
  const slide = panel.animate(SLIDE_IN, { duration: PAGE_PUSH_MS, easing: EASING, fill: "forwards" });
  pushing = true;
  early = { o, el, box: copy?.box ?? null, leave, panel, slide, failsafe: window.setTimeout(cancelEarly, EARLY_MAX_MS) };
}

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

/** The checks that don't depend on the new page: supported, motion allowed, a touch screen, no sheet open. */
function canAnimate(el: HTMLElement): boolean {
  return (
    typeof el.animate === "function" &&
    CSS.supports("overflow", "clip") &&
    !window.matchMedia("(prefers-reduced-motion: reduce)").matches &&
    !window.matchMedia(NO_SLIDE).matches &&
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
 * The pop itself, in the layout phase of the commit that brings the page
 * Back lands on: that page's scroll is put back first (RouterSettle's record
 * of it, as far as the page is tall enough yet), so it slides in already in
 * place; then the copy of the page left slides off to the right while this
 * one comes in from LEAVE_SHIFT, dimmed to LEAVE_OPACITY: a push backwards,
 * same length and ease. The page's box is set up as for a push (clipped
 * sideways, ending at the bottom of the screen, opaque). Returns the
 * cleanup that cuts it short.
 */
function runPop(p: Pop, o: HTMLDivElement, el: HTMLDivElement): () => void {
  el.style.visibility = "";
  const y = savedScroll(window.location.pathname + window.location.search);
  if (y > 0) {
    const max = document.documentElement.scrollHeight - window.innerHeight;
    window.scrollTo(0, Math.min(y, Math.max(0, max)));
  }
  const incomingHero = Boolean(el.querySelector(".hero-under-header"));
  const top = el.getBoundingClientRect().top;
  o.style.overflowX = "clip";
  el.style.flex = "none";
  el.style.minHeight = "0";
  el.style.height = `${Math.max(0, window.innerHeight - top)}px`;
  const onScroll = () => {
    el.style.height = `${Math.max(0, window.innerHeight - el.getBoundingClientRect().top)}px`;
  };
  window.addEventListener("scroll", onScroll, { passive: true });
  el.style.background = "var(--background)";
  // As in a push: a page without a picture under the header is one layer
  // over the header (its title in the header row stays on top); the copy
  // goes over it. Between two pictures under the header, the wordmark stays
  // on top of both.
  if (!incomingHero) {
    el.style.position = "relative";
    el.style.zIndex = "41";
  }
  p.box.style.zIndex = incomingHero && p.leavingHero ? "39" : "42";

  pushing = true;
  const opts: KeyframeAnimationOptions = { duration: PAGE_PUSH_MS, easing: EASING };
  const come = el.animate(
    [
      { transform: `translate3d(${LEAVE_SHIFT}, 0, 0)`, opacity: LEAVE_OPACITY },
      { transform: "translate3d(0, 0, 0)", opacity: 1 },
    ],
    opts,
  );
  const go = p.box.animate([{ transform: "translate3d(0, 0, 0)" }, { transform: "translate3d(100%, 0, 0)" }], {
    ...opts,
    fill: "forwards",
  });
  let ended = false;
  let failsafe = 0;
  const end = () => {
    if (ended) return;
    ended = true;
    window.clearTimeout(failsafe);
    window.removeEventListener("scroll", onScroll);
    go.cancel();
    p.box.remove();
    resetPage(o, el);
    pushing = false;
    window.dispatchEvent(new Event(PAGE_PUSH_END));
  };
  come.onfinish = end;
  come.oncancel = end;
  failsafe = window.setTimeout(end, PAGE_PUSH_MS + 1000);
  return () => {
    come.cancel();
    end();
  };
}

/** Puts the page's box back as it is between pushes. */
function resetPage(o: HTMLDivElement, el: HTMLDivElement): void {
  o.style.overflowX = "";
  el.style.flex = "";
  el.style.minHeight = "";
  el.style.height = "";
  el.style.background = "";
  el.style.boxShadow = "";
  el.style.position = "";
  el.style.zIndex = "";
}

/**
 * Forward navigation as a native push: the new page slides in from the
 * right (PAGE_PUSH_MS) over the page it replaces, which moves a little to
 * the left and dims under it, while the header and floating buttons
 * (outside this wrapper, in AppChrome) stay put. What moves off is a
 * static, inert copy of the old page (copyPage), removed when the push
 * ends. The new page is opaque for the height of the screen and has a short
 * shadow on its leading edge, so the push reads even when both pages are
 * mostly black. Without a copy (too big, or it would have been of the new
 * page) the new page slides in alone, edge and all.
 *
 * A tapped link starts the push at the tap (pushOnTap): the copy moves off
 * and an empty panel slides in at once, while the navigation hold keeps the
 * old page in React's tree until the new one is in; when it commits, mid-
 * slide as a rule, it takes the panel's place and finishes the same slide
 * (its animation shares the panel's start time). A slide that ends first
 * leaves the empty panel in place until the page (or, after the hold, its
 * skeleton) commits. Back, a navigation that never commits, or a commit
 * that isn't this push calls it off: panel and copy go, the page shows as
 * it was (or the new page shows without the slide).
 *
 * Push, not traverse: Next writes the address in the same commit as the new
 * page (history.pushState for a push, replaceState otherwise), before any
 * layout effect, and (Next 15.5) before that commit takes the old page out
 * of the document. A patched pushState notes where it went and (for a push
 * not started by a tap) copies the page still on screen; the layout effect
 * for the new pathname animates only if that matches, and uses that copy
 * only if the elements it copied have left the document since (if they
 * haven't, it copied the new page). Back/forward (the iOS edge swipe, which
 * brings its own animation, browser back, history.back) fire popstate and
 * never call pushState, so they never animate (popstate also drops any copy
 * and calls off a tapped push); nor do router.replace, query-only changes,
 * #hash links within the page (they scroll), reduced motion, a locked page
 * (a sheet open) or (unless the tap already started it) a page that isn't
 * at the top when it commits, nor with a mouse or trackpad (NO_SLIDE). A #hash link to another page is a push like
 * any other; a page that scrolls to its anchor mid-slide (/activity) keeps
 * the slide's box at the bottom of the screen.
 *
 * Runs in the commit's layout phase, after Next has scrolled the new page to
 * the top and before it paints, so nothing waits on it and the old page
 * itself never shows again (behind the copy, its scroll going back to the
 * top isn't seen). While it runs the page's box ends at the bottom of the
 * screen (a transformed box re-anchors position: fixed children, the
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
    if (outer.current && inner.current) mountedWrapper = { o: outer.current, el: inner.current };
    const h = window.history;
    const prev = h.pushState;
    const ours: History["pushState"] = (data, unused, url) => {
      pushedTo = null;
      leaving = null;
      // A push is never the page a pop waits for.
      dropPop();
      if (url != null) {
        try {
          const to = new URL(url, window.location.href);
          // A #hash on another page is still a push (the home Activity
          // cards open /activity#<entry>); only one on this page scrolls.
          if (to.origin === window.location.origin && !samePath(to.pathname, window.location.pathname)) {
            pushedTo = to.pathname;
            const el = inner.current;
            if (!early && el && !NO_PUSH.has(to.pathname) && canAnimate(el)) leaving = copyPage(el);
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
      cancelEarly();
      dropCopy.current();
      // The Back button's own back: the pop goes on to the commit. Any
      // other (a second one, or one with no Back tap waiting) drops it.
      if (pop && !pop.popped) pop.popped = true;
      else dropPop();
    };
    window.addEventListener("popstate", onPop);
    // Back to this page from the browser's page cache: nothing of a push.
    window.addEventListener("pageshow", cancelEarly);
    return () => {
      if (h.pushState === ours) h.pushState = prev;
      window.removeEventListener("popstate", onPop);
      window.removeEventListener("pageshow", cancelEarly);
      dropPop();
      cancelEarly();
      mountedWrapper = null;
    };
  }, []);

  useLayoutEffect(() => {
    if (!PAGE_PUSH || shown.current === pathname) return;
    shown.current = pathname;
    const p = pop;
    pop = null;
    if (p) {
      window.clearTimeout(p.failsafe);
      const o = outer.current;
      const el = inner.current;
      if (p.popped && samePath(p.to, pathname) && o && el && canAnimate(el)) {
        pushedTo = null;
        leaving = null;
        return runPop(p, o, el);
      }
      p.box.remove();
      if (el) el.style.visibility = "";
    }
    const target = pushedTo;
    const snap = leaving;
    // A push the tap started: this commit finishes it or calls it off.
    const e = early;
    early = null;
    if (e) window.clearTimeout(e.failsafe);
    pushedTo = null;
    leaving = null;
    const o = outer.current;
    const el = inner.current;
    const callOff = () => {
      if (!e) return;
      dropEarly(e);
      pushing = false;
      window.dispatchEvent(new Event(PAGE_PUSH_END));
    };
    if (!target || !samePath(target, pathname) || !o || !el) return callOff();
    if (NO_PUSH.has(pathname)) return callOff();
    if (typeof el.animate !== "function" || !CSS.supports("overflow", "clip")) return callOff();
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return callOff();
    if (window.matchMedia(NO_SLIDE).matches) return callOff();
    if ((!e && window.scrollY > 1) || document.body.style.position === "fixed") return callOff();

    el.style.visibility = "";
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

    // The page being left: the tap's copy, already moving off; or one taken
    // in pushState, if what it copied has left the document.
    let copy: HTMLDivElement | null = null;
    let leave: Animation | null = null;
    if (e) {
      copy = e.box;
      leave = e.leave;
    } else if (snap && snap.sources.every((n) => !n.isConnected)) {
      copy = snap.box;
      o.parentNode?.insertBefore(copy, o);
      for (const [from, to] of snap.scrolls) {
        to.scrollLeft = from.scrollLeft;
        to.scrollTop = from.scrollTop;
      }
      leave = moveOff(copy);
    }
    const removeCopy = () => {
      leave?.cancel();
      copy?.remove();
      copy = null;
    };
    dropCopy.current = removeCopy;

    pushing = true;
    const anim = el.animate(SLIDE_IN, { duration: PAGE_PUSH_MS, easing: EASING });
    if (e) {
      // Carry on the panel's slide: same start, so the page lands exactly
      // where the panel is, then the panel goes.
      if (e.slide.startTime !== null) anim.startTime = e.slide.startTime;
      else anim.currentTime = Number(e.slide.currentTime ?? 0);
      e.slide.cancel();
      e.panel.remove();
    }
    let ended = false;
    let failsafe = 0;
    const end = () => {
      if (ended) return;
      ended = true;
      window.clearTimeout(failsafe);
      window.removeEventListener("scroll", onScroll);
      removeCopy();
      dropCopy.current = () => {};
      resetPage(o, el);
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
