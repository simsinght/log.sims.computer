"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import ShowLogSheet from "@/components/ShowLogSheet";
import { PENDING_RATING_KEY, type PendingRating, type RatingValue } from "@/components/RatingSheet";
import { StarRow } from "@/components/Stars";
import { StarIcon } from "@/components/ui/icons/StarIcon";
import { ratingRkey, starsLabel } from "@/lib/ratings";

/**
 * The show page's control beside the heart: "Log" (a star outline) until the
 * show is rated, then your stars; a tap opens the show's Log sheet
 * (ShowLogSheet: rate it, mark it watched through a season). Reopens a
 * rating draft brought back from a sign-in round trip, as RatingButton does
 * on season pages. A 44px tap target, pulled back in like the heart's.
 */
export default function ShowLogButton({
  tmdbId,
  title,
  year,
  ended,
  seasonLabels,
  initial,
  favorite,
}: {
  tmdbId: number;
  title: string;
  year: string | null;
  ended: boolean;
  seasonLabels: number[];
  initial: RatingValue | null;
  favorite: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<PendingRating["draft"] | undefined>(undefined);
  const key = ratingRkey({ tmdbId, season: null, episode: null });
  const resumed = useRef(false);

  useEffect(() => {
    if (resumed.current) return;
    resumed.current = true;
    try {
      const raw = window.sessionStorage.getItem(PENDING_RATING_KEY);
      if (!raw) return;
      const pending = JSON.parse(raw) as PendingRating;
      if (pending?.key !== key) return;
      window.sessionStorage.removeItem(PENDING_RATING_KEY);
      setDraft(pending.draft);
      setOpen(true);
    } catch {
      // storage unavailable or unreadable: nothing to bring back
    }
  }, [key]);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={initial ? `Your rating of ${title}: ${starsLabel(initial.rating)} stars. Log or edit` : `Log ${title}`}
        className="-m-[11px] flex shrink-0 items-center gap-1.5 p-[11px] text-sm text-gray-400 transition-colors hover:text-gray-200 active:opacity-70"
        data-rating-button
        data-show-log-button
      >
        {initial ? (
          <StarRow value={initial.rating} size={16} gap={1} />
        ) : (
          <>
            <StarIcon size={22} className="block text-gray-500" />
            <span>Log</span>
          </>
        )}
      </button>
      {/* Portaled: the header controls sit inside transformed / stacked
          boxes, which would trap a fixed sheet. */}
      {open &&
        createPortal(
          <ShowLogSheet
            tmdbId={tmdbId}
            title={title}
            year={year}
            ended={ended}
            seasonLabels={seasonLabels}
            initial={initial}
            favorite={favorite}
            draft={draft}
            onClose={() => {
              setOpen(false);
              setDraft(undefined);
            }}
          />,
          document.body,
        )}
    </>
  );
}
