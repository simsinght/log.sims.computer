"use client";

import { NAV_TUCKED_ATTR } from "@/lib/client/tuckNav";
import { useEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { bottomLift } from "@/lib/client/bottomLift";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useOpenSearch } from "@/components/SearchOverlay";
import { HomeIcon } from "@/components/ui/icons/HomeIcon";
import { ProfileIcon } from "@/components/ui/icons/ProfileIcon";
import { SearchIcon } from "@/components/ui/icons/SearchIcon";
import { SettingsIcon } from "@/components/ui/icons/SettingsIcon";

/**
 * The phone's floating corner, bottom-right (AppChrome places it):
 *
 * - home: Search, with the profile icon up and to the right of it;
 * - /profile: Home, with Settings where home has the profile icon, so the
 *   same corner spot is "profile" on home and "settings" on the profile;
 * - every other signed-in page (but /search, which has its own Close button
 *   in that spot): Home alone;
 * - /history (and any page with its bottom bar: someone else's full history,
 *   src/lib/client/historyBar.ts): no button; the page's own bottom bar (search field +
 *   Filters, HistoryControls) has the bottom row, and the header wordmark
 *   goes home. Only the marker stays, for the body padding.
 * - /note/…: the same, for the reply composer fixed at the bottom
 *   (NoteReplies; the page keeps its own room for it).
 *
 * The look: frosted glass (a faint tint over a blur of what passes beneath that
 * takes on its colour but never goes white, a dark halo behind the icon; a hairline rim, a soft shadow; .glass-float in globals.css, shared with
 * /history's bar), the same on both buttons, so they read over posters. Sizes and spots are the old pair's: a 56px main button
 * 1.5rem in from the edges, and a 40px corner one (48px tap ring) centred
 * 14px right of and 58px above it. Pages clear the stack with body padding
 * (globals.css, keyed on data-floating-nav), the install banner sits above
 * it (stackClearance), and off the home screen it tucks away while the page
 * scrolls down and while a text field has focus (the keyboard is up).
 * The Back button at the top left (BackButton.tsx) is the corner button's
 * twin and tucks with the stack.
 */

export type FloatingNavPage = "home" | "profile" | "history" | "note" | "other";

/** How far above the bottom safe area the stack's top edge sits (on /history, the bar's: 48px at 1.5rem). */
export function stackClearance(page: FloatingNavPage): string {
  if (page === "history" || page === "note") return "4.5rem";
  return page === "other" ? "5rem" : "8.5rem";
}

// Opens the search overlay and focuses its field inside the tap, so iOS
// raises the keyboard (see SearchOverlay); /search's (empty) payload is
// fetched ahead of the tap (when the button is shown) so the URL lands fast.
function useSearchButton(shown: boolean) {
  const router = useRouter();
  useEffect(() => {
    if (shown) router.prefetch("/search");
  }, [router, shown]);
  return useOpenSearch();
}

function isEditable(el: Element | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  if (el instanceof HTMLInputElement) {
    return !["button", "submit", "reset", "checkbox", "radio", "range", "file", "image", "color"].includes(el.type);
  }
  return (el as HTMLElement).isContentEditable === true;
}

/**
 * Tucked away: while a text field has focus (the iOS keyboard would leave a
 * fixed button floating mid-screen or behind it), and, when `onScroll`, while
 * the page scrolls down (rows' own right-edge controls pass under the corner).
 * Back on any scroll up, and at the very bottom, which the body padding
 * clears. Also while a page asks (useTuckFloatingNav: an edit mode whose rows
 * have their own controls at the right edge).
 */
export function useTucked(onScroll: boolean): boolean {
  const [typing, setTyping] = useState(false);
  const [asked, setAsked] = useState(false);

  useEffect(() => {
    const el = document.documentElement;
    const read = () => setAsked(el.hasAttribute(NAV_TUCKED_ATTR));
    read();
    const mo = new MutationObserver(read);
    mo.observe(el, { attributes: true, attributeFilter: [NAV_TUCKED_ATTR] });
    return () => mo.disconnect();
  }, []);
  const [scrolledAway, setScrolledAway] = useState(false);

  useEffect(() => {
    const update = () => setTyping(isEditable(document.activeElement));
    // focusout fires before focus lands on the next element.
    const later = () => setTimeout(update, 0);
    update();
    document.addEventListener("focusin", update);
    document.addEventListener("focusout", later);
    return () => {
      document.removeEventListener("focusin", update);
      document.removeEventListener("focusout", later);
    };
  }, []);

  useEffect(() => {
    setScrolledAway(false);
    if (!onScroll) return;
    let last = window.scrollY;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const y = window.scrollY;
      const atBottom =
        window.innerHeight + y >= document.documentElement.scrollHeight - 8;
      if (atBottom || y < 64) setScrolledAway(false);
      else if (y > last + 6) setScrolledAway(true);
      else if (y < last - 6) setScrolledAway(false);
      last = y;
    };
    const onScrollEvent = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    window.addEventListener("scroll", onScrollEvent, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScrollEvent);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [onScroll]);

  return typing || scrolledAway || asked;
}

