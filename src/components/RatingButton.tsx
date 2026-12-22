"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import RatingSheet, {
  PENDING_RATING_KEY,
  type PendingRating,
  type RatingValue,
} from "@/components/RatingSheet";
import { StarRow } from "@/components/Stars";
import { StarIcon } from "@/components/ui/icons/StarIcon";
import { onRateRequest } from "@/lib/client/rateRequests";
import { ratingRkey, starsLabel, type RatingSubject } from "@/lib/ratings";

/**
 * The rating control on a show or season page, beside the heart: "Log"
 * ("Review" once every aired episode is logged: the sheet then has no
 * dates) with a star outline until it has stars (a review or a date alone keeps
 * it), then your stars; a tap opens the rating
 * sheet (editing, clearing). Registers itself for "Rate season" requests
 * (src/lib/client/rateRequests.ts) and reopens a draft brought back from a
 * sign-in round trip. A 44px tap target, pulled back in like the heart's.
 */
export default function RatingButton({
  subject,
  title,
  subtitle,
  initial,
  favorite,
  remaining = 0,
  airDate = null,
  done = false,
  marking,
}: {
  subject: RatingSubject;
  title: string;
  subtitle: string | null;
  initial: RatingValue | null;
  favorite: boolean;
  remaining?: number;
  // Seasons: the last aired episode's air date (the date picker's Air date).
  airDate?: string | null;
  // Every aired regular episode logged: "Review", and a sheet without dates.
  done?: boolean;
  // Shows: "Log", and "Mark seasons watched" in the sheet (RatingSheet);
  // lastAirDate: the show's last aired episode's (the picker's Air date).
  marking?: { seasonLabels: number[]; lastAirDate?: string | null };
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<PendingRating["draft"] | undefined>(
    undefined
  );
  const key = ratingRkey(subject);
  const resumed = useRef(false);

  useEffect(() => onRateRequest(key, () => setOpen(true)), [key]);

  // Back from "Sign in again" with an unsaved rating of this subject: reopen it.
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

  const name =
    subject.season === null ? title : `${title} ${subtitle ?? ""}`.trim();

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={
          initial?.rating
            ? `Your rating of ${name}: ${starsLabel(initial.rating)} stars. Edit`
            : `${done ? "Review" : "Log"} ${name}`
        }
        className="-m-[11px] flex shrink-0 items-center gap-1.5 p-[11px] text-sm text-gray-400 transition-colors hover:text-gray-200 active:opacity-70"
        data-rating-button
      >
        {initial?.rating ? (
          <StarRow value={initial.rating} size={16} gap={1} />
        ) : (
          <>
            <StarIcon size={22} className="block text-gray-500" />
            <span>{done ? "Review" : "Log"}</span>
          </>
        )}
      </button>
      {/* Portaled: the header controls sit inside transformed / stacked
          boxes (the watchlist control), which would trap a fixed sheet. */}
      {open &&
        createPortal(
          <RatingSheet
            subject={subject}
            title={title}
            subtitle={subtitle}
            initial={initial}
            favorite={favorite}
            remaining={remaining}
            airDate={airDate}
            done={done}
            marking={marking}
            draft={draft}
            onClose={() => {
              setOpen(false);
              setDraft(undefined);
            }}
          />,
          document.body
        )}
    </>
  );
}
