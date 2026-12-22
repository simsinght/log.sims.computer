"use client";

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { LogPill, iconsFootprint } from "@/components/WatchedMarkers";
import { CheckIcon } from "@/components/ui/icons/CheckIcon";
import { useEpisodeLog, type EpisodeLogProps } from "@/components/EpisodeActions";
import FavoriteButton from "@/components/FavoriteButton";
import type { FavoriteSubject } from "@/lib/favorites";

// The episode page's title block (title and the date line under it; the
// breadcrumb is over the hero's fade, the page's) with the log control and
// the heart on its right (Share is on the hero too). The log control is a
// small white pill with a "+" in it, level with the title's first line; when
// the episode is watched a green "✓ Watched" ends the date line (`meta`).
// The heart sits either to the left of the pill or under it:
//
// - "inline": the heart beside the pill. Chosen whenever that costs the
//   title no extra line.
// - "stacked": the heart beside the pill would make the title wrap (or wrap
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

// The heart's layout footprint (signed in only; its 44px tap target is
// pulled in with negative margins) and the gaps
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
  meta = null,
  scoreLine = null,
  log,
  initialPlacement,
  favorite = null,
}: {
  // The title (with its data-title-probe).
  children: ReactNode;
  // The date line's own items (air date and runtime, who watched it); the
  // line also gets "✓ Watched" when watched, and is left out when empty.
  meta?: ReactNode;
  // TMDB's score for the episode (src/lib/tmdbScore.ts), its own quiet line
  // under the date line; null for none.
  scoreLine?: string | null;
  // The episode's heart, beside the pill; null (signed out) leaves it out.
  favorite?: EpisodeFavoriteProps | null;
  // null when signed out: no log control (and no right column at all).
  log: EpisodeLogProps | null;
  initialPlacement: SharePlacement;
}) {
  const rowRef = useRef<HTMLDivElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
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
      // The column is as wide as its widest line: the pill with or without
      // the heart beside it.
      const inlineWidth = available - (actionsWidth + INLINE_GAP + iconFootprint);
      const stackedWidth = available - Math.max(actionsWidth, iconFootprint);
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
  }, [iconFootprint]);

  const inline = placement === "inline";

  return (
    <>
      {/* Top-aligned: the pill sits level with the title's first line; the
          heart is beside the pill, or under it when stacked. */}
      <div ref={rowRef} className="mt-2 flex items-start gap-3">
        <div className="min-w-0 flex-1">
          {children}
          {(meta || isWatched) && (
            <div className="mt-1 flex min-h-5 items-center gap-3">
              {meta}
              {isWatched && (
                <span className="flex items-center gap-1 whitespace-nowrap text-sm font-medium text-green-300">
                  <CheckIcon strokeWidth={3} className="h-3.5 w-3.5" />
                  Watched
                </span>
              )}
            </div>
          )}
          {scoreLine && (
            <p className="text-sm text-gray-500" data-tmdb-score>
              {scoreLine}
            </p>
          )}
        </div>
        {(log || favorite) && (
          <div className="flex shrink-0 flex-col items-end">
            <div
              className={`flex ${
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
              {/* A 44px tap target pulled in. Stacked: under the pill, its
                  tap target starting where the pill's ends. */}
              {favorite && (
                <FavoriteButton
                  subject={favorite.subject}
                  title={favorite.title}
                  name={favorite.name}
                  initial={favorite.initial}
                  className={inline ? "-m-[11px] p-[11px]" : ICON_STACKED}
                />
              )}
            </div>
          </div>
        )}
      </div>
      {dialog}
    </>
  );
}
