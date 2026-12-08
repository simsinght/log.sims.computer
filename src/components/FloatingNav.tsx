"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useOpenSearch } from "@/components/SearchOverlay";

/**
 * The phone's floating corner, bottom-right (AppChrome places it):
 *
 * - home: Search, with the profile icon up and to the right of it;
 * - /profile: Home, with Settings where home has the profile icon, so the
 *   same corner spot is "profile" on home and "settings" on the profile;
 * - every other signed-in page (but /search, which has its own Close button
 *   in that spot): Home alone;
 * - /history: no button; the page's own bottom bar (search field +
 *   Filters, HistoryControls) has the bottom row, and the header wordmark
 *   goes home. Only the marker stays, for the body padding.
 *
 * The look: frosted glass (a light tint over a blur of what passes beneath,
 * a hairline rim, a soft shadow; .glass-float in globals.css, shared with
 * /history's bar), the same on both buttons, so they read over posters. Sizes and spots are the old pair's: a 56px main button
 * 1.5rem in from the edges, and a 40px corner one (48px tap ring) centred
 * 14px right of and 58px above it. Pages clear the stack with body padding
 * (globals.css, keyed on data-floating-nav), the install banner sits above
 * it (stackClearance), and off the home screen it tucks away while the page
 * scrolls down and while a text field has focus (the keyboard is up).
 */

export type FloatingNavPage = "home" | "profile" | "history" | "other";

/** How far above the bottom safe area the stack's top edge sits (on /history, the bar's: 48px at 1.5rem). */
export function stackClearance(page: FloatingNavPage): string {
  if (page === "history") return "4.5rem";
  return page === "other" ? "5rem" : "8.5rem";
}

const iconProps = {
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
};

export function SearchIcon({ className }: { className?: string }) {
  return (
    <svg {...iconProps} strokeWidth="2" className={className}>
      <circle cx="11" cy="11" r="7" />
      <path d="m21 21-4.3-4.3" />
    </svg>
  );
}

export function HomeIcon({ className }: { className?: string }) {
  return (
    <svg {...iconProps} strokeWidth="2" className={className}>
      <path d="M3.5 11.2 12 4l8.5 7.2" />
      <path d="M6 9.5V20h12V9.5" />
      <path d="M10 20v-5.5h4V20" />
    </svg>
  );
}

export function ProfileIcon({ className }: { className?: string }) {
  return (
    <svg {...iconProps} strokeWidth="1.8" className={className}>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 20c0-3.5 3.6-6 8-6s8 2.5 8 6" />
    </svg>
  );
}

export function SettingsIcon({ className }: { className?: string }) {
  return (
    <svg {...iconProps} strokeWidth="1.8" className={className}>
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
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
 * clears.
 */
function useTucked(onScroll: boolean): boolean {
  const [typing, setTyping] = useState(false);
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

  return typing || scrolledAway;
}

const MAIN_POSITION = {
  right: "calc(1.5rem + env(safe-area-inset-right))",
  bottom: "calc(1.5rem + env(safe-area-inset-bottom))",
};
const CORNER_POSITION = {
  right: "calc(18px + env(safe-area-inset-right))",
  bottom: "calc(90px + env(safe-area-inset-bottom))",
};

// The fade sits on each button, not on a wrapper: iOS skips a
// backdrop-filter under a translucent ancestor until its fade ends.
const buttonClass =
  "glass-float fixed z-50 flex items-center justify-center rounded-full transition-[opacity,transform] duration-200 motion-reduce:transition-none";
const mainClass = `${buttonClass} h-14 w-14 hover:scale-105 active:scale-95`;
const cornerClass = `${buttonClass} h-10 w-10 before:absolute before:-inset-1 before:content-[''] active:scale-95`;

export default function FloatingNav({ page }: { page: FloatingNavPage }) {
  const openSearch = useSearchButton(page === "home");
  const tucked = useTucked(page !== "home");
  const fade = tucked ? "pointer-events-none opacity-0" : "opacity-100";

  if (page === "history") return <div data-floating-nav={page} />;

  return (
    <div data-floating-nav={page} aria-hidden={tucked || undefined}>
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
