"use client";

import { mainClass, useTucked } from "@/components/FloatingNav";
import { ChevronLeftIcon } from "@/components/ui/icons/ChevronLeftIcon";
import { BACK_PLACEMENT, type BackPlacement } from "@/lib/client/backButton";
import { useHistoryBack } from "@/lib/useHistoryBack";

/**
 * Phones: a round glass Back button at the top left, the floating Home
 * button's twin (same 56px glass disc, 1.5rem in from the left edge as Home
 * is from the right, the same tucking while the page scrolls down or a field
 * has focus). For anyone who doesn't know the iOS edge swipe. Back in
 * history with the scroll put back as any back does (no animation of its
 * own; the press shrinks it like Home), or home when there is no page of
 * ours behind this one (useHistoryBack). AppChrome shows it on every page but
 * the home, /search and /welcome (backButtonShown), signed in or out.
 *
 * Placement (BACK_PLACEMENT, src/lib/client/backButton.ts): "under" sits it
 * just under the wordmark, its top 32px into the header row (over the tail
 * of the "g"), its foot at the top of the page titles' line box; "cover"
 * centres it on the header row over the wordmark, which hides
 * (globals.css, keyed on data-back-button). Above the page's own top layers
 * (titles, profile badges: up to z-60), below the
 * status-bar strip (65), the hold menu (70), sheets and the lightbox (100).
 */

const TOP: Record<BackPlacement, string> = {
  under: "calc(var(--sat) + 32px)",
  cover: "var(--sat)",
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
        className={`${mainClass} !z-[61] ${fade}`}
        style={{ left: "calc(1.5rem + env(safe-area-inset-left))", top: TOP[placement] }}
      >
        <ChevronLeftIcon className="h-6 w-6" />
      </button>
    </div>
  );
}
