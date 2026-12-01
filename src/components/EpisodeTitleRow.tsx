"use client";

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { showToast } from "@/components/Toaster";

// The episode page's title block (breadcrumb, title, date) with the Log control
// on its right and a Share button that sits either beside the Log control or
// under it:
//
// - "inline": the title fits on one line even with the share icon beside the
//   Log control, so the icon goes there, on the same row.
// - "stacked": it doesn't, so the icon drops under the Log control (lining up
//   with the title's second line) and the title keeps the width it would have
//   without the icon.
//
// The choice comes from a hidden single-line copy of the title (the element
// marked `data-title-probe` inside `children`) measured against the width the
// title would get in the inline layout. None of those measurements depend on
// which layout is showing, so the choice can't oscillate. It is made in a layout
// effect, so on a client navigation it lands before the first paint; on a full
// load the server's guess (`initialPlacement`, from the title's length) shows
// until hydration and is only corrected when it was wrong. A stacked icon takes
// no width from the title column, so a title never re-wraps when the stacked
// placement replaces an inline guess.

// The share icon's layout footprint (its 44px tap target is pulled in with
// negative margins) and the gaps around the Log control; these must match the
// classes below.
const ICON_FOOTPRINT = 22;
const ROW_GAP = 12; // gap-3 between the title block and the right column
const INLINE_GAP = 12; // gap-3 between the share icon and the Log control

export type SharePlacement = "inline" | "stacked";

export default function EpisodeTitleRow({
  children,
  actions,
  shareTitle,
  sharePath,
  initialPlacement,
}: {
  children: ReactNode;
  actions: ReactNode;
  shareTitle: string;
  sharePath: string;
  initialPlacement: SharePlacement;
}) {
  const rowRef = useRef<HTMLDivElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<SharePlacement>(initialPlacement);

  useLayoutEffect(() => {
    const row = rowRef.current;
    const probe = row?.querySelector<HTMLElement>("[data-title-probe]");
    if (!row || !probe) return;
    const measure = () => {
      const actionsWidth = actionsRef.current?.getBoundingClientRect().width ?? 0;
      const titleWidth =
        row.clientWidth -
        ROW_GAP -
        actionsWidth -
        INLINE_GAP -
        ICON_FOOTPRINT;
      const needed = probe.getBoundingClientRect().width;
      // A pixel of slack: sub-pixel text widths must not tip a title that
      // only just fits into wrapping beside the icon.
      setPlacement(needed + 1 <= titleWidth ? "inline" : "stacked");
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(row);
    ro.observe(probe); // web font swaps change the text's width
    if (actionsRef.current) ro.observe(actionsRef.current); // Log -> Watched
    return () => ro.disconnect();
  }, []);

  const inline = placement === "inline";

  return (
    <div ref={rowRef} className="mt-4 flex items-center gap-3">
      <div className="min-w-0 flex-1">{children}</div>
      {/* Stacked: the pill, then the icon 3px under it; the icon's 44px tap
          target starts at the pill's bottom edge and its extra height hangs
          below without taking layout space (the 69px column stays shorter than
          the title block, so the row's height doesn't change). */}
      <div
        className={`flex shrink-0 ${
          inline ? "flex-row-reverse items-center gap-3" : "flex-col items-end"
        }`}
      >
        <div ref={actionsRef}>{actions}</div>
        <ShareButton
          title={shareTitle}
          path={sharePath}
          className={
            inline
              ? "-m-[11px] p-[11px]"
              : "-mx-[11px] -mb-[19px] px-[11px] pb-[19px] pt-[3px]"
          }
        />
      </div>
    </div>
  );
}

function ShareButton({
  title,
  path,
  className,
}: {
  title: string;
  path: string;
  className: string;
}) {
  const share = async () => {
    const url = new URL(path, window.location.origin).href;
    if (typeof navigator.share === "function") {
      try {
        await navigator.share({ title, text: title, url });
      } catch (err) {
        // Dismissing the sheet rejects with AbortError: nothing to report.
        if ((err as Error)?.name !== "AbortError") {
          showToast("Couldn't open the share sheet", "warning");
        }
      }
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      showToast("Link copied");
    } catch {
      showToast("Couldn't copy the link", "warning");
    }
  };

  return (
    <button
      type="button"
      aria-label="Share"
      onClick={share}
      className={`text-gray-500 transition-colors hover:text-gray-300 active:text-gray-200 ${className}`}
    >
      <svg
        width="22"
        height="22"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className="block"
      >
        <path d="M8.5 9.5H7a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-8a2 2 0 0 0-2-2h-1.5" />
        <path d="M12 2.5v12.5" />
        <path d="M8.5 6 12 2.5 15.5 6" />
      </svg>
    </button>
  );
}
