"use client";

import { useCallback, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { showToast } from "@/components/Toaster";
import FavoriteButton from "@/components/FavoriteButton";
import { StarInput } from "@/components/Stars";
import WheelDatePicker, { type PickPrecision } from "@/components/WheelDatePicker";
import { Sheet, SheetClose, SheetHandle } from "@/components/ui/Sheet";
import { ChevronDownIcon } from "@/components/ui/icons/ChevronDownIcon";
import { apiFetch, readJson } from "@/lib/client/apiFetch";
import { dateRowLabel } from "@/lib/dateRowLabel";
import { MAX_REVIEW_GRAPHEMES, ratingRkey, starsLabel, type RatingSubject } from "@/lib/ratings";
import { toWatchWhen, type WatchPrecision } from "@/lib/watchDate";

/** A rating as the pages hand it to the sheet (plain, serialisable). */
export interface RatingValue {
  rating: number;
  // "" when none.
  finishedAt: string;
  finishedAtPrecision?: WatchPrecision;
  review: string | null;
}

// After "Sign in again" (a session from before ratings): the unsaved rating,
// reopened on return. Session storage, never the URL.
export const PENDING_RATING_KEY = "tvlog.pendingRating";

export interface PendingRating {
  key: string;
  draft: { rating: number; finished: { at: string; precision: WatchPrecision } | null; review: string; markRemaining: boolean };
}

const PRECISIONS = ["day", "month", "year"] as const;
const REVIEW_COUNT_FROM = MAX_REVIEW_GRAPHEMES - 100;

function graphemes(s: string): number {
  return Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(s)).length;
}

function plural(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

// The picker's wheels for a stored date: its own value, else this month.
function startDate(at: string | undefined): Date {
  const t = at ? Date.parse(at) : NaN;
  if (!Number.isNaN(t)) return new Date(t);
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12);
}

/**
 * The rating sheet for a show or a season (the log sheet's shell and looks):
 * five stars with halves, the heart (the subject's favorite, toggled at
 * once as everywhere), the finished date (Day / Month / Year; the Year
 * wheel's "Unknown" is no date), an optional review and, for a season with
 * unwatched aired episodes, "Mark remaining episodes watched" (off unless
 * ticked; logs them through the catch-up route's season scope, dated with
 * the finished date, or now when there is none). Save puts the one rating
 * record; "Clear rating" deletes it.
 */
