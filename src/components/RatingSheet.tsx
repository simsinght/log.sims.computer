"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useSheetKeyboard } from "@/lib/client/useSheetKeyboard";
import { useSheetDismissDrag } from "@/lib/client/useSheetDismissDrag";
import { useRouter } from "next/navigation";
import { showToast } from "@/components/Toaster";
import FavoriteButton from "@/components/FavoriteButton";
import { StarInput } from "@/components/Stars";
import { HeartIcon } from "@/components/ui/icons/HeartIcon";
import WheelDatePicker, { type PickPrecision } from "@/components/WheelDatePicker";
import { Sheet, SheetClose, SheetHandle } from "@/components/ui/Sheet";
import { ChevronDownIcon } from "@/components/ui/icons/ChevronDownIcon";
import { apiFetch, readJson } from "@/lib/client/apiFetch";
import { catchUpDryRun } from "@/lib/client/catchUpDryRun";
import { dateRowLabel } from "@/lib/dateRowLabel";
import { MAX_REVIEW_GRAPHEMES, ratingRkey, ratingSheetSave, starsLabel, type RatingSubject } from "@/lib/ratings";
import { airDateNoon, toWatchWhen, type WatchPrecision } from "@/lib/watchDate";
import ShowMarking, { type MarkPlan } from "@/components/ShowMarking";
import DatePickerActions from "@/components/DatePickerActions";
import { plural } from "@/lib/format";
import { signInAgainHref } from "@/lib/routes";

/** A rating as the pages hand it to the sheet (plain, serialisable). */
export interface RatingValue {
  // 1-10; null: no stars (a review or a finished date alone).
  rating: number | null;
  // "" when none.
  finishedAt: string;
  finishedAtPrecision?: WatchPrecision;
  review: string | null;
  // Read from the account's Popfeed review (src/lib/sources), not a tvlog
  // record: a quiet "From Popfeed" under the review, and nothing to clear.
  source?: "popfeed";
}

// After "Sign in again" (a session from before ratings): the unsaved rating,
// reopened on return. Session storage, never the URL.
export const PENDING_RATING_KEY = "tvlog.pendingRating";

export interface PendingRating {
  key: string;
  draft: { rating: number; finished: { at: string; precision: WatchPrecision } | null; review: string };
}

const PRECISIONS = ["day", "month", "year"] as const;
const REVIEW_COUNT_FROM = MAX_REVIEW_GRAPHEMES - 100;

function graphemes(s: string): number {
  return Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(s)).length;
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
 * wheel's "Unknown" is no date) and an optional review. One rule instead of
 * a choice: saving a SEASON rating with a finished date also logs the
 * season's aired episodes still unwatched (the catch-up route's season
 * scope) at that date and precision, said in one quiet line under the
 * date; without a date nothing is logged, and a show rating logs nothing.
 * The heart, the stars and their value share one row (heart left, as
 * elsewhere). Save (full width) puts the one rating record; "Clear rating"
 * ("Clear" for a record without stars) deletes it. Stars are optional: a
 * review is saved without them (the record then has no `rating`); marking
 * episodes with no stars and no review writes no rating record at all (the
 * date is only the episodes'); a date alone, with nothing to mark, doesn't
 * enable Save. While the review is written on the on-screen keyboard the
 * header's X becomes Save and the footer steps aside (the log sheet's
 * keyboard handling, src/lib/client/useSheetKeyboard.ts).
 *
 * A show's sheet (with `marking`) calls the date row "Watch date" and adds
 * one closed row under it, "Mark seasons watched" (src/components/
 * ShowMarking.tsx): opened, a chosen season marks every aired, unlogged
 * episode up to it at that one date (the catch-up route's "through" scope;
 * no date, no marking; a prefilled date alone marks nothing). The date is
 * also the rating's finishedAt exactly as on main, except when marking
 * through an earlier season than the last (the stored one is kept then).
 * Left closed or untouched, the sheet is the rating sheet above. Marking
 * alone needs no stars and writes no rating. A one-season show has no such
 * row: its date row stays "Finished", and a date set or changed in this
 * session marks the season's remaining aired episodes, as the season sheet
 * does (a prefilled stored date alone marks nothing).
 */