/**
 * The lift (src/lib/client/bottomLift.ts) that keeps the stack on screen when
 * the installed iPhone app comes back from an external link's Safari sheet
 * with a layout viewport taller than the screen. Measured from a fixed
 * bottom:0 probe on every event that can change or reveal it (scroll,
 * resizes, the visual viewport, coming back to the foreground), so it heals
 * itself; 0 everywhere else.
 */
function useBottomLift(probe: RefObject<HTMLDivElement | null>): number {
  const [lift, setLift] = useState(0);
  useEffect(() => {
    let frame = 0;
    const measure = () => {
      frame = 0;
      const el = probe.current;
      if (!el) return;
      const standalone =
        window.matchMedia("(display-mode: standalone)").matches ||
        (navigator as Navigator & { standalone?: boolean }).standalone === true;
      const type = screen.orientation?.type;
      const landscape = type ? type.startsWith("landscape") : window.innerWidth > window.innerHeight;
      setLift(
        bottomLift({
          probeTop: el.getBoundingClientRect().top,
          screenWidth: screen.width,
          screenHeight: screen.height,
          landscape,
          standalone,
        }),
      );
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") schedule();
    };
    const vv = window.visualViewport;
    schedule();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    window.addEventListener("pageshow", schedule);
    window.addEventListener("focus", schedule);
    document.addEventListener("visibilitychange", onVisibility);
    vv?.addEventListener("resize", schedule);
    vv?.addEventListener("scroll", schedule);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("pageshow", schedule);
      window.removeEventListener("focus", schedule);
      document.removeEventListener("visibilitychange", onVisibility);
      vv?.removeEventListener("resize", schedule);
      vv?.removeEventListener("scroll", schedule);
    };
  }, [probe]);
  return lift;
}

// Both read --bottom-lift (useBottomLift), set on the stack's wrapper.
const MAIN_POSITION = {
  right: "calc(1.5rem + env(safe-area-inset-right))",
  bottom: "calc(1.5rem + env(safe-area-inset-bottom) + var(--bottom-lift, 0px))",
};
const CORNER_POSITION = {
  right: "calc(18px + env(safe-area-inset-right))",
  bottom: "calc(90px + env(safe-area-inset-bottom) + var(--bottom-lift, 0px))",
};

// The fade sits on each button, not on a wrapper: iOS skips a
// backdrop-filter under a translucent ancestor until its fade ends.
const buttonClass =
  "glass-float glass-float-icon fixed z-50 flex items-center justify-center rounded-full transition-[opacity,transform] duration-200 motion-reduce:transition-none";
const mainClass = `${buttonClass} h-14 w-14 hover:scale-105 active:scale-95`;
// The 40px corner button (48px tap ring); the Back button (BackButton.tsx) is the same.
export const cornerClass = `${buttonClass} h-10 w-10 before:absolute before:-inset-1 before:content-[''] active:scale-95`;

export default function FloatingNav({ page }: { page: FloatingNavPage }) {
  const openSearch = useSearchButton(page === "home");
  const tucked = useTucked(page !== "home");
  const fade = tucked ? "pointer-events-none opacity-0" : "opacity-100";
  const probe = useRef<HTMLDivElement>(null);
  const lift = useBottomLift(probe);

  if (page === "history" || page === "note") return <div data-floating-nav={page} />;

  return (
    <div
      data-floating-nav={page}
      aria-hidden={tucked || undefined}
      style={lift ? ({ "--bottom-lift": `${lift}px` } as CSSProperties) : undefined}
    >
      <div ref={probe} aria-hidden className="pointer-events-none fixed bottom-0 left-0 h-0 w-0" />
      {page === "home" ? (
        <button
          type="button"
          onClick={openSearch}
          aria-label="Search"
          className={`${mainClass} ${fade}`}
          style={MAIN_POSITION}
        >
          <SearchIcon className="h-6 w-6" />
        </button>
      ) : (
        <Link
          href="/"
          aria-label="Home"
          tabIndex={tucked ? -1 : undefined}
          className={`${mainClass} ${fade}`}
          style={MAIN_POSITION}
        >
          <HomeIcon className="h-6 w-6" />
        </Link>
      )}
      {page === "home" && (
        <Link
          href="/profile"
          prefetch={false}
          aria-label="Profile"
          className={`${cornerClass} ${fade}`}
          style={CORNER_POSITION}
        >
          <ProfileIcon className="h-5 w-5" />
        </Link>
      )}
      {page === "profile" && (
        <Link
          href="/settings"
          prefetch={false}
          aria-label="Settings"
          tabIndex={tucked ? -1 : undefined}
          className={`${cornerClass} ${fade}`}
          style={CORNER_POSITION}
        >
          <SettingsIcon className="h-5 w-5" />
        </Link>
      )}
    </div>
  );
}
