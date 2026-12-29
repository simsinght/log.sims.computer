"use client";

import { cornerClass, useTucked } from "@/components/FloatingNav";
import { ChevronLeftIcon } from "@/components/ui/icons/ChevronLeftIcon";
import { BACK_PLACEMENT, type BackPlacement } from "@/lib/client/backButton";
import { useHistoryBack } from "@/lib/useHistoryBack";

/**
 * Phones: a round glass Back button at the top left, as wide as the "tvlog"
 * wordmark (41px): the floating corner button's twin (the 40px glass disc
 * with its 48px tap ring, a 20px icon, the same tucking as the stack while
 * the page scrolls down or a field has focus), its left edge on the
 * wordmark's. For anyone who doesn't know the iOS edge swipe. Back in history
 * with the scroll put back as any back does (no animation of its own; the
 * press shrinks it), or home when there is no page of ours behind this one
 * (useHistoryBack). AppChrome shows it on every page but the home, /search,
 * /welcome and /install (backButtonShown), signed in or out.
 *
 * Placement (BACK_PLACEMENT, src/lib/client/backButton.ts): "under" sits it
 * just under the wordmark (the header row's 56px with the mark's letters
 * centred at 28px), overlapping the foot of the letters by a few px; "cover"
 * centres it on the wordmark, which hides (globals.css, keyed on
 * data-back-button). Above the page's own top layers (titles, profile
 * badges: up to z-60), below the status-bar strip (65), the hold menu (70),
 * sheets and the lightbox (100).
 */

const TOP: Record<BackPlacement, string> = {
  under: "calc(var(--sat) + 30px)",
  cover: "calc(var(--sat) + 8px)",
};

export default function BackButton({ placement = BACK_PLACEMENT }: { placement?: BackPlacement }) {
  const back = useHistoryBack();
  const tucked = useTucked(true);
  const fade = tucked ? "pointer-events-none opacity-0" : "opacity-100";

  return (
    <div data-back-button={placement} aria-hidden={tucked || undefined}>
      <button
        type="button"
        onClick={back}
        aria-label="Back"
        tabIndex={tucked ? -1 : undefined}
        className={`${cornerClass} !z-[61] ${fade}`}
        style={{ left: "1rem", top: TOP[placement] }}
      >
        <ChevronLeftIcon className="h-5 w-5" />
      </button>
    </div>
  );
}