export default function RatingSheet({
  subject,
  title,
  subtitle,
  initial,
  favorite,
  remaining = 0,
  draft,
  onClose,
}: {
  subject: RatingSubject;
  // The show's title.
  title: string;
  // "Season 2", or the show's year.
  subtitle: string | null;
  initial: RatingValue | null;
  // The heart's state (null: unknown, drawn disabled).
  favorite: boolean | null;
  // Aired, unwatched episodes of the season (seasons only).
  remaining?: number;
  // A draft brought back from a sign-in round trip.
  draft?: PendingRating["draft"];
  onClose: () => void;
}) {
  const router = useRouter();
  const panelRef = useRef<HTMLDivElement | null>(null);
  const headingId = useId();
  const dateId = useId();
  const reviewId = useId();
  const key = ratingRkey(subject);
  const isSeason = subject.season !== null;

  const [rating, setRating] = useState(draft?.rating ?? initial?.rating ?? 0);
  const initialFinished = draft
    ? draft.finished
    : initial?.finishedAt
      ? { at: initial.finishedAt, precision: initial.finishedAtPrecision }
      : null;
  const [finishedSet, setFinishedSet] = useState(Boolean(initialFinished));
  const [date, setDate] = useState<Date>(() => startDate(initialFinished?.at));
  // A stored exact date is shown at Day (the sheet offers no time).
  const [precision, setPrecision] = useState<WatchPrecision>(
    initialFinished ? (initialFinished.precision ?? "day") : "month",
  );
  const [dateOpen, setDateOpen] = useState(false);
  const [review, setReview] = useState(draft?.review ?? initial?.review ?? "");
  const [markRemaining, setMarkRemaining] = useState(draft?.markRemaining ?? false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reviewCount = graphemes(review.trim());
  const name = isSeason ? `${title} ${subtitle ?? ""}`.trim() : title;

  const onPickPrecision = useCallback((p: PickPrecision) => {
    if (p !== "exact") setPrecision(p);
  }, []);

  function finishedFields(): { finishedAt?: string; finishedAtPrecision?: WatchPrecision } {
    if (!finishedSet) return {};
    const w = toWatchWhen(date, precision);
    return { finishedAt: w.watchedAt, ...(w.watchedAtPrecision ? { finishedAtPrecision: w.watchedAtPrecision } : {}) };
  }

  function signInAgain(did: string) {
    try {
      const pending: PendingRating = {
        key,
        draft: { rating, finished: finishedSet ? { at: date.toISOString(), precision } : null, review, markRemaining },
      };
      window.sessionStorage.setItem(PENDING_RATING_KEY, JSON.stringify(pending));
    } catch {
      // the draft then just isn't brought back
    }
    const back = window.location.pathname + window.location.search;
    window.location.href = `/api/auth/login?handle=${encodeURIComponent(did)}&next=${encodeURIComponent(back)}`;
  }

  async function save() {
    if (!rating || busy) return;
    if (reviewCount > MAX_REVIEW_GRAPHEMES) {
      setError(`Reviews can be up to ${MAX_REVIEW_GRAPHEMES} characters.`);
      return;
    }
    setBusy(true);
    setError(null);
    const finished = finishedFields();
    try {
      const res = await apiFetch("/api/rating", {
        method: "PUT",
        json: { tmdbId: subject.tmdbId, ...(isSeason ? { season: subject.season } : {}), rating, ...finished, review, title },
      });
      const body = await readJson<{ did: string }>(res);
      if (res.status === 403 && body.reauth && body.did) {
        const did = body.did;
        showToast(body.error ?? "Sign in again to rate.", "warning", { label: "Sign in", run: () => signInAgain(did) });
        return;
      }
      if (!res.ok) throw new Error(body.error ?? "Couldn't save the rating");

      let added = 0;
      let warning: string | null = null;
      if (isSeason && markRemaining && remaining > 0) {
        const when = finished.finishedAt
          ? { watchedAt: finished.finishedAt, ...(finished.finishedAtPrecision ? { watchedAtPrecision: finished.finishedAtPrecision } : {}) }
          : { watchedAt: new Date().toISOString() };
        try {
          const r = await apiFetch("/api/log/catch-up", {
            method: "POST",
            json: { tmdbId: subject.tmdbId, title, season: subject.season, scope: "season", ...when },
          });
          const b = await readJson<{ added: number }>(r);
          if (!r.ok) throw new Error(b.error ?? "Couldn't log the episodes");
          added = typeof b.added === "number" ? b.added : 0;
        } catch (err) {
          warning = err instanceof Error ? err.message : "Couldn't log the episodes";
        }
      }
      if (warning) showToast(`Rated ${name}, but logging the episodes failed: ${warning}`, "warning");
      else showToast(added > 0 ? `Rated ${name} and logged ${plural(added, "episode")}.` : `Rated ${name}.`);
      router.refresh();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save the rating");
    } finally {
      setBusy(false);
    }
  }

  async function clear() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const params = new URLSearchParams({ tmdbId: String(subject.tmdbId) });
      if (isSeason) params.set("season", String(subject.season));
      const res = await apiFetch(`/api/rating?${params}`, { method: "DELETE" });
      const body = await readJson<{ did: string }>(res);
      if (res.status === 403 && body.reauth && body.did) {
        const did = body.did;
        showToast(body.error ?? "Sign in again to rate.", "warning", { label: "Sign in", run: () => signInAgain(did) });
        return;
      }
      if (!res.ok) throw new Error(body.error ?? "Couldn't clear the rating");
      showToast(`Cleared your rating of ${name}.`);
      router.refresh();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't clear the rating");
    } finally {
      setBusy(false);
    }
  }

  const primaryClass =
    "w-full rounded-xl bg-white px-4 py-3 text-[15px] font-semibold text-black transition-colors active:bg-gray-200 hover:bg-gray-200 disabled:opacity-50";
  const textButtonClass =
    "flex min-h-[44px] items-center justify-center px-3 text-sm text-gray-400 transition-colors hover:text-gray-200 active:text-gray-200 disabled:opacity-50";

  const dateLabel = finishedSet ? dateRowLabel({ date, precision }) : "Not set";

  return (
    <Sheet onClose={onClose} panelRef={panelRef} maxHeight="max-h-[92dvh]" labelledBy={headingId}>
      <SheetHandle />
      <div className="flex items-start justify-between gap-3 px-5 pt-1 sm:pt-6">
        <div id={headingId} className="min-w-0">
          <h2 className="text-lg font-semibold leading-tight">{title}</h2>
          {subtitle && <p className="mt-0.5 text-sm text-gray-400">{subtitle}</p>}
        </div>
        <SheetClose onClick={onClose} />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5">
        <div className="flex flex-col items-center pb-3 pt-2">
          <StarInput value={rating} onChange={setRating} label={`Rate ${name}`} />
          <p className="mt-1 h-5 text-sm tabular-nums text-gray-400" aria-hidden="true">
            {rating ? starsLabel(rating) : ""}
          </p>
        </div>

        <div className="divide-y divide-white/[0.07] border-t border-white/[0.07]">
          <div>
            <button
              type="button"
              onClick={() => {
                // Opening the picker sets a date (the wheels' value).
                if (!dateOpen && !finishedSet) setFinishedSet(true);
                setDateOpen((v) => !v);
              }}
              aria-expanded={dateOpen}
              aria-controls={dateId}
              className="flex min-h-[44px] w-full items-center justify-between gap-3 text-left text-sm"
            >
              <span className="text-gray-200">Finished</span>
              <span className="flex min-w-0 items-center gap-1.5 text-gray-400">
                <span className="truncate tabular-nums">{dateLabel}</span>
                <ChevronDownIcon className={`h-4 w-4 shrink-0 transition-transform ${dateOpen ? "rotate-180" : ""}`} />
              </span>
            </button>
            {dateOpen && (
              <div id={dateId} className="pb-1 pt-1">
                <WheelDatePicker
                  value={date}
                  onChange={setDate}
                  precision={precision}
                  onPrecisionChange={onPickPrecision}
                  undated={!finishedSet}
                  onUndatedChange={(u) => setFinishedSet(!u)}
                  precisions={PRECISIONS}
                  showReadout={false}
                />
                {finishedSet && (
                  <div className="-mb-1 flex justify-center">
                    <button
                      type="button"
                      onClick={() => {
                        setFinishedSet(false);
                        setDateOpen(false);
                      }}
                      className={textButtonClass}
                    >
                      No date
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {isSeason && remaining > 0 && (
            <label className="flex min-h-[44px] cursor-pointer items-center gap-3">
              <input
                type="checkbox"
                checked={markRemaining}
                onChange={(e) => setMarkRemaining(e.target.checked)}
                className="h-4 w-4 shrink-0 rounded accent-white"
              />
              <span className="flex min-w-0 items-baseline gap-2 whitespace-nowrap">
                <span className="shrink-0 text-sm text-gray-200">Mark remaining episodes watched</span>
                <span className="truncate text-xs text-gray-500">{remaining}</span>
              </span>
            </label>
          )}

          <div>
            <label htmlFor={reviewId} className="sr-only">
              Review
            </label>
            <textarea
              id={reviewId}
              value={review}
              onChange={(e) => setReview(e.target.value)}
              rows={3}
              placeholder="Add review…"
              className="block min-h-[76px] w-full resize-none bg-transparent py-3 text-sm leading-5 placeholder-gray-500 outline-none"
            />
            {reviewCount >= REVIEW_COUNT_FROM && (
              <p className={`-mt-1 pb-1 text-right text-xs tabular-nums ${reviewCount > MAX_REVIEW_GRAPHEMES ? "text-red-300" : "text-gray-600"}`}>
                {reviewCount}/{MAX_REVIEW_GRAPHEMES}
              </p>
            )}
          </div>

          {error && (
            <p role="alert" className="py-2 text-sm text-red-300">
              {error}
            </p>
          )}
        </div>
      </div>

      <div className="sheet-pad-bottom px-5 pt-2">
        <div className="flex items-center gap-1">
          {favorite === null ? (
            <span aria-hidden="true" className="flex h-12 w-12 shrink-0 items-center justify-center text-gray-700" />
          ) : (
            <FavoriteButton
              subject={{ tmdbId: subject.tmdbId, season: subject.season, episode: null }}
              title={title}
              initial={favorite}
              name={name}
              size={24}
              className="flex h-12 w-12 items-center justify-center"
            />
          )}
          <button type="button" onClick={() => void save()} disabled={busy || !rating} className={`${primaryClass} min-w-0 flex-1`}>
            {busy ? "Saving…" : "Save"}
          </button>
        </div>
        {initial && (
          <button type="button" onClick={() => void clear()} disabled={busy} className={`${textButtonClass} -mb-2 mt-1 w-full`}>
            Clear rating
          </button>
        )}
      </div>
    </Sheet>
  );
}