export default function RatingSheet({
  subject,
  title,
  subtitle,
  initial,
  favorite,
  remaining = 0,
  airDate = null,
  done = false,
  draft,
  marking,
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
  // Seasons: the season's last aired episode's air date (the picker's "Air
  // date"); shows take theirs from `marking`.
  airDate?: string | null;
  // Every aired regular episode of the subject logged (src/lib/fullyWatched.ts):
  // no date row, no marking; a stored finished date is kept as it is.
  done?: boolean;
  // A draft brought back from a sign-in round trip.
  draft?: PendingRating["draft"];
  // Shows only: the aired regular seasons, for "Mark seasons watched".
  marking?: { seasonLabels: number[]; lastAirDate?: string | null };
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
  const [reviewFocused, setReviewFocused] = useState(false);
  const { keyboardUp } = useSheetKeyboard(panelRef);
  // Swipe down to close, as the log sheet (header, or the body at its top;
  // the star row drags stars, never the sheet).
  const headerRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const dismissDrag = useSheetDismissDrag({ panelRef, scrollRef, headerRef, onClose });
  // Writing the review on the on-screen keyboard: Save moves to the header.
  const writing = keyboardUp && reviewFocused;
  // Logged with a season rating that has a date (see the header).
  const [busy, setBusy] = useState(false);
  const [busyLabel, setBusyLabel] = useState("Saving…");
  const [error, setError] = useState<string | null>(null);
  // Show marking: the plan from ShowMarking (null: nothing to mark); after
  // a save whose logs landed but whose shelf update failed, heal (Save again
  // updates the shelf, nothing is logged twice) or stuck (it can't tell:
  // marking is off for this sheet); reloadKey reads the counts again.
  const [markPlan, setMarkPlan] = useState<MarkPlan | null>(null);
  const [heal, setHeal] = useState(false);
  const [stuck, setStuck] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  // A chosen season's last air date (ShowMarking), null when none chosen.
  const [chosenAir, setChosenAir] = useState<string | null>(null);
  // A chosen season's episode count (ShowMarking), null when none chosen;
  // clearKey clears the choice. With a season chosen but no date, Save
  // first asks (noDatePrompt): add the date, or save without marking.
  const [chosenCount, setChosenCount] = useState<number | null>(null);
  const [clearKey, setClearKey] = useState(0);
  const [noDatePrompt, setNoDatePrompt] = useState(false);
  // Escape closes the prompt, not the sheet (the Sheet listens on window;
  // this runs first, on document, and marks the key consumed).
  useEffect(() => {
    if (!noDatePrompt) return;
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      e.preventDefault();
      setNoDatePrompt(false);
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [noDatePrompt]);
  const showMarking = !isSeason && marking !== undefined;
  // A one-season show: no "Mark seasons watched"; its Finished date marks
  // the season's remaining aired episodes, as the season sheet does, but
  // only a date set or changed in this session (dateTouched), never one
  // prefilled from the stored rating alone.
  const oneSeason = showMarking && !done && marking.seasonLabels.length === 1;
  const multiSeason = showMarking && !done && !oneSeason;
  const [dateTouched, setDateTouched] = useState(false);
  const [showRemaining, setShowRemaining] = useState(0);
  useEffect(() => {
    if (!oneSeason) return;
    let live = true;
    void (async () => {
      try {
        const res = await catchUpDryRun({ tmdbId: subject.tmdbId, title, season: marking.seasonLabels[0], scope: "through" });
        const body = await readJson<{ count: number }>(res);
        if (live && res.ok && typeof body.count === "number") setShowRemaining(body.count);
      } catch {
        // no line, nothing marked
      }
    })();
    return () => {
      live = false;
    };
  }, [oneSeason, subject.tmdbId, title, marking, reloadKey]);
  // The one date row, as the marked episodes' date (a show's sheet).
  const markWhen = useMemo(
    () => (finishedSet ? toWatchWhen(date, precision) : null),
    [finishedSet, date, precision],
  );
  const plan: MarkPlan | null = oneSeason
    ? finishedSet && dateTouched && showRemaining > 0 && markWhen && !stuck
      ? { season: marking.seasonLabels[0], episodes: showRemaining, toEnd: true, ...markWhen }
      : null
    : markPlan;
  // Logged with a season rating that has a date (see the header).
  const willMark = isSeason && !done && finishedSet && remaining > 0 ? remaining : 0;
  // The line under the date: that, or a one-season show's date set here.
  const markLine = willMark > 0 ? willMark : oneSeason && plan ? plan.episodes : 0;
  const marks = showMarking && (plan !== null || heal);
  // The date differs from the stored one, set or changed here.
  const initialFinishedKey = initial?.finishedAt ? `${initial.finishedAt}|${initial.finishedAtPrecision ?? ""}` : "";
  const finishedKey = markWhen ? `${markWhen.watchedAt}|${markWhen.watchedAtPrecision ?? ""}` : "";
  const dateChanged = dateTouched && finishedKey !== initialFinishedKey;
  // Stars are never needed: marking alone or a review alone saves; a date
  // alone (nothing to mark) does not (ratingSheetSave).
  // Stored stars taken away here: Save writes the record without them.
  const starsRemoved = Boolean(initial?.rating) && rating === 0;
  const saveState = ratingSheetSave({ stars: rating, review, dateChanged, marks, willMark, starsRemoved });
  const putsRecord = saveState.putsRecord;
  const canSave = !busy && saveState.canSave;

  const reviewCount = graphemes(review.trim());
  const name = isSeason ? `${title} ${subtitle ?? ""}`.trim() : title;

  const onPickPrecision = useCallback((p: PickPrecision) => {
    if (p !== "exact") {
      setPrecision(p);
      setDateTouched(true);
    }
  }, []);

  function finishedFields(): { finishedAt?: string; finishedAtPrecision?: WatchPrecision } {
    // Fully watched: no date here; the stored one (if any) goes back as it is.
    if (done) {
      return initial?.finishedAt
        ? { finishedAt: initial.finishedAt, ...(initial.finishedAtPrecision ? { finishedAtPrecision: initial.finishedAtPrecision } : {}) }
        : {};
    }
    // A show marked through an earlier season isn't finished: the date is
    // only the episodes'; the stored finished date (if any) is kept.
    if (plan && !plan.toEnd) {
      return initial?.finishedAt
        ? { finishedAt: initial.finishedAt, ...(initial.finishedAtPrecision ? { finishedAtPrecision: initial.finishedAtPrecision } : {}) }
        : {};
    }
    if (!finishedSet) return {};
    const w = toWatchWhen(date, precision);
    return { finishedAt: w.watchedAt, ...(w.watchedAtPrecision ? { finishedAtPrecision: w.watchedAtPrecision } : {}) };
  }

  function signInAgain(did: string) {
    try {
      const pending: PendingRating = {
        key,
        draft: { rating, finished: finishedSet ? { at: date.toISOString(), precision } : null, review },
      };
      window.sessionStorage.setItem(PENDING_RATING_KEY, JSON.stringify(pending));
    } catch {
      // the draft then just isn't brought back
    }
    const back = window.location.pathname + window.location.search;
    window.location.href = signInAgainHref(did, back);
  }

  // Marks the show's episodes (the plan, or a shelf repair); the count
  // written, or throws saying what landed.
  async function markThrough(): Promise<number> {
    const res = await apiFetch("/api/log/catch-up", {
      method: "POST",
      json: {
        tmdbId: subject.tmdbId,
        title,
        season: plan ? plan.season : (marking?.seasonLabels[marking.seasonLabels.length - 1] ?? 1),
        scope: "through",
        ...(plan ? { watchedAt: plan.watchedAt } : {}),
        ...(plan?.watchedAtPrecision ? { watchedAtPrecision: plan.watchedAtPrecision } : {}),
      },
    });
    const body = await readJson<{ added: number; total: number; shelfBehind: boolean; retrySafe: boolean }>(res);
    if (res.ok) return typeof body.added === "number" ? body.added : 0;
    const added = typeof body.added === "number" ? body.added : 0;
    const total = typeof body.total === "number" ? body.total : null;
    const why = body.error ?? "Couldn't log the episodes";
    if (body.shelfBehind) {
      setHeal(body.retrySafe === true);
      setStuck(body.retrySafe !== true);
      throw new Error(
        `Logged ${plural(added, "episode")}, but the show's progress didn't update. ` +
          (body.retrySafe ? "Save again to update it." : "Saving again would log them twice."),
      );
    }
    throw new Error(added > 0 && total ? `Logged ${added} of ${total}. ${why}` : why);
  }

  // A season's remaining aired episodes at its finished date (the catch-up
  // route's season scope); the count written.
  async function markSeason(finished: { finishedAt?: string; finishedAtPrecision?: WatchPrecision }): Promise<number> {
    const when = { watchedAt: finished.finishedAt, ...(finished.finishedAtPrecision ? { watchedAtPrecision: finished.finishedAtPrecision } : {}) };
    const r = await apiFetch("/api/log/catch-up", {
      method: "POST",
      json: { tmdbId: subject.tmdbId, title, season: subject.season, scope: "season", ...when },
    });
    const b = await readJson<{ added: number }>(r);
    if (!r.ok) throw new Error(b.error ?? "Couldn't log the episodes");
    return typeof b.added === "number" ? b.added : 0;
  }

  async function save(opts: { skipPrompt?: boolean } = {}) {
    if (!canSave) return;
    // A season chosen but no date: nothing would be marked. Ask first.
    if (!opts.skipPrompt && multiSeason && chosenCount !== null && chosenCount > 0 && !markWhen) {
      setNoDatePrompt(true);
      return;
    }
    if (reviewCount > MAX_REVIEW_GRAPHEMES) {
      setError(`Reviews can be up to ${MAX_REVIEW_GRAPHEMES} characters.`);
      return;
    }
    setBusy(true);
    setBusyLabel("Saving…");
    setError(null);
    const finished = finishedFields();
    // Marking only (no stars, no review): the rating record is left as it is.
    if (!putsRecord) {
      let marked = 0;
      try {
        if (willMark > 0 && finished.finishedAt) {
          marked = await markSeason(finished);
        } else {
          setBusyLabel(plan ? `Saving ${plural(plan.episodes, "episode")}…` : "Saving…");
          marked = await markThrough();
          setHeal(false);
        }
        showToast(marked > 0 ? `Logged ${plural(marked, "episode")} of ${name}.` : `Updated ${name}.`);
        router.refresh();
        onClose();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Couldn't log the episodes");
        router.refresh();
        setReloadKey((k) => k + 1);
      } finally {
        setBusy(false);
      }
      return;
    }
    try {
      const res = await apiFetch("/api/rating", {
        method: "PUT",
        json: { tmdbId: subject.tmdbId, ...(isSeason ? { season: subject.season } : {}), ...(rating ? { rating } : {}), ...finished, review, title },
      });
      const body = await readJson<{ did: string; rating: unknown }>(res);
      if (res.status === 403 && body.reauth && body.did) {
        const did = body.did;
        showToast(body.error ?? "Sign in again to rate.", "warning", { label: "Sign in", run: () => signInAgain(did) });
        return;
      }
      if (!res.ok) throw new Error(body.error ?? "Couldn't save the rating");
      // Stars taken away and nothing else left: the record was cleared.
      const cleared = body.rating === null;

      let added = 0;
      let warning: string | null = null;
      if (willMark > 0 && finished.finishedAt) {
        try {
          added = await markSeason(finished);
        } catch (err) {
          warning = err instanceof Error ? err.message : "Couldn't log the episodes";
        }
      }
      if (marks && !warning) {
        try {
          setBusyLabel(plan ? `Saving ${plural(plan.episodes, "episode")}…` : "Saving…");
          added = await markThrough();
          setHeal(false);
        } catch (err) {
          // Saved; the marking says what landed, in the sheet.
          setError(`${rating ? "Rated" : "Saved"} ${name}. ${err instanceof Error ? err.message : "Couldn't log the episodes"}`);
          router.refresh();
          setReloadKey((k) => k + 1);
          return;
        }
      }
      const did = rating ? "Rated" : cleared ? "Cleared" : "Saved";
      if (warning) showToast(`${did} ${name}, but logging the episodes failed: ${warning}`, "warning");
      else showToast(added > 0 ? `${did} ${name} and logged ${plural(added, "episode")}.` : `${did} ${name}.`);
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
      showToast(initial?.rating ? `Cleared your rating of ${name}.` : `Cleared ${name}.`);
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
  // The picker's "Air date": a season's last aired episode; a show's chosen
  // season's last aired episode, else the show's last aired episode.
  const air = airDateNoon(isSeason ? airDate : (chosenAir ?? marking?.lastAirDate));
  // The header's X and its Save (while writing) swap in one fixed slot, as
  // in the log sheet.
  const swapClass =
    "absolute right-0 top-0 transition-[opacity,transform] duration-200 ease-out motion-reduce:transition-none";

  return (
    <Sheet onClose={onClose} panelRef={panelRef} maxHeight="max-h-[92dvh]" labelledBy={headingId} panelProps={dismissDrag}>
      <div ref={headerRef} className="shrink-0">
      <SheetHandle />
      <div className="flex shrink-0 items-start justify-between gap-3 px-5 pt-1 sm:pt-6">
        <div id={headingId} className="min-w-0">
          <h2 className="text-lg font-semibold leading-tight">{title}</h2>
          {subtitle && <p className="mt-0.5 text-sm text-gray-400">{subtitle}</p>}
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
              // Keep the review focused through the press, so the keyboard
              // (and this button) stay put until the save runs.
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
        {/* The heart, the stars, their value: one row. */}
        <div className="flex items-center gap-3 pb-3 pt-2">
          {favorite === null ? (
            <span aria-hidden="true" className="flex h-12 w-12 shrink-0 items-center justify-center text-gray-700">
              <HeartIcon size={26} className="block" />
            </span>
          ) : (
            <FavoriteButton
              subject={{ tmdbId: subject.tmdbId, season: subject.season, episode: null }}
              title={title}
              initial={favorite}
              name={name}
              size={26}
              className="-ml-3 flex h-12 w-12 items-center justify-center"
            />
          )}
          <div className="flex min-w-0 flex-1 justify-center">
            <StarInput value={rating} onChange={setRating} label={`Rate ${name}`} size={38} />
          </div>
          <span className="w-8 shrink-0 text-right text-[15px] tabular-nums text-gray-300" aria-hidden="true">
            {rating ? starsLabel(rating) : ""}
          </span>
        </div>

        <div className="divide-y divide-white/[0.07] border-t border-white/[0.07]">
          {!done && (
          <div>
            <button
              type="button"
              onClick={() => {
                // Opening the picker sets a date (the wheels' value).
                if (!dateOpen && !finishedSet) {
                  setFinishedSet(true);
                  setDateTouched(true);
                }
                setDateOpen((v) => !v);
              }}
              aria-expanded={dateOpen}
              aria-controls={dateId}
              className="flex min-h-[44px] w-full items-center justify-between gap-3 text-left text-sm"
            >
              <span className="text-gray-200">{multiSeason ? "Watch date" : "Finished"}</span>
              <span className="flex min-w-0 items-center gap-1.5 text-gray-400">
                <span className="truncate tabular-nums">{dateLabel}</span>
                <ChevronDownIcon className={`h-4 w-4 shrink-0 transition-transform ${dateOpen ? "rotate-180" : ""}`} />
              </span>
            </button>
            {markLine > 0 && (
              <p className="-mt-2 pb-2.5 text-xs text-gray-500" data-will-mark>
                {plural(markLine, "remaining episode")} will be marked watched
              </p>
            )}
            {dateOpen && (
              <div id={dateId} className="pb-1 pt-1">
                <WheelDatePicker
                  value={date}
                  onChange={(d) => {
                    setDate(d);
                    setDateTouched(true);
                  }}
                  precision={precision}
                  onPrecisionChange={onPickPrecision}
                  undated={!finishedSet}
                  onUndatedChange={(u) => {
                    setFinishedSet(!u);
                    setDateTouched(true);
                  }}
                  precisions={PRECISIONS}
                  showReadout={false}
                />
                <DatePickerActions
                  secondary={[
                    finishedSet && {
                      label: "No date",
                      onClick: () => {
                        setFinishedSet(false);
                        setDateTouched(true);
                        setDateOpen(false);
                      },
                    },
                    air && {
                      label: "Air date",
                      ariaLabel: "Move to the air date",
                      onClick: () => {
                        setDate(air);
                        setFinishedSet(true);
                        setDateTouched(true);
                      },
                    },
                  ]}
                  onUse={() => setDateOpen(false)}
                />
              </div>
            )}
          </div>
          )}

          {multiSeason && marking && (
            <ShowMarking
              tmdbId={subject.tmdbId}
              title={title}
              seasonLabels={marking.seasonLabels}
              disabled={busy}
              stuck={stuck}
              reloadKey={reloadKey}
              when={markWhen}
              onPlan={setMarkPlan}
              onChosenAirDate={setChosenAir}
              onChosenCount={setChosenCount}
              clearKey={clearKey}
            />
          )}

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
                // Above the keyboard once it has come up.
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
            {initial?.source === "popfeed" && (
              <p className="pb-1 text-xs text-gray-600" data-rating-source>
                From Popfeed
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

      {/* With the review being written, the footer steps aside (Save is in
          the header). */}
      <div className={writing ? "hidden" : keyboardUp ? "px-5 pb-2 pt-2" : "sheet-pad-bottom px-5 pt-2"}>
        <button type="button" onClick={() => void save()} disabled={!canSave} className={primaryClass} data-rating-save>
          {busy ? busyLabel : "Save"}
        </button>
        {initial && initial.source !== "popfeed" && (
          <button type="button" onClick={() => void clear()} disabled={busy} className={`${textButtonClass} -mb-2 mt-1 w-full`}>
            {initial.rating ? "Clear rating" : "Clear"}
          </button>
        )}
      </div>
      {noDatePrompt && (
        // Over the sheet, the app's small popover card (FilterPills): a tap
        // outside or Escape goes back to the sheet, nothing saved.
        <div
          className="absolute inset-0 z-[5] flex items-center justify-center bg-black/30 px-8"
          onClick={(e) => {
            if (e.target === e.currentTarget) setNoDatePrompt(false);
          }}
          data-no-date-backdrop
        >
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby={`${headingId}-nd`}
            aria-describedby={`${headingId}-ndb`}
            className="w-full max-w-[300px] rounded-[22px] border border-white/[0.08] bg-[#232326]/95 px-5 pb-2 pt-4 shadow-2xl backdrop-blur-xl"
            data-no-date-prompt
          >
            <h3 id={`${headingId}-nd`} className="text-[15px] font-semibold">
              No watch date
            </h3>
            <p id={`${headingId}-ndb`} className="mt-1 text-sm text-gray-400">
              {plural(chosenCount ?? 0, "episode")} won&apos;t be marked.
            </p>
            <div className="mt-2 flex items-center justify-between gap-4">
              <button
                type="button"
                autoFocus
                onClick={() => {
                  setNoDatePrompt(false);
                  // As a tap on the date row: opening the picker sets a date.
                  if (!finishedSet) {
                    setFinishedSet(true);
                    setDateTouched(true);
                  }
                  setDateOpen(true);
                }}
                className={`${textButtonClass} -ml-3`}
              >
                Add date
              </button>
              <button
                type="button"
                onClick={() => {
                  setNoDatePrompt(false);
                  setClearKey((k) => k + 1);
                  void save({ skipPrompt: true });
                }}
                className="-mr-3 flex min-h-[44px] items-center justify-center px-3 text-sm font-semibold text-gray-200 transition-colors hover:text-white"
              >
                {rating > 0 || starsRemoved ? "Save rating only" : "Save review only"}
              </button>
            </div>
          </div>
        </div>
      )}
    </Sheet>
  );
}
