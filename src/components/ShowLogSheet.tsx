"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useSheetKeyboard } from "@/lib/client/useSheetKeyboard";
import { useSheetDismissDrag } from "@/lib/client/useSheetDismissDrag";
import { showToast } from "@/components/Toaster";
import FavoriteButton from "@/components/FavoriteButton";
import { StarInput } from "@/components/Stars";
import { HeartIcon } from "@/components/ui/icons/HeartIcon";
import WheelDatePicker, { type PickPrecision } from "@/components/WheelDatePicker";
import SeasonSlider from "@/components/ui/SeasonSlider";
import { Sheet, SheetClose, SheetHandle } from "@/components/ui/Sheet";
import { ChevronDownIcon } from "@/components/ui/icons/ChevronDownIcon";
import { apiFetch, readJson } from "@/lib/client/apiFetch";
import { dateRowLabel } from "@/lib/dateRowLabel";
import { MAX_REVIEW_GRAPHEMES, ratingRkey, starsLabel, type RatingSubject } from "@/lib/ratings";
import { toWatchWhen, type WatchPrecision } from "@/lib/watchDate";
import { clampStop, sliderFloor, toMark, watchedThrough, type SeasonCount } from "@/lib/showLog";
import { PENDING_RATING_KEY, type PendingRating, type RatingValue } from "@/components/RatingSheet";

const PRECISIONS = ["day", "month", "year"] as const;
const REVIEW_COUNT_FROM = MAX_REVIEW_GRAPHEMES - 100;

function graphemes(s: string): number {
  return Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(s)).length;
}

function plural(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

function thisMonth(): Date {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), 1, 12);
}

interface Counts {
  seasons: SeasonCount[];
  max: number;
}

/**
 * Logging a whole show, from the show page's Log control (ShowLogButton):
 * the heart, optional stars (the show's at.stim.tv.rating, as the rating
 * sheet writes it), "Watched through" (src/components/ui/SeasonSlider.tsx)
 * over the aired regular seasons, and one date for everything it marks.
 *
 * The slider opens at the latest aired season and can't go below what is
 * already watched; Save marks every aired episode up to the chosen season
 * that isn't on the shelf yet, all at the date (the catch-up route's
 * "through" scope, src/lib/showLog.ts), and only with a date: without one
 * nothing is logged. A one-season show has no slider, just the Finished
 * date. Stars alone save just the rating; the review is part of the rating
 * record, so it is offered once there are stars. A log that lands only
 * partly is said in the sheet (how many), and Save again writes the rest.
 */
