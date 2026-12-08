"use client";

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { showToast } from "@/components/Toaster";
import { CheckIcon, LogPill, iconsFootprint } from "@/components/WatchedMarkers";
import { useEpisodeLog, type EpisodeLogProps } from "@/components/EpisodeActions";
import FavoriteButton from "@/components/FavoriteButton";
import type { FavoriteSubject } from "@/lib/favorites";

// The episode page's title block (breadcrumb, title, date) with the log
// control and a Share button on its right. The log control is a small white
// pill with a "+" in it, level with the title's first line; when the episode
// is watched a green "✓ Watched" sits on the breadcrumb's line above it,
// right-aligned over the pill and the Share icon. The Share icon sits either
// to the left of the pill or under it:
//
// - "inline": the icon beside the pill. Chosen whenever that costs the title
//   no extra line.
// - "stacked": the icon beside the pill would make the title wrap (or wrap
//   once more), so it drops under the pill.
//
// The choice comes from a hidden single-line copy of the title (the element
// marked `data-title-probe` inside `children`), plus two throwaway wrapped
// copies of it laid out at the inline and stacked widths. None of those
// measurements depend on which layout is showing, so the choice can't
// oscillate. It is made in a layout effect, so on a client navigation (and
// when the control flips between its two states) it lands before the first
// paint; on a full load the server's guess (`initialPlacement`, from the
// title's length) shows until hydration and is only corrected when it was
// wrong, which can re-wrap the title once at hydration.

// The icons' layout footprint (Share, and the heart beside it when signed
// in; each 44px tap target is pulled in with negative margins) and the gaps
// around the log control; these must match the classes below.
const ROW_GAP = 12; // gap-3 between the title block and the right column
const INLINE_GAP = 12; // gap-3 between the icons and the log control

export interface EpisodeFavoriteProps {
  subject: FavoriteSubject;
  title: string;
  name: string;
  initial: boolean;
}

export type SharePlacement = "inline" | "stacked";

const ICON_STACKED = "-mx-[11px] -mb-[12px] px-[11px] pb-[12px] pt-[10px]";

// The height the probe's text takes wrapped at `width`, in the title's font.
function wrappedHeight(probe: HTMLElement, width: number): number {
  const host = probe.parentElement;
  if (!host || width <= 0) return Infinity;
  const copy = document.createElement("span");
  copy.textContent = probe.textContent;
  copy.style.cssText = `position:absolute;left:0;top:0;display:block;visibility:hidden;white-space:normal;overflow-wrap:break-word;width:${width}px`;
  host.appendChild(copy);
  const h = copy.getBoundingClientRect().height;
  copy.remove();
  return h;
}

export default function EpisodeTitleRow({
  children,
  log,
  shareTitle,
  sharePath,
  initialPlacement,
  favorite = null,
}: {
  children: ReactNode;
  // The episode's heart, left of Share; null (signed out) leaves it out.
  favorite?: EpisodeFavoriteProps | null;
  // null when signed out: no log control, just the Share icon.
  log: EpisodeLogProps | null;
  shareTitle: string;
  sharePath: string;
  initialPlacement: SharePlacement;
}) {
  const rowRef = useRef<HTMLDivElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const labelRef = useRef<HTMLSpanElement>(null);
  const [placement, setPlacement] = useState<SharePlacement>(initialPlacement);
  const { isWatched, open, dialog } = useEpisodeLog(log);
  const label = log ? `S${log.season}E${log.episode}` : "";
  const iconFootprint = iconsFootprint(favorite !== null);

  useLayoutEffect(() => {
    const row = rowRef.current;
    const probe = row?.querySelector<HTMLElement>("[data-title-probe]");
    if (!row || !probe) return;
    const measure = () => {
      const actionsWidth =
        actionsRef.current?.getBoundingClientRect().width ?? 0;
      const available = row.clientWidth - ROW_GAP;
      // The column is as wide as its widest line: the label's (when
      // watched), or the pill with or without the icon beside it.
      const labelWidth = isWatched
        ? (labelRef.current?.getBoundingClientRect().width ?? 0)
        : 0;
      const inlineWidth =
        available - Math.max(labelWidth, actionsWidth + INLINE_GAP + iconFootprint);
      const stackedWidth =
        available - Math.max(labelWidth, actionsWidth, iconFootprint);
      const needed = probe.getBoundingClientRect().width;
      // A pixel of slack: sub-pixel text widths must not tip a title that
      // only just fits into wrapping beside the icon.
      if (needed + 1 <= inlineWidth) return setPlacement("inline");
      const inlineHeight = wrappedHeight(probe, inlineWidth - 1);
      const stackedHeight = wrappedHeight(probe, stackedWidth);
      setPlacement(inlineHeight <= stackedHeight ? "inline" : "stacked");
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(row);
    ro.observe(probe); // web font swaps change the text's width
    if (actionsRef.current) ro.observe(actionsRef.current);
    return () => ro.disconnect();
  }, [isWatched, iconFootprint]);

  const inline = placement === "inline";

  return (
    <>
      {/* Top-aligned: the right column mirrors the title block's lines. Its
          first line (20px, the breadcrumb's) holds "✓ Watched" when watched
          and stays empty otherwise, so the pill sits level with the title's
          first line in both states; the Share icon is beside the pill, or
          under it when stacked. */}
      <div ref={rowRef} className="mt-4 flex items-start gap-3">
        <div className="min-w-0 flex-1">{children}</div>
        <div className="flex shrink-0 flex-col items-end">
          {log && (
            <span
              ref={labelRef}
              className={`flex h-5 items-center gap-1 whitespace-nowrap text-sm font-medium leading-5 text-green-300 ${
                isWatched ? "" : "invisible"
              }`}
              aria-hidden={!isWatched}
            >
              <CheckIcon className="h-3.5 w-3.5" />
              Watched
            </span>
          )}
          <div
            className={`flex ${log ? "mt-0.5" : ""} ${
              inline ? "flex-row-reverse items-center gap-3" : "flex-col items-end"
            }`}
          >
            <div ref={actionsRef}>
              {log && (
                // The vertical padding makes the pill's tap target 44px tall
                // and is pulled back in, so it takes no layout space.
                <button
                  type="button"
                  onClick={open}
                  aria-label={`${isWatched ? "Log again" : "Log"} ${label}`}
                  className="group -my-1.5 block py-1.5"
                >
                  <LogPill />
                </button>
              )}
            </div>
            {/* 44px tap targets pulled in. Stacked: under the pill, their
                tap targets starting where the pill's ends. */}
            <div className="flex items-center gap-4">
              {favorite && (
                <FavoriteButton
                  subject={favorite.subject}
                  title={favorite.title}
                  name={favorite.name}
                  initial={favorite.initial}
                  className={inline ? "-m-[11px] p-[11px]" : ICON_STACKED}
                />
              )}
              <ShareButton
                title={shareTitle}
                path={sharePath}
                className={inline ? "-m-[11px] p-[11px]" : ICON_STACKED}
              />
            </div>
          </div>
        </div>
      </div>
      {dialog}
    </>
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