export default function ShowLogSheet({
  tmdbId,
  title,
  year,
  ended,
  seasonLabels,
  initial,
  favorite,
  draft,
  onClose,
}: {
  tmdbId: number;
  title: string;
  year: string | null;
  // TMDB says the show has ended (the last stop then reads "Finished").
  ended: boolean;
  // The aired regular seasons' numbers, as the page knows them (the slider
  // before the counts arrive).
  seasonLabels: number[];
  initial: RatingValue | null;
  favorite: boolean | null;
  draft?: PendingRating["draft"];
  onClose: () => void;
}) {
  const router = useRouter();
  const panelRef = useRef<HTMLDivElement | null>(null);
  const headerRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const headingId = useId();
  const dateId = useId();
  const reviewId = useId();
  const subject: RatingSubject = { tmdbId, season: null, episode: null };
  const key = ratingRkey(subject);

  const [rating, setRating] = useState(draft?.rating ?? initial?.rating ?? 0);
  const [review, setReview] = useState(draft?.review ?? initial?.review ?? "");
  const [reviewFocused, setReviewFocused] = useState(false);
  // The date for what is marked: never prefilled (a stored finished date
  // would otherwise mark episodes on a Save meant for the stars).
  const [dateSet, setDateSet] = useState(false);
  const [date, setDate] = useState<Date>(thisMonth);
  const [precision, setPrecision] = useState<WatchPrecision>("month");
  const [dateOpen, setDateOpen] = useState(false);
  const [counts, setCounts] = useState<Counts | null>(null);
  const [countsError, setCountsError] = useState(false);
  const [stop, setStop] = useState(seasonLabels.length);
  const [busy, setBusy] = useState<string | null>(null);
  // After a save whose logs landed but the shelf put failed: Save again
  // puts them on the shelf (heal; the route never logs them twice when the
  // account's logs are indexed), or, when it can't tell, logging is off for
  // this sheet (stuck), so they are never logged twice.
  const [heal, setHeal] = useState(false);
  const [stuck, setStuck] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { keyboardUp } = useSheetKeyboard(panelRef);
  const dismissDrag = useSheetDismissDrag({ panelRef, scrollRef, headerRef, onClose });
  const writing = keyboardUp && reviewFocused;

  const lastSeason = seasonLabels[seasonLabels.length - 1] ?? 0;
  const loadCounts = useCallback(async (): Promise<Counts | null> => {
    if (lastSeason < 1) return { seasons: [], max: 0 };
    try {
      const res = await apiFetch("/api/log/catch-up", {
        method: "POST",
        json: { tmdbId, title, season: lastSeason, scope: "through", dryRun: true },
      });
      const body = await readJson<{ seasons: SeasonCount[]; max: number }>(res);
      if (!res.ok || !Array.isArray(body.seasons)) throw new Error(body.error ?? "Couldn't read the seasons");
      return { seasons: body.seasons, max: typeof body.max === "number" ? body.max : Infinity };
    } catch {
      return null;
    }
  }, [tmdbId, title, lastSeason]);

  const [countsTry, setCountsTry] = useState(0);
  useEffect(() => {
    let live = true;
    setCountsError(false);
    void loadCounts().then((c) => {
      if (!live) return;
      if (!c) {
        setCountsError(true);
        return;
      }
      setCounts(c);
      // Opens at the latest aired season.
      setStop(c.seasons.length);
    });
    return () => {
      live = false;
    };
  }, [loadCounts, countsTry]);
  const retryCounts = (
    <button type="button" onClick={() => setCountsTry((n) => n + 1)} className="text-gray-400 underline-offset-2 hover:text-gray-200">
      Couldn&apos;t read the seasons. Try again
    </button>
  );

  const seasons = counts?.seasons ?? null;
  const labels = seasons ? seasons.map((s) => s.season) : seasonLabels;
  const single = labels.length <= 1;
  const watched = seasons ? watchedThrough(seasons) : 0;
  const floor = seasons ? sliderFloor(seasons) : 1;
  const value = seasons ? clampStop(stop, seasons) : labels.length;
  const newEps = seasons ? toMark(seasons, value) : 0;
  const overLimit = counts ? newEps > counts.max : false;
  const willMark = dateSet && newEps > 0 && !overLimit && !stuck ? newEps : 0;
  // Seasons that would get new logs: "All N on this date" when more than one.
  const seasonsCovered = seasons ? seasons.slice(0, value).filter((s) => s.unwatched > 0).length : 0;
  const atEnd = value === labels.length;

  const reviewCount = graphemes(review.trim());
  const ratingChanged =
    rating > 0 &&
    (rating !== (initial?.rating ?? 0) || review.trim() !== (initial?.review ?? "").trim());
  const canSave = !busy && (ratingChanged || willMark > 0 || heal);

  const onPickPrecision = useCallback((p: PickPrecision) => {
    if (p !== "exact") setPrecision(p);
  }, []);

  function signInAgain(did: string) {
    try {
      const pending: PendingRating = { key, draft: { rating, finished: null, review } };
      window.sessionStorage.setItem(PENDING_RATING_KEY, JSON.stringify(pending));
    } catch {
      // the draft then just isn't brought back
    }
    const back = window.location.pathname + window.location.search;
    window.location.href = `/api/auth/login?handle=${encodeURIComponent(did)}&next=${encodeURIComponent(back)}`;
  }

  // Marks the episodes; the count written, or throws with what happened.
  async function markEpisodes(): Promise<number> {
    const w = dateSet ? toWatchWhen(date, precision) : null;
    const res = await apiFetch("/api/log/catch-up", {
      method: "POST",
      json: {
        tmdbId,
        title,
        season: labels[value - 1],
        scope: "through",
        ...(w ? { watchedAt: w.watchedAt } : {}),
        ...(w?.watchedAtPrecision ? { watchedAtPrecision: w.watchedAtPrecision } : {}),
      },
    });
    const body = await readJson<{ added: number; total: number; shelfBehind: boolean; retrySafe: boolean }>(res);
    if (res.ok) return typeof body.added === "number" ? body.added : 0;
    const added = typeof body.added === "number" ? body.added : 0;
    const total = typeof body.total === "number" ? body.total : null;
    const why = body.error ?? "Couldn't log the episodes";
    if (body.shelfBehind) {
      // The logs are there; the show's progress didn't take them.
      setHeal(body.retrySafe === true);
      setStuck(body.retrySafe !== true);
      throw new Error(
        `Logged ${plural(added, "episode")}, but the show's progress didn't update. ` +
          (body.retrySafe ? "Save again to update it." : "Saving again would log them twice."),
      );
    }
    throw new Error(added > 0 && total ? `Logged ${added} of ${total}. ${why}` : why);
  }

  // The show's rating, as the rating sheet writes it. The finished date is
  // this sheet's date only when it marks the show through its last season;
  // otherwise the stored one is kept.
  async function saveRating(): Promise<"ok" | "reauth"> {
    if (reviewCount > MAX_REVIEW_GRAPHEMES) throw new Error(`Reviews can be up to ${MAX_REVIEW_GRAPHEMES} characters.`);
    const finished =
      dateSet && atEnd
        ? (() => {
            const w = toWatchWhen(date, precision);
            return { finishedAt: w.watchedAt, ...(w.watchedAtPrecision ? { finishedAtPrecision: w.watchedAtPrecision } : {}) };
          })()
        : initial?.finishedAt
          ? { finishedAt: initial.finishedAt, ...(initial.finishedAtPrecision ? { finishedAtPrecision: initial.finishedAtPrecision } : {}) }
          : {};
    const res = await apiFetch("/api/rating", {
      method: "PUT",
      json: { tmdbId, rating, ...finished, review, title },
    });
    const body = await readJson<{ did: string }>(res);
    if (res.status === 403 && body.reauth && body.did) {
      const did = body.did;
      showToast(body.error ?? "Sign in again to rate.", "warning", { label: "Sign in", run: () => signInAgain(did) });
      return "reauth";
    }
    if (!res.ok) throw new Error(body.error ?? "Couldn't save the rating");
    return "ok";
  }

  async function save() {
    if (!canSave) return;
    setError(null);
    const healing = heal && willMark === 0;
    let logged = 0;
    try {
      if (willMark > 0 || heal) {
        setBusy(willMark > 0 ? `Saving ${plural(willMark, "episode")}…` : "Saving…");
        logged = await markEpisodes();
        setHeal(false);
      }
      if (ratingChanged) {
        setBusy("Saving…");
        if ((await saveRating()) === "reauth") {
          if (logged > 0) router.refresh();
          return;
        }
      }
      const parts = [logged > 0 ? `logged ${plural(logged, "episode")}` : null, ratingChanged ? "rated" : null].filter(Boolean);
      const said = parts.join(" and ");
      showToast(said ? `${title}: ${said}.` : healing ? `${title}: progress updated.` : `${title}: nothing new to log.`);
      router.refresh();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save");
      // Whatever landed is on the page now, and the counts say what is left
      // (Save again writes only that).
      router.refresh();
      const c = await loadCounts();
      if (c) setCounts(c);
    } finally {
      setBusy(null);
    }
  }

  async function clearRating() {
    if (busy) return;
    setBusy("Saving…");
    setError(null);
    try {
      const res = await apiFetch(`/api/rating?${new URLSearchParams({ tmdbId: String(tmdbId) })}`, { method: "DELETE" });
      const body = await readJson<{ did: string }>(res);
      if (res.status === 403 && body.reauth && body.did) {
        const did = body.did;
        showToast(body.error ?? "Sign in again to rate.", "warning", { label: "Sign in", run: () => signInAgain(did) });
        return;
      }
      if (!res.ok) throw new Error(body.error ?? "Couldn't clear the rating");
      showToast(`Cleared your rating of ${title}.`);
      router.refresh();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't clear the rating");
    } finally {
      setBusy(null);
    }
  }

  // The line under the slider (or, for one season, under the date).
  const markLine = !seasons
    ? null
    : newEps === 0
      ? watched > 0
        ? watched === 1
          ? `Season ${labels[0]} watched`
          : `Seasons ${labels[0]}–${labels[watched - 1]} watched`
        : null
      : overLimit
        ? `${plural(newEps, "episode")}, over the ${counts?.max} limit`
        : dateSet
          ? `Marks ${plural(newEps, "episode")} watched`
          : `Add a date to mark ${plural(newEps, "episode")}`;
  const dateLine = willMark > 0 && seasonsCovered > 1 ? `All ${willMark} on this date` : null;
  const dateRowName = single || (atEnd && ended) ? "Finished" : atEnd ? "Caught up" : "Watched";
  const dateLabel = dateSet ? dateRowLabel({ date, precision }) : "Not set";
  const showReview = rating > 0 || Boolean(initial?.review);

  const primaryClass =
    "w-full rounded-xl bg-white px-4 py-3 text-[15px] font-semibold text-black transition-colors active:bg-gray-200 hover:bg-gray-200 disabled:opacity-50";
  const textButtonClass =
    "flex min-h-[44px] items-center justify-center px-3 text-sm text-gray-400 transition-colors hover:text-gray-200 active:text-gray-200 disabled:opacity-50";
  const swapClass = "absolute right-0 top-0 transition-[opacity,transform] duration-200 ease-out motion-reduce:transition-none";

  return (
    <Sheet onClose={onClose} panelRef={panelRef} maxHeight="max-h-[92dvh]" labelledBy={headingId} panelProps={dismissDrag}>
      <div ref={headerRef} className="shrink-0">
        <SheetHandle />
        <div className="flex shrink-0 items-start justify-between gap-3 px-5 pt-1 sm:pt-6">
          <div id={headingId} className="min-w-0">
            <h2 className="text-lg font-semibold leading-tight">{title}</h2>
            {year && <p className="mt-0.5 text-sm text-gray-400">{year}</p>}
          </div>
          <div className="relative h-9 w-16 shrink-0">
            <div
              inert={writing}
              aria-hidden={writing || undefined}
              className={`${swapClass} ${writing ? "pointer-events-none scale-90 opacity-0" : "scale-100 opacity-100"}`}
            >
              <SheetClose onClick={onClose} />
            </div>
            <div
              inert={!writing}
              aria-hidden={!writing || undefined}
              className={`${swapClass} ${writing ? "scale-100 opacity-100" : "pointer-events-none scale-90 opacity-0"}`}
            >
              <button
                type="button"
                data-sheet-cta
                onPointerDown={(e) => e.preventDefault()}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void save()}
                disabled={!canSave}
                className="group -mr-2 -mt-2 flex h-11 shrink-0 items-center px-2 disabled:cursor-default"
              >
                <span className="block rounded-xl bg-white px-3.5 py-1.5 text-sm font-semibold text-black transition-colors group-hover:bg-gray-200 group-active:bg-gray-200 group-disabled:opacity-50">
                  {busy ? "Saving…" : "Save"}
                </span>
              </button>
            </div>
          </div>
        </div>
      </div>

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5">
        <div className="flex items-center gap-3 pb-3 pt-2">
          {favorite === null ? (
            <span aria-hidden="true" className="flex h-12 w-12 shrink-0 items-center justify-center text-gray-700">
              <HeartIcon size={26} className="block" />
            </span>
          ) : (
            <FavoriteButton
              subject={subject}
              title={title}
              initial={favorite}
              name={title}
              size={26}
              className="-ml-3 flex h-12 w-12 items-center justify-center"
            />
          )}
          <div className="flex min-w-0 flex-1 justify-center">
            <StarInput value={rating} onChange={setRating} label={`Rate ${title}`} size={38} />
          </div>
          <span className="w-8 shrink-0 text-right text-[15px] tabular-nums text-gray-300" aria-hidden="true">
            {rating ? starsLabel(rating) : ""}
          </span>
        </div>

        <div className="divide-y divide-white/[0.07] border-t border-white/[0.07]">
          {!single && (
            <div className="pb-3" data-watched-through>
              <div className="flex min-h-[44px] items-center text-sm">
                <span className="text-gray-200">Watched through</span>
              </div>
              <SeasonSlider
                labels={labels}
                value={value}
                floor={floor}
                watched={watched}
                onChange={setStop}
                label="Watched through"
                disabled={!seasons || Boolean(busy)}
              />
              <p className="min-h-[1rem] pt-2 text-xs text-gray-500" data-mark-line>
                {countsError ? retryCounts : markLine}
              </p>
            </div>
          )}

          <div>
            <button
              type="button"
              onClick={() => {
                // Opening the picker sets a date (the wheels' value).
                if (!dateOpen && !dateSet) setDateSet(true);
                setDateOpen((v) => !v);
              }}
              aria-expanded={dateOpen}
              aria-controls={dateId}
              className="flex min-h-[44px] w-full items-center justify-between gap-3 text-left text-sm"
              data-date-row
            >
              <span className="text-gray-200">{dateRowName}</span>
              <span className="flex min-w-0 items-center gap-1.5 text-gray-400">
                <span className="truncate tabular-nums">{dateLabel}</span>
                <ChevronDownIcon className={`h-4 w-4 shrink-0 transition-transform ${dateOpen ? "rotate-180" : ""}`} />
              </span>
            </button>
            {single && willMark > 0 && (
              <p className="-mt-2 pb-2.5 text-xs text-gray-500" data-mark-line>
                Marks {plural(willMark, "episode")} watched
              </p>
            )}
            {single && countsError && <p className="-mt-2 pb-2.5 text-xs text-gray-500">{retryCounts}</p>}
            {dateLine && (
              <p className="-mt-2 pb-2.5 text-xs text-gray-500" data-date-line>
                {dateLine}
              </p>
            )}
            {dateOpen && (
              <div id={dateId} className="pb-1 pt-1">
                <WheelDatePicker
                  value={date}
                  onChange={setDate}
                  precision={precision}
                  onPrecisionChange={onPickPrecision}
                  undated={!dateSet}
                  onUndatedChange={(u) => setDateSet(!u)}
                  precisions={PRECISIONS}
                  showReadout={false}
                />
                {dateSet && (
                  <div className="-mb-1 flex justify-center">
                    <button
                      type="button"
                      onClick={() => {
                        setDateSet(false);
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

          {showReview && (
            <div>
              <label htmlFor={reviewId} className="sr-only">
                Review
              </label>
              <textarea
                id={reviewId}
                value={review}
                onChange={(e) => setReview(e.target.value)}
                onFocus={(e) => {
                  setReviewFocused(true);
                  const el = e.currentTarget;
                  window.setTimeout(() => el.scrollIntoView({ block: "nearest" }), 350);
                }}
                onBlur={() => setReviewFocused(false)}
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
          )}

          {error && (
            <p role="alert" className="py-2 text-sm text-red-300" data-sheet-error>
              {error}
            </p>
          )}
        </div>
      </div>

      <div className={writing ? "hidden" : keyboardUp ? "px-5 pb-2 pt-2" : "sheet-pad-bottom px-5 pt-2"}>
        <button type="button" onClick={() => void save()} disabled={!canSave} className={primaryClass} data-show-log-save>
          {busy ?? "Save"}
        </button>
        {initial && (
          <button type="button" onClick={() => void clearRating()} disabled={Boolean(busy)} className={`${textButtonClass} -mb-2 mt-1 w-full`}>
            Clear rating
          </button>
        )}
      </div>
    </Sheet>
  );
}
