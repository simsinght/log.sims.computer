"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { showToast } from "@/components/Toaster";
import FavoriteButton from "@/components/FavoriteButton";
import WheelDatePicker, { type PickPrecision } from "@/components/WheelDatePicker";
import {
  NoteGrantLine,
  needsGrant,
  useNoteOptions,
  NoteVisibilityPicker,
  useNoteChoice,
  type NoteVisibility,
} from "@/components/NoteVisibility";
import { hasEarlierUnwatched, type EpisodeRef } from "@/lib/nextEpisode";
import { Sheet, SheetClose } from "@/components/ui/Sheet";
import {
  formatWatchWhen,
  periodStart,
  toWatchWhen,
  type WatchPrecision,
  type WatchWhen,
} from "@/lib/watchDate";
import { ChevronDownIcon } from "@/components/ui/icons/ChevronDownIcon";
import { HeartIcon } from "@/components/ui/icons/HeartIcon";
import { apiFetch, apiJson } from "@/lib/client/apiFetch";
import { tagEditBetween } from "@/lib/tagEdit";
import { MAX_NOTE_GRAPHEMES, checkNote, graphemeCount } from "@/lib/watchEdit";
import { tagSuggestions } from "@/lib/tags";
import { useRowLimit } from "@/lib/client/useRowLimit";
import { draftAccount, draftStore } from "@/lib/client/draftAccount";
import { isProduction } from "@/lib/config";
import {
  clearDraft,
  draftKey,
  editBase,
  isEmptyDraft,
  loadDraft,
  markReturn,
  saveDraft,
  type LogDraft,
} from "@/lib/logDraft";
import { dateRowLabel, type DateRowValue } from "@/lib/dateRowLabel";
import { enterTime } from "@/lib/wheelHour";
import {
  backspacePressed,
  backspaceReleased,
  draftChanged,
  initialBackspaceState,
} from "@/lib/tagBackspace";

export interface LogTarget {
  tmdbId: number;
  mediaType: "tv";
  title: string;
  year: string | null;
  season: number;
  episode: number;
  episodeName?: string;
  airDate?: string | null;
  // The episode is already watched (on the shelf): the primary reads "Log
  // again" and "Edit existing" opens its diary logs.
  watched?: boolean;
  // The show's watch progress as the opener already knows it (show page,
  // Watching card). Lets the sheet decide whether "Catch up" has anything to
  // backfill without a request; when absent, the sheet asks the catch-up
  // route's dry run instead.
  progress?: {
    watched: EpisodeRef[];
    seasonEpisodeCounts: Record<number, number> | null;
  };
}

// Where the picker's wheels start for a new log: today at noon at Day (and
// coarser), the current hour at Time (as switching to Time would set).
function initialPickDate(precision: PickPrecision): Date {
  return precision === "exact" ? enterTime(todayNoon(), null, new Date()) : todayNoon();
}

function todayNoon(): Date {
  const now = new Date();
  return new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    12,
    0,
    0,
    0,
  );
}

function localDateKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

// A YYYY-MM-DD air date as a local-noon Date, or null when it is missing,
// malformed, or still in the future.
function airDateNoon(raw: string | null | undefined): Date | null {
  if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const [year, month, day] = raw.split("-").map(Number);
  const date = new Date(year, month - 1, day, 12, 0, 0, 0);
  if (localDateKey(date) !== raw) return null;
  if (raw > localDateKey(new Date())) return null;
  return date;
}

const DRAG_START_PX = 8;
const DISMISS_PX = 90;
const FLICK_PX_PER_MS = 0.5;
const FLICK_MIN_PX = 24;

// The expanded ("writing") detent: near full height, a small gap under the
// status bar like iOS's large detent. Also the panel's cap (.sheet-tall).
const EXPANDED_HEIGHT = "calc(100dvh - env(safe-area-inset-top, 0px) - 10px)";
// A resize drag snaps to the other detent past this share of the way, or on
// a flick.
const DETENT_SHARE = 0.3;
const DETENT_FLICK_PX_PER_MS = 0.5;
// After focus leaves the fields, the longest the sheet waits for the
// keyboard to report itself gone before settling anyway.
const KEYBOARD_SETTLE_MS = 400;
// After focus leaves the fields the sheet rides down with the keyboard
// (and the footer fades in) over this long, iOS's sheet curve.
const KEYBOARD_LEAVE_MS = 250;
// The note's count shows from here on (near the limit).
const NOTE_COUNT_FROM = MAX_NOTE_GRAPHEMES - 100;

interface SheetDrag {
  pointerId: number;
  // "dismiss": today's drag down to close (compact only). "resize": between
  // the compact and expanded detents (from the handle or header only).
  mode: "dismiss" | "resize" | null;
  fromHeader: boolean;
  // Panel height when a resize began.
  startH: number;
  startX: number;
  startY: number;
  lastY: number;
  lastT: number;
  velocity: number;
  dy: number;
  active: boolean;
}

function parseTags(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,\s]+/)) {
    const tag = part.trim().toLowerCase();
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
  }
  return out;
}

// The log sheet's precision row: Time (exact, with the picker's hour
// wheel) · Day · Month · Year.
const LOG_SHEET_PRECISIONS = ["exact", "day", "month", "year"] as const;

// One diary log of the episode, as GET /api/log/watches returns it.
interface ExistingWatch {
  rkey: string;
  // "" when the log has no date.
  watchedAt: string;
  // Coarse date (src/lib/watchDate.ts); absent = exact (or undated).
  watchedAtPrecision?: WatchPrecision;
  tags: string[];
  note: string | null;
  // The note is kept in the account's private space.
  notePrivate?: boolean;
  // The note is kept in the account's friends space (friends-only).
  noteFriends?: boolean;
}

type View =
  | { kind: "log" }
  | { kind: "loading" }
  | { kind: "list"; watches: ExistingWatch[] }
  | { kind: "edit"; watch: ExistingWatch; siblings: ExistingWatch[] }
  | { kind: "none" }
  | { kind: "failed"; message: string };

// "Mon, Nov 30, 2026 · 9:41 PM" in the viewer's timezone; a coarse log shows
// only what is known ("Mon, Nov 30, 2026", "Nov 2026", "2026").
function watchLabel(w: WatchWhen): string {
  const date = (d: Date) =>
    d.toLocaleDateString("en-US", {
      weekday: "short",
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  const label = formatWatchWhen(
    w,
    (d) => `${date(d)} · ${d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}`,
    date,
  );
  return label || "Date unknown";
}

// The request fields for a picked date: watchedAt (+ watchedAtPrecision when
// coarse), or none at all for "Unknown".
function pickedWhen(
  date: Date,
  precision: PickPrecision,
  undated: boolean,
): { watchedAt?: string; watchedAtPrecision?: WatchPrecision } {
  if (precision === "year" && undated) return {};
  return toWatchWhen(date, precision);
}

// `day` (a calendar date) at `timeOf`'s time of day.
function onDayAt(day: Date, timeOf: Date): Date {
  return new Date(
    day.getFullYear(),
    day.getMonth(),
    day.getDate(),
    timeOf.getHours(),
    timeOf.getMinutes(),
    timeOf.getSeconds(),
    0,
  );
}

interface EpisodePosition {
  season: number;
  episode: number;
}

type CatchUpPlan =
  | { state: "counting" }
  | { state: "error" }
  | {
      state: "ready";
      count: number;
      first: EpisodePosition | null;
      last: EpisodePosition | null;
    };

function positionLabel(p: EpisodePosition): string {
  return `S${p.season}E${p.episode}`;
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

// The small text after "Catch up" on its one line, so it reads on from it
// (lower case, short enough for a phone's row).
function catchUpHelperText(
  plan: CatchUpPlan | null,
  targetLabel: string,
): string {
  if (!plan) return "also log previous unwatched episodes";
  if (plan.state === "counting") return "counting…";
  if (plan.state === "error") return "couldn't count earlier episodes";
  if (plan.count === 0) return `already caught up before ${targetLabel}`;
  const range =
    plan.first && plan.last
      ? plan.first.season === plan.last.season &&
        plan.first.episode === plan.last.episode
        ? ` (${positionLabel(plan.first)})`
        : ` (${positionLabel(plan.first)}–${positionLabel(plan.last)})`
      : "";
  return `also logs ${plural(plan.count, "earlier episode")}${range}`;
}

export default function LogDialog({
  target,
  onClose,
  onLogged,
  onEdited,
  editRkey,
  refreshAfter = true,
  returnedFromSignIn = false,
  initialPrecision = "day",
}: {
  target: LogTarget;
  onClose: () => void;
  // Called with the watch's watchedAt (ISO; "" for "Date unknown") and
  // precision once the log succeeded; `caughtUp` when a catch-up also logged
  // every earlier unwatched episode.
  onLogged?: (when: WatchWhen, info: { caughtUp: boolean }) => void;
  // Called after an existing log was saved or deleted; `unwatched` when that
  // delete took the episode off the shelf; `deleted` when the log itself
  // went; `noteRemoved` when a save cleared its note (the log stays).
  onEdited?: (result: { unwatched: boolean; deleted?: boolean; noteRemoved?: boolean }) => void;
  // Open straight on editing this log (the note page's Edit): the sheet has
  // no logging view then, and Back closes it.
  editRkey?: string;
  // router.refresh() after a save or delete (off when the opener refreshes,
  // or leaves the page, itself).
  refreshAfter?: boolean;
  // Reopened by LogDraftReopener after a sign-in round trip: say quietly
  // that the draft came back.
  returnedFromSignIn?: boolean;
  // The precision the Date row's picker opens on for a new log: "day" by
  // default; "exact" (Time, on the current hour) from the home page, where a
  // log is nearly always "just watched this".
  initialPrecision?: PickPrecision;
}) {
  const router = useRouter();
  const headingId = useId();
  const [view, setView] = useState<View>(editRkey ? { kind: "loading" } : { kind: "log" });
  const [editDate, setEditDate] = useState<Date>(() => new Date());
  const [editPrecision, setEditPrecision] = useState<PickPrecision>("exact");
  // The edited log has (or is being given) no date (Year wheel on "Unknown").
  const [editUndated, setEditUndated] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const watchesSeq = useRef(0);
  // The Date row: a new log is "Now" until a wheel, precision or shortcut in
  // the picker is used (`pickedSet`); then the picked date is written. The
  // picker starts on `initialPrecision` (Day unless the opener says): a Day log is written as its local day's start with
  // watchedAtPrecision "day"; at Time it is "exact" (the chosen local hour,
  // no precision, like a "Now" log); the Year wheel's "Unknown" writes no
  // watchedAt at all.
  const [pickedSet, setPickedSet] = useState(false);
  // A new log's Date row spells out the moment the sheet opened; saving
  // still writes the time of the save (currentWhen).
  const [openedAt] = useState(() => new Date());
  const [pickedDate, setPickedDate] = useState<Date>(() => initialPickDate(initialPrecision));
  const [pickedPrecision, setPickedPrecision] = useState<PickPrecision>(initialPrecision);
  const [pickedUndated, setPickedUndated] = useState(false);
  // Bumped to remount the picker when "Now" puts it back to its defaults.
  const [pickerKey, setPickerKey] = useState(0);
  // The Date row's picker is open (it starts closed, in both sheets).
  const [dateOpen, setDateOpen] = useState(false);
  const dateId = useId();
  const pickDate = useCallback((d: Date) => {
    setPickedDate(d);
    setPickedSet(true);
  }, []);
  const pickPrecision = useCallback((p: PickPrecision) => {
    setPickedPrecision(p);
    setPickedSet(true);
  }, []);
  const pickUndated = useCallback((u: boolean) => {
    setPickedUndated(u);
    setPickedSet(true);
  }, []);
  function backToNow() {
    setPickedSet(false);
    setPickedDate(initialPickDate(initialPrecision));
    setPickedPrecision(initialPrecision);
    setPickedUndated(false);
    setPickerKey((k) => k + 1);
    setDateOpen(false);
  }
  const [chips, setChips] = useState<string[]>([]);
  const [draft, setDraft] = useState("");
  const [tagFocused, setTagFocused] = useState(false);
  const [highlight, setHighlight] = useState(-1);
  const [vocab, setVocab] = useState<string[]>([]);
  const [note, setNote] = useState("");
  // Public / Private for this note, when this session may choose (null: no
  // control, the account's default applies). `noteVisPicked` is the owner's
  // pick; until then an existing note keeps its home and a new one takes the
  // Settings default.
  const noteChoice = useNoteChoice();
  const [noteVisPicked, setNoteVisPicked] = useState<NoteVisibility | null>(null);
  const noteId = useId();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [catchUp, setCatchUp] = useState(false);
  // Whether this episode is a favorite (null: not read yet, or unreadable).
  const [favoriteState, setFavoriteState] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    const q = new URLSearchParams({
      tmdbId: String(target.tmdbId),
      season: String(target.season),
      episode: String(target.episode),
    });
    apiFetch(`/api/favorite?${q}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { favorite?: unknown } | null) => {
        if (live && d && typeof d.favorite === "boolean") setFavoriteState(d.favorite);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [target.tmdbId, target.season, target.episode]);
  const [catchUpPlan, setCatchUpPlan] = useState<CatchUpPlan | null>(null);
  const dryRunSeq = useRef(0);
  const catchUpId = useId();

  // "Catch up" is offered only when ticking it would backfill at least one
  // episode. The opener's watch progress usually answers that outright; when
  // it can't, a background dry run does, and the control stays hidden until
  // that count comes back above zero (never shown-then-removed). Neither path
  // holds up the rest of the sheet or the Log watch button.
  const catchUpPositional =
    target.mediaType === "tv" && (target.season > 1 || target.episode > 1);
  const knownGap = useMemo(
    () =>
      !catchUpPositional
        ? false
        : target.progress
          ? hasEarlierUnwatched(
              target.progress.watched,
              { seasonNumber: target.season, episodeNumber: target.episode },
              target.progress.seasonEpisodeCounts,
            )
          : null,
    [catchUpPositional, target.progress, target.season, target.episode],
  );
  const [probedGap, setProbedGap] = useState<boolean | null>(null);
  useEffect(() => {
    if (knownGap !== null) return;
    let cancelled = false;
    apiFetch("/api/log/catch-up", {
      method: "POST",
      json: {
        tmdbId: target.tmdbId,
        title: target.title,
        season: target.season,
        episode: target.episode,
        watchedAt: new Date().toISOString(),
        dryRun: true,
      },
    })
      .then((r) => (r.ok ? r.json() : { count: 0 }))
      .then((d: { count?: unknown }) => {
        if (!cancelled) setProbedGap(typeof d.count === "number" && d.count > 0);
      })
      .catch(() => {
        if (!cancelled) setProbedGap(false);
      });
    return () => {
      cancelled = true;
    };
  }, [knownGap, target.tmdbId, target.title, target.season, target.episode]);
  const catchUpEligible = (knownGap ?? probedGap) === true;
  const episodeLabel = `S${target.season}E${target.episode}`;

  // The request's date fields; none for "Unknown" (the request leaves
  // watchedAt out: watched, date unknown).
  function currentWhen(): { watchedAt?: string; watchedAtPrecision?: WatchPrecision } {
    if (!pickedSet) return { watchedAt: new Date().toISOString() };
    return pickedWhen(pickedDate, pickedPrecision, pickedUndated);
  }

  async function onToggleCatchUp(checked: boolean) {
    setCatchUp(checked);
    const seq = ++dryRunSeq.current;
    if (!checked) {
      setCatchUpPlan(null);
      return;
    }
    setCatchUpPlan({ state: "counting" });
    try {
      const res = await apiFetch("/api/log/catch-up", {
        method: "POST",
        json: {
          tmdbId: target.tmdbId,
          title: target.title,
          season: target.season,
          episode: target.episode,
          ...currentWhen(),
          dryRun: true,
        },
      });
      if (!res.ok) throw new Error("count failed");
      const data = (await res.json()) as {
        count: number;
        first: EpisodePosition | null;
        last: EpisodePosition | null;
      };
      if (seq !== dryRunSeq.current) return;
      setCatchUpPlan({
        state: "ready",
        count: data.count,
        first: data.first,
        last: data.last,
      });
    } catch {
      if (seq !== dryRunSeq.current) return;
      setCatchUpPlan({ state: "error" });
    }
  }

  // The tags actually submitted: committed chips plus any uncommitted draft
  // text, so trailing input is never lost even if the field never blurred.
  const tags = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const tag of [...chips, ...parseTags(draft)]) {
      if (seen.has(tag)) continue;
      seen.add(tag);
      out.push(tag);
    }
    return out;
  }, [chips, draft]);

  // At most two rows of chips: the ones that fit (src/lib/client/useRowLimit).
  const allSuggestions = useMemo(
    () => tagSuggestions(vocab, chips, draft),
    [vocab, draft, chips],
  );
  const [suggestionsFit, suggestionsRef] = useRowLimit(2, allSuggestions.join("\n"));
  const suggestions = allSuggestions.slice(0, suggestionsFit);

  const showSuggestions = tagFocused && suggestions.length > 0;

  function addChips(raw: string) {
    const parsed = parseTags(raw);
    if (parsed.length === 0) return;
    setChips((prev) => {
      const next = [...prev];
      for (const t of parsed) if (!next.includes(t)) next.push(t);
      return next;
    });
  }

  function commitDraft() {
    if (!draft.trim()) return;
    addChips(draft);
    setDraft("");
    setHighlight(-1);
  }

  function chooseSuggestion(tag: string) {
    addChips(tag);
    setDraft("");
    setHighlight(-1);
  }

  function removeChip(tag: string) {
    setChips((prev) => prev.filter((t) => t !== tag));
  }

  // Backspace in an empty tag field removes the last chip: one per press,
  // and only for a press that began with the field already empty, so
  // holding Backspace to erase a draft never runs on into the chips
  // (src/lib/tagBackspace.ts). Both the keydown and the input event a
  // press may arrive as are fed through the same rule.
  const backspace = useRef(initialBackspaceState());
  useEffect(() => {
    backspace.current = draftChanged(backspace.current, draft, performance.now());
  }, [draft]);

  // Whether this delete (keydown Backspace or beforeinput
  // deleteContentBackward) takes the last chip; if so it is removed.
  function deletePressed(repeat: boolean | undefined, fieldEmpty: boolean): boolean {
    const r = backspacePressed(backspace.current, {
      now: performance.now(),
      repeat,
      draftEmpty: fieldEmpty,
    });
    backspace.current = r.state;
    if (r.removeChip) setChips((prev) => prev.slice(0, -1));
    return r.removeChip;
  }

  function onDraftChange(value: string) {
    // A comma is a delimiter: commit whole parts and keep the tail as the draft.
    if (value.includes(",")) {
      const parts = value.split(",");
      const tail = parts.pop() ?? "";
      addChips(parts.join(" "));
      setDraft(tail.replace(/^\s+/, ""));
    } else {
      setDraft(value);
    }
    setHighlight(-1);
  }

  function onTagKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Backspace") {
      if (deletePressed(e.repeat, e.currentTarget.value === "")) e.preventDefault();
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      if (highlight >= 0 && highlight < suggestions.length) {
        chooseSuggestion(suggestions[highlight]);
      } else {
        commitDraft();
      }
      return;
    }
    if (e.key === ",") {
      e.preventDefault();
      commitDraft();
      return;
    }
    if (e.key === "ArrowDown" && showSuggestions) {
      e.preventDefault();
      setHighlight((h) => Math.min(h + 1, suggestions.length - 1));
      return;
    }
    if (e.key === "ArrowUp" && showSuggestions) {
      e.preventDefault();
      setHighlight((h) => Math.max(h - 1, -1));
      return;
    }
    if (e.key === "Escape" && draft) {
      // First Escape clears the in-progress tag; a second closes the sheet.
      e.preventDefault();
      e.stopPropagation();
      setDraft("");
      setHighlight(-1);
    }
  }

  function finishTagBlur() {
    setTagFocused(false);
    setHighlight(-1);
    commitDraft();
  }

  // Leaving the field hides the suggestion row (and may turn the draft into
  // a chip), which reflows the sheet. If that happens mid-press, the control
  // that was pressed (Log watch, a chip's ×) moves out from under the
  // pointer and no click fires. So a blur caused by a pointer press waits
  // until the press has finished; the submitted tags already include any
  // draft, so nothing is lost in between.
  const pressing = useRef(false);
  const blurDeferred = useRef(false);
  const finishTagBlurRef = useRef(finishTagBlur);
  useEffect(() => {
    finishTagBlurRef.current = finishTagBlur;
  });

  useEffect(() => {
    let fallback: number | undefined;
    function settle() {
      window.clearTimeout(fallback);
      pressing.current = false;
      if (!blurDeferred.current) return;
      blurDeferred.current = false;
      finishTagBlurRef.current();
    }
    function onDown() {
      window.clearTimeout(fallback);
      pressing.current = true;
    }
    // A tap's mousedown/click arrive after pointerup, so the press normally
    // settles on click; the timer covers presses that end without one.
    function onUp() {
      window.clearTimeout(fallback);
      fallback = window.setTimeout(settle, 600);
    }
    function onClick() {
      window.setTimeout(settle, 0);
    }
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onUp, true);
    window.addEventListener("click", onClick, true);
    return () => {
      window.clearTimeout(fallback);
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onUp, true);
      window.removeEventListener("click", onClick, true);
    };
  }, []);

  function onTagFocus() {
    blurDeferred.current = false;
    setTagFocused(true);
  }

  function onTagBlur() {
    if (pressing.current) {
      blurDeferred.current = true;
      return;
    }
    finishTagBlur();
  }

  // The tag vocabulary for suggestions (the tag row is always shown).
  useEffect(() => {
    let cancelled = false;
    fetch("/api/tags")
      .then((r) => (r.ok ? r.json() : { tags: [] }))
      .then((d) => {
        if (cancelled || !Array.isArray(d.tags)) return;
        setVocab(d.tags.filter((t: unknown): t is string => typeof t === "string"));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const airDate = useMemo(() => airDateNoon(target.airDate), [target.airDate]);
  const airDateLabel = useMemo(
    () =>
      airDate
        ? new Intl.DateTimeFormat("en-US", {
            month: "short",
            day: "numeric",
            year: "numeric",
          }).format(airDate)
        : null,
    [airDate],
  );

  // The Sheet locks page scroll (touches may scroll inside this panel).
  const panelRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const drag = useRef<SheetDrag | null>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  // The sheet is at its tall "writing" detent (dragged up by the handle or
  // header, or the handle pressed): the note takes all the spare height.
  const [expanded, setExpanded] = useState(false);
  const tagInputRef = useRef<HTMLInputElement>(null);
  // The iOS software keyboard may send a delete as `beforeinput`
  // (deleteContentBackward) rather than a usable keydown, and may send no
  // keyup; a keyup, when it comes, ends the press.
  const deletePressedRef = useRef(deletePressed);
  useEffect(() => {
    deletePressedRef.current = deletePressed;
  });
  useEffect(() => {
    const el = tagInputRef.current;
    if (!el) return;
    function onBeforeInput(ev: InputEvent) {
      if (ev.inputType !== "deleteContentBackward" || !el) return;
      if (deletePressedRef.current(undefined, el.value === "")) ev.preventDefault();
    }
    function onKeyUp(ev: KeyboardEvent) {
      if (ev.key === "Backspace") backspace.current = backspaceReleased(backspace.current);
    }
    el.addEventListener("beforeinput", onBeforeInput);
    el.addEventListener("keyup", onKeyUp);
    return () => {
      el.removeEventListener("beforeinput", onBeforeInput);
      el.removeEventListener("keyup", onKeyUp);
    };
  }, [view.kind]);
  const chipsRef = useRef<HTMLDivElement>(null);
  // A chip added (or the field focused) in a scrolled tag row: bring the
  // end of the row, where the new chip and the field are, into view.
  const chipCount = chips.length;
  useEffect(() => {
    const el = chipsRef.current;
    if (el && tagFocused) el.scrollTop = el.scrollHeight;
  }, [chipCount, tagFocused]);

  // The iOS keyboard: how much of the layout viewport the visual viewport no
  // longer covers (the keyboard and its accessory bar), measured as
  // HistoryControls does; null while it is down (or a hardware keyboard is
  // used, which shrinks nothing).
  // The keyboard can show up two ways: over the page (the visual viewport
  // shrinks inside an unchanged layout viewport: Safari's tab), or by the
  // layout viewport itself shrinking (seen on iOS 27 home-screen apps, where
  // the old measure alone read no keyboard at all). `inset` is the part over
  // the layout viewport (padding); `resized` is how much the layout viewport
  // shrank since a text field took focus (measured against its height with
  // nothing being typed into). Either way, more than 120pt is a keyboard.
  const [keyboard, setKeyboard] = useState<{
    inset: number;
    visible: number;
    resized: number;
    // Focus has left the fields: the keyboard is going (or gone, not yet
    // reported). The sheet is already laid out for no keyboard then.
    leaving: boolean;
  } | null>(null);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    let frame = 0;
    let fullHeight = window.innerHeight;
    let fullWidth = window.innerWidth;
    const typing = () => {
      const el = document.activeElement;
      return el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && el.type !== "checkbox");
    };
    // A keyboard "session": from a text field's keyboard covering more than
    // 120pt until, after focus has left the fields, both measures are back
    // to (near) zero for two frames in a row, or KEYBOARD_SETTLE_MS have
    // passed. In between the sheet follows the keyboard's actual height,
    // also while it slides away, so nothing jumps when the session ends.
    // Assumed order on iOS: blur first, then the viewport's resize events
    // (late, often several during the slide); hence the frame-by-frame
    // watch after blur and the timeout if they never come.
    const session = { on: false, zeroFrames: 0, leftAt: 0 };
    // Development only, `?kbdebug` in the URL: a live readout of the raw
    // numbers, to see on a phone which signal lags after the keyboard goes.
    const debug =
      !isProduction() && new URLSearchParams(window.location.search).has("kbdebug")
        ? Object.assign(document.body.appendChild(document.createElement("pre")), {
            style:
              "position:fixed;top:env(safe-area-inset-top);left:4px;z-index:200;margin:0;padding:4px;font:10px/1.3 monospace;color:#9f9;background:rgba(0,0,0,.75);pointer-events:none",
          })
        : null;
    const measure = () => {
      frame = 0;
      // Pinch-zoomed: leave it where it is rather than chase the zoom.
      if (vv.scale > 1.01) return;
      const t = typing();
      // The layout height with no keyboard: taken while nothing is being
      // typed into and no keyboard session is under way (and again after a
      // rotation); during one it only ever grows.
      if ((!t && !session.on) || window.innerWidth !== fullWidth) {
        fullHeight = window.innerHeight;
        fullWidth = window.innerWidth;
      } else if (window.innerHeight > fullHeight) {
        fullHeight = window.innerHeight;
      }
      const inset = Math.max(0, Math.round(window.innerHeight - (vv.height + vv.offsetTop)));
      const resized = Math.max(0, Math.round(fullHeight - window.innerHeight));
      const visible = Math.round(vv.height);
      if (debug) {
        debug.textContent = `innerH ${window.innerHeight} full ${fullHeight}\nvv.h ${vv.height.toFixed(1)} vv.top ${vv.offsetTop.toFixed(1)}\ninset ${inset} resized ${resized} typing ${t}\nsession ${session.on} since blur ${session.leftAt ? Math.round(performance.now() - session.leftAt) : "-"}ms`;
      }
      if (!session.on) {
        if (!(t && inset + resized > 120)) {
          setKeyboard(null);
          return;
        }
        session.on = true;
        session.zeroFrames = 0;
        session.leftAt = 0;
      }
      if (t) session.leftAt = 0;
      else if (!session.leftAt) session.leftAt = performance.now();
      session.zeroFrames = inset + resized <= 2 ? session.zeroFrames + 1 : 0;
      const gone = !t && session.zeroFrames >= 2;
      const timedOut = !t && performance.now() - session.leftAt > KEYBOARD_SETTLE_MS;
      if (gone || timedOut) {
        session.on = false;
        session.zeroFrames = 0;
        session.leftAt = 0;
        fullHeight = window.innerHeight;
        setKeyboard(null);
        return;
      }
      const leaving = !t;
      setKeyboard((prev) =>
        prev && prev.inset === inset && prev.visible === visible && prev.resized === resized && prev.leaving === leaving
          ? prev
          : { inset, visible, resized, leaving },
      );
      // Focus has left the fields: watch every frame until it settles.
      if (!t) schedule();
    };
    function schedule() {
      if (!frame) frame = requestAnimationFrame(measure);
    }
    // The layout viewport growing back after the keyboard: re-pin the sheet
    // to the screen's bottom right away, in this frame (the measure above
    // runs a frame later, which showed as the sheet dipping below the edge
    // for a frame or two).
    function onWindowResize() {
      const panel = panelRef.current;
      if (panel && session.on && !typing()) {
        const resized = Math.max(0, Math.round(fullHeight - window.innerHeight));
        panel.style.marginBottom = resized ? `-${resized}px` : "";
      }
      schedule();
    }
    vv.addEventListener("resize", schedule);
    vv.addEventListener("scroll", schedule);
    window.addEventListener("resize", onWindowResize);
    window.addEventListener("focusin", schedule);
    window.addEventListener("focusout", schedule);
    schedule();
    return () => {
      if (frame) cancelAnimationFrame(frame);
      vv.removeEventListener("resize", schedule);
      vv.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", onWindowResize);
      window.removeEventListener("focusin", schedule);
      window.removeEventListener("focusout", schedule);
      debug?.remove();
    };
  }, []);

  // With the keyboard up the panel stays anchored to the bottom of the
  // screen, its surface running on behind the keyboard and its accessory bar
  // (so the page never shows through them), while its content sits above
  // them: bottom padding of the keyboard's height, and a cap that keeps the
  // content inside the visible area with a small gap at the top.
  //
  // Once focus leaves the fields (blur comes first on iOS; the viewport
  // reports the keyboard going only later, in steps, or not at all) the
  // sheet takes its final layout at once: no keyboard padding, and if the
  // layout viewport is still shrunk, pinned to the screen's real bottom by
  // a negative margin that follows it growing back. Its footer is then
  // already in its resting place, so nothing waits for the viewport and
  // nothing is drawn mid-screen; the sheet just rides down from where it
  // was over KEYBOARD_LEAVE_MS, with the keyboard.
  const keyboardUp = keyboard !== null && !keyboard.leaving;
  const wasLeaving = useRef(false);
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    if (!keyboard) {
      panel.style.paddingBottom = "";
      panel.style.maxHeight = "";
      panel.style.marginBottom = "";
      wasLeaving.current = false;
      return;
    }
    if (keyboard.leaving) {
      // How far above its final place the content sat.
      const lift = keyboard.inset + keyboard.resized;
      panel.style.paddingBottom = "";
      panel.style.maxHeight = "";
      panel.style.marginBottom = keyboard.resized ? `-${keyboard.resized}px` : "";
      if (!wasLeaving.current && lift > 0 && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        panel.animate([{ transform: `translateY(-${lift}px)` }, { transform: "translateY(0)" }], {
          duration: KEYBOARD_LEAVE_MS,
          easing: "cubic-bezier(.32,.72,0,1)",
        });
      }
      wasLeaving.current = true;
      return;
    }
    wasLeaving.current = false;
    // A layout viewport that shrank would leave the sheet's bottom at the
    // keyboard's top edge, with the page showing through the (translucent)
    // accessory bar and around the keyboard's rounded corners. On phones the
    // sheet instead runs on to the screen's real bottom (the negative margin
    // the leaving layout above uses too), so whatever is behind the keyboard
    // is always the sheet itself, however short the sheet is; the padding
    // keeps its content above the keyboard either way. (A centred dialog, sm
    // and up, is left where it is.)
    const below = keyboard.resized && !window.matchMedia("(min-width: 640px)").matches ? keyboard.resized : 0;
    panel.style.marginBottom = below ? `-${below}px` : "";
    panel.style.paddingBottom = `${keyboard.inset + below}px`;
    panel.style.maxHeight = `${keyboard.visible + keyboard.inset + below - 8}px`;
  }, [keyboard]);
  // Writing the note with the on-screen keyboard: the visibility line and
  // Log watch / Save step aside for the note. They come back in their
  // resting place: when focus moves to the tag field (the keyboard stays,
  // so above it), or as soon as focus leaves the fields (the sheet is laid
  // out for no keyboard from then on, see above), fading in as it rides
  // down. `writingOnKeyboard` keeps its name for "the footer is stepped
  // aside".
  const [noteFocused, setNoteFocused] = useState(false);
  const writingOnKeyboard = keyboardUp && (noteFocused || !tagFocused);
  // A short fade as they come back (none with reduced motion: globals.css).
  const footerRef = useRef<HTMLDivElement>(null);
  const visibilityRowRef = useRef<HTMLDivElement>(null);
  const footerWasAside = useRef(writingOnKeyboard);
  useLayoutEffect(() => {
    if (footerWasAside.current && !writingOnKeyboard) {
      for (const el of [footerRef.current, visibilityRowRef.current]) {
        if (!el) continue;
        el.classList.remove("sheet-footer-in");
        void el.offsetWidth;
        el.classList.add("sheet-footer-in");
      }
    }
    footerWasAside.current = writingOnKeyboard;
  }, [writingOnKeyboard]);
  // While a press on the header's Log / Save is under way: keeps that button
  // in place even if the press blurs the note first (see headerCta below).
  const [ctaHeld, setCtaHeld] = useState(false);
  // With the keyboard up (and in the tall detent) the rows are a column in
  // which only the note gives way: it shrinks down to a line and scrolls
  // inside itself, so no row is ever cut off by the sheet's edge.
  const fitted = expanded || keyboardUp;

  // The note field is two lines at rest and grows with its text (to a cap;
  // past that it scrolls inside itself). Expanded, it fills the spare height.
  useLayoutEffect(() => {
    const el = noteRef.current;
    if (!el) return;
    if (expanded) {
      el.style.height = "";
      return;
    }
    el.style.height = "auto";
    // With the keyboard up the column decides how much of it shows.
    el.style.height = `${keyboardUp ? el.scrollHeight : Math.min(el.scrollHeight, 200)}px`;
  }, [note, view.kind, expanded, keyboardUp]);

  // The px height of the expanded detent right now (it follows the viewport).
  function expandedPx(panel: HTMLElement): number {
    const was = panel.style.height;
    panel.style.height = EXPANDED_HEIGHT;
    const px = panel.getBoundingClientRect().height;
    panel.style.height = was;
    return px;
  }

  // Animate the panel's height `from` -> `to` px, then leave it at `end`
  // (the expanded calc, or "" for the compact detent's own height).
  function settleHeight(panel: HTMLElement, from: number, to: number, end: string) {
    panel.style.height = `${from}px`;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduce || Math.abs(from - to) < 1) {
      panel.style.transition = "";
      panel.style.height = end;
      return;
    }
    void panel.offsetHeight;
    panel.style.transition = "height .28s cubic-bezier(.32,.72,0,1)";
    panel.style.height = `${to}px`;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      panel.removeEventListener("transitionend", finish);
      panel.style.transition = "";
      panel.style.height = end;
    };
    panel.addEventListener("transitionend", finish);
    window.setTimeout(finish, 400);
  }

  // Switch detents. Expanding animates straight to the tall height;
  // collapsing first lets the compact layout render, then animates from the
  // tall height down to what it measures (useLayoutEffect below).
  const collapseFrom = useRef<number | null>(null);
  function setDetent(next: boolean, fromPx?: number) {
    const panel = panelRef.current;
    if (!panel) {
      setExpanded(next);
      return;
    }
    const from = fromPx ?? panel.getBoundingClientRect().height;
    if (next) {
      // The writing space is the note: fold the date picker away.
      setDateOpen(false);
      setExpanded(true);
      settleHeight(panel, from, expandedPx(panel), EXPANDED_HEIGHT);
    } else {
      collapseFrom.current = from;
      setExpanded(false);
    }
  }
  useLayoutEffect(() => {
    const panel = panelRef.current;
    const from = collapseFrom.current;
    if (expanded || !panel || from === null) return;
    collapseFrom.current = null;
    panel.style.transition = "";
    panel.style.height = "";
    const to = panel.getBoundingClientRect().height;
    settleHeight(panel, from, to, "");
  }, [expanded]);

  // A drag that moved the sheet must not also count as a tap on the handle.
  const suppressHandleClick = useRef(false);

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (!window.matchMedia("(max-width: 639px)").matches) return;
    const from = e.target as HTMLElement;
    // The wheel columns scroll themselves and the fields need their own
    // pointer handling, so gestures starting there are never sheet drags.
    if (from.closest(".wheel-col, .tag-chips, input, textarea, [data-sheet-cta]")) return;
    const fromHeader = headerRef.current?.contains(from) ?? false;
    const atTop = (scrollRef.current?.scrollTop ?? 0) <= 0;
    // Expanded, only the handle and header move the sheet.
    if (expanded ? !fromHeader : !fromHeader && !atTop) return;
    drag.current = {
      pointerId: e.pointerId,
      mode: null,
      fromHeader,
      startH: 0,
      startX: e.clientX,
      startY: e.clientY,
      lastY: e.clientY,
      lastT: e.timeStamp,
      velocity: 0,
      dy: 0,
      active: false,
    };
    // Follow this pointer wherever it goes until it is released: a drag up
    // from the handle leaves the panel at once (a finger's touch is
    // captured implicitly; a mouse's is not), and the panel only captures
    // the pointer once the drag is claimed.
    const move = (ev: PointerEvent) => onPointerMove(ev);
    const end = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      onPointerEnd(ev);
      // A click that follows this gesture comes in the same task; a later
      // one (a tap, Enter) is the handle's own again.
      window.setTimeout(() => {
        suppressHandleClick.current = false;
      }, 0);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  }

  function onPointerMove(e: PointerEvent) {
    const state = drag.current;
    const panel = panelRef.current;
    if (!state || !panel || e.pointerId !== state.pointerId) return;

    const dy = e.clientY - state.startY;
    const dx = e.clientX - state.startX;
    if (!state.active) {
      // Claim the gesture only once it reads as a vertical drag the sheet
      // owns: down to dismiss (compact) or to collapse (expanded, header
      // only), up to expand (compact, header only). Anything else belongs to
      // the content and releases the sheet's claim.
      const down = dy > DRAG_START_PX && dy > Math.abs(dx);
      const up = dy < -DRAG_START_PX && -dy > Math.abs(dx);
      if (down || up) {
        if (up && (expanded || !state.fromHeader)) {
          drag.current = null;
          return;
        }
        state.mode = down && !expanded ? "dismiss" : "resize";
        state.active = true;
        state.startH = panel.getBoundingClientRect().height;
        panel.setPointerCapture(state.pointerId);
        panel.style.animation = "none";
        panel.style.transition = "none";
        suppressHandleClick.current = true;
      } else {
        if (Math.abs(dx) > DRAG_START_PX) drag.current = null;
        return;
      }
    }

    const dt = e.timeStamp - state.lastT;
    if (dt > 0) {
      state.velocity = (e.clientY - state.lastY) / dt;
      state.lastY = e.clientY;
      state.lastT = e.timeStamp;
    }
    if (state.mode === "resize") {
      // The panel follows the finger between the detents (never past them).
      state.dy = dy;
      const tall = expandedPx(panel);
      const h = Math.min(tall, Math.max(expanded ? 200 : state.startH, state.startH - dy));
      panel.style.height = `${h}px`;
      return;
    }
    state.dy = Math.max(0, dy);
    panel.style.transform = `translateY(${state.dy}px)`;
  }

  function onPointerEnd(e: PointerEvent) {
    const state = drag.current;
    const panel = panelRef.current;
    if (!state || e.pointerId !== state.pointerId) return;
    drag.current = null;
    if (!state.active || !panel) return;
    if (panel.hasPointerCapture(state.pointerId)) {
      panel.releasePointerCapture(state.pointerId);
    }
    if (state.mode === "resize") {
      const h = panel.getBoundingClientRect().height;
      const tall = expandedPx(panel);
      if (!expanded) {
        const share = (h - state.startH) / Math.max(1, tall - state.startH);
        const grow =
          state.velocity < -DETENT_FLICK_PX_PER_MS ||
          (share > DETENT_SHARE && state.velocity <= DETENT_FLICK_PX_PER_MS);
        if (grow) setDetent(true, h);
        else settleHeight(panel, h, state.startH, "");
      } else {
        const shrink =
          state.velocity > DETENT_FLICK_PX_PER_MS ||
          (state.startH - h > (state.startH - 200) * DETENT_SHARE &&
            state.velocity >= -DETENT_FLICK_PX_PER_MS);
        if (shrink) setDetent(false, h);
        else settleHeight(panel, h, tall, EXPANDED_HEIGHT);
      }
      return;
    }
    const flicked = state.velocity > FLICK_PX_PER_MS && state.dy > FLICK_MIN_PX;
    if (state.dy > DISMISS_PX || flicked) {
      onClose();
      return;
    }
    panel.style.transition = "transform .2s cubic-bezier(.32,.72,0,1)";
    panel.style.transform = "translateY(0)";
  }

  function resetFields(watch?: ExistingWatch) {
    setChips(watch?.tags ?? []);
    setDraft("");
    setHighlight(-1);
    setNote(watch?.note ?? "");
    setNoteVisPicked(null);
    setError(null);
    setConfirmDelete(false);
    scrollRef.current?.scrollTo({ top: 0 });
  }

  // Opened for one log (the note page's Edit): load it once, on mount.
  useEffect(() => {
    if (editRkey) void onEditExisting();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editRkey]);

  function openEdit(watch: ExistingWatch, siblings: ExistingWatch[]) {
    const t = Date.parse(watch.watchedAt);
    setEditDate(Number.isNaN(t) ? todayNoon() : new Date(t));
    // An undated log opens on Year with the wheel on "Unknown".
    setEditUndated(Number.isNaN(t));
    setEditPrecision(Number.isNaN(t) ? "year" : (watch.watchedAtPrecision ?? "exact"));
    resetFields(watch);
    setDateOpen(false);
    setView({ kind: "edit", watch, siblings });
    // A draft of this edit comes back only onto the same, unchanged log.
    const store = draftStore();
    const key = draftKeyFor(watch.rkey);
    const d = store && key ? loadDraft(store, key, Date.now()) : null;
    if (d && store && key) {
      if (d.base === editBase(watch)) {
        setNote(d.note);
        setChips(d.chips);
        setDraft(d.tagDraft);
        setEditDate(new Date(d.date));
        setEditPrecision(d.precision);
        setEditUndated(d.undated);
        setNoteVisPicked(d.visibility);
        if (d.expanded) window.requestAnimationFrame(() => setDetent(true));
        if (returnedFromSignIn) setRestoredNotice(true);
      } else {
        clearDraft(store, key);
      }
    }
  }

  function backToLog() {
    ++watchesSeq.current;
    resetFields();
    setDateOpen(false);
    setView({ kind: "log" });
  }

  function backFromEdit(siblings: ExistingWatch[]) {
    if (editRkey) {
      onClose();
      return;
    }
    if (siblings.length > 1) {
      resetFields();
      setView({ kind: "list", watches: siblings });
    } else {
      backToLog();
    }
  }

  async function onEditExisting() {
    const seq = ++watchesSeq.current;
    setError(null);
    setView({ kind: "loading" });
    try {
      const qs = new URLSearchParams({
        show: String(target.tmdbId),
        season: String(target.season),
        episode: String(target.episode),
      });
      const body = await apiJson<{ watches: unknown }>(
        `/api/log/watches?${qs}`,
        { cache: "no-store" },
        "Couldn't load your logs",
      );
      const watches: ExistingWatch[] = Array.isArray(body.watches)
        ? body.watches
        : [];
      if (seq !== watchesSeq.current) return;
      if (editRkey) {
        const one = watches.find((w) => w.rkey === editRkey);
        if (!one) {
          setView({ kind: "failed", message: "Couldn't find this log. Try again in a moment." });
          return;
        }
        openEdit(one, [one]);
        // A long note opens in the tall writing space.
        if ((one.note ?? "").length > 280 || (one.note ?? "").split("\n").length > 6) setDetent(true);
        return;
      }
      if (watches.length === 0) setView({ kind: "none" });
      else if (watches.length === 1) openEdit(watches[0], watches);
      else setView({ kind: "list", watches });
    } catch (err) {
      if (seq !== watchesSeq.current) return;
      setView({
        kind: "failed",
        message: err instanceof Error ? err.message : "Couldn't load your logs",
      });
    }
  }

  // Where an existing log's note is kept now (null: it has none).
  function homeOf(watch: ExistingWatch): NoteVisibility | null {
    if (!watch.note) return null;
    return watch.notePrivate ? "private" : watch.noteFriends ? "friends" : "public";
  }

  // The visibility the control shows (and a save sends), or null when there
  // is no control: the owner's pick, else the note's own home, else the
  // Settings default.
  function noteVisibilityFor(watch: ExistingWatch | null): NoteVisibility | null {
    if (!noteChoice) return null;
    return noteVisPicked ?? (watch ? homeOf(watch) : null) ?? noteChoice;
  }

  // What Save would send: only the fields that differ from the record as
  // loaded, so an untouched field is never rewritten from a stale copy.
  function editChanges(watch: ExistingWatch): Record<string, unknown> {
    const changes: Record<string, unknown> = {};
    const was = Date.parse(watch.watchedAt);
    const wasP = Number.isNaN(was) ? undefined : watch.watchedAtPrecision;
    const next = pickedWhen(editDate, editPrecision, editUndated);
    if (next.watchedAt === undefined) {
      // null clears the date (the route drops it and any precision).
      if (!Number.isNaN(was)) changes.watchedAt = null;
    } else {
      // Compared at the log's own precision, so an untouched coarse log is
      // never rewritten.
      const same =
        !Number.isNaN(was) &&
        next.watchedAtPrecision === wasP &&
        (wasP
          ? periodStart(editDate, wasP).getTime() === periodStart(new Date(was), wasP).getTime()
          : editDate.getTime() === was);
      if (!same) {
        changes.watchedAt = next.watchedAt;
        // null removes a precision the log had: the new date is exact.
        if (next.watchedAtPrecision) changes.watchedAtPrecision = next.watchedAtPrecision;
        else if (wasP) changes.watchedAtPrecision = null;
      }
    }
    // Tags go as a change (added / explicitly removed), applied by the route
    // to the record's tags as stored, so a save never drops a tag the sheet
    // didn't remove (src/lib/tagEdit.ts).
    const tagEdit = tagEditBetween(watch.tags, tags);
    if (tagEdit) Object.assign(changes, tagEdit);
    const text = note.trim();
    const vis = noteVisibilityFor(watch);
    if (text !== (watch.note ?? "").trim()) {
      changes.note = text;
      if (vis) changes.noteVisibility = vis;
    } else if (vis && text && vis !== homeOf(watch)) {
      // Same words, other home: moved by the route.
      changes.note = text;
      changes.noteVisibility = vis;
    }
    return changes;
  }

  async function onSave(watch: ExistingWatch) {
    const checked = noteText ? checkNote(noteText) : null;
    if (checked && !checked.ok) {
      setError(checked.error);
      return;
    }
    const changes = editChanges(watch);
    if (Object.keys(changes).length === 0) {
      onClose();
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await apiJson(
        "/api/log/watch",
        { method: "PUT", json: { rkey: watch.rkey, ...changes } },
        "Failed to save",
      );
      finishDraft(watch.rkey);
      showToast(changes.note === "" ? `Removed the note on ${episodeLabel}.` : `Saved ${episodeLabel}.`);
      onEdited?.({ unwatched: false, noteRemoved: changes.note === "" });
      if (refreshAfter) router.refresh();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save");
    } finally {
      setSubmitting(false);
    }
  }

  useEffect(() => {
    if (!confirmDelete) return;
    const timer = window.setTimeout(() => setConfirmDelete(false), 4000);
    return () => window.clearTimeout(timer);
  }, [confirmDelete]);

  async function onDelete(watch: ExistingWatch) {
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setConfirmDelete(false);
    setSubmitting(true);
    setError(null);
    try {
      const body = await apiJson<{ warning: unknown; unwatched: unknown }>(
        "/api/log/watch",
        { method: "DELETE", json: { rkey: watch.rkey } },
        "Failed to delete",
      );
      if (typeof body.warning === "string") showToast(body.warning, "warning");
      else showToast(`Deleted a log of ${episodeLabel}.`);
      finishDraft(watch.rkey);
      onEdited?.({ unwatched: body.unwatched === true, deleted: true });
      if (refreshAfter) router.refresh();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete");
    } finally {
      setSubmitting(false);
    }
  }

  // "Edit existing" found no diary log of a watched episode (older logs,
  // imports): take it off the shelf instead. Second tap confirms, as with
  // "Delete log"; the route refuses if a diary log turned up meanwhile.
  async function onUnwatchShelfOnly() {
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setConfirmDelete(false);
    setSubmitting(true);
    setError(null);
    try {
      const body = await apiJson<{ unwatched: unknown }>(
        "/api/log/watch",
        {
          method: "DELETE",
          json: {
            show: target.tmdbId,
            season: target.season,
            episode: target.episode,
          },
        },
        "Couldn't mark it unwatched",
      );
      showToast(
        body.unwatched === true
          ? `Marked ${episodeLabel} unwatched.`
          : `${episodeLabel} was already unwatched.`,
      );
      onEdited?.({ unwatched: true });
      router.refresh();
      onClose();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Couldn't mark it unwatched",
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function onSubmit() {
    // The shared note limit, before anything is sent (the route checks too).
    const checked = noteText ? checkNote(noteText) : null;
    if (checked && !checked.ok) {
      setError(checked.error);
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const picked = currentWhen();
      await apiJson(
        "/api/log",
        {
          method: "POST",
          json: {
            tmdbId: target.tmdbId,
            mediaType: target.mediaType,
            title: target.title,
            ...picked,
            tags,
            note: note.trim() || undefined,
            // Only with a note, and only when the sheet offered the choice.
            ...(note.trim() && shownVisibility ? { noteVisibility: shownVisibility } : {}),
            // No rewatch field: the server sets it when the episode is already
            // in the account's history (a Rewatch control may return later).
            season: target.season,
            episode: target.episode,
          },
        },
        "Failed to log",
      );

      // The primary log succeeded from here on, so a catch-up failure is a
      // warning toast rather than a failed submit.
      let added = 0;
      let warning: string | null = null;
      if (catchUpEligible && catchUp) {
        try {
          const body = await apiJson<{ added: unknown }>(
            "/api/log/catch-up",
            {
              method: "POST",
              json: {
                tmdbId: target.tmdbId,
                title: target.title,
                season: target.season,
                episode: target.episode,
                ...picked,
              },
            },
            "Failed to catch up",
          );
          added = typeof body.added === "number" ? body.added : 0;
        } catch (err) {
          warning = err instanceof Error ? err.message : "Failed to catch up";
        }
      }

      // No success panel: the sheet closes and a toast confirms.
      if (warning) {
        showToast(
          `Logged ${episodeLabel}, but catching up failed: ${warning}`,
          "warning",
        );
      } else {
        showToast(
          added > 0
            ? `Logged ${target.title} and ${plural(added, "earlier episode")}.`
            : `Logged ${target.title}.`,
        );
      }
      finishDraft();
      onLogged?.(
        {
          watchedAt: picked.watchedAt ?? "",
          ...(picked.watchedAtPrecision ? { watchedAtPrecision: picked.watchedAtPrecision } : {}),
        },
        { caughtUp: catchUpEligible && catchUp && !warning },
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to log");
    } finally {
      setSubmitting(false);
    }
  }

  const editing = view.kind === "edit" ? view : null;
  const shownVisibility = noteVisibilityFor(editing ? editing.watch : null);
  const editDirty = editing
    ? Object.keys(editChanges(editing.watch)).length > 0
    : false;

  // ---- Drafts (@/lib/logDraft): what is written here survives closing the
  // sheet, a reload and a sign-in round trip. Local to this device, keyed by
  // account and episode (and log, for the edit sheet).
  function draftKeyFor(rkey?: string): string | null {
    const did = draftAccount();
    if (!did) return null;
    return draftKey(did, {
      tmdbId: target.tmdbId,
      season: target.season,
      episode: target.episode,
      ...(rkey ? { rkey } : {}),
    });
  }
  const [restoredNotice, setRestoredNotice] = useState(false);
  const noteOptions = useNoteOptions();
  // Set once the log or save went through: nothing is saved after that.
  const draftDone = useRef(false);

  // A new log's draft comes back once, when the sheet opens on logging.
  const restoredNew = useRef(false);
  useEffect(() => {
    if (restoredNew.current || view.kind !== "log") return;
    restoredNew.current = true;
    const store = draftStore();
    const key = draftKeyFor();
    const d = store && key ? loadDraft(store, key, Date.now()) : null;
    if (!d) return;
    setNote(d.note);
    setChips(d.chips);
    setDraft(d.tagDraft);
    if (d.dateSet) {
      setPickedSet(true);
      setPickedDate(new Date(d.date));
      setPickedPrecision(d.precision);
      setPickedUndated(d.undated);
      setPickerKey((k) => k + 1);
    }
    setNoteVisPicked(d.visibility);
    if (d.catchUp) void onToggleCatchUp(true);
    if (d.expanded) window.requestAnimationFrame(() => setDetent(true));
    if (returnedFromSignIn) setRestoredNotice(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view.kind]);

  // What the sheet holds now, as a draft (null: nothing to keep).
  function currentDraft(): { key: string; draft: Omit<LogDraft, "savedAt"> | null } | null {
    if (view.kind === "log") {
      const key = draftKeyFor();
      if (!key) return null;
      const d = {
        note,
        chips,
        tagDraft: draft,
        dateSet: pickedSet,
        date: pickedDate.toISOString(),
        precision: pickedPrecision,
        undated: pickedUndated,
        visibility: noteVisPicked,
        catchUp,
        expanded,
      };
      return { key, draft: isEmptyDraft(d) ? null : d };
    }
    if (view.kind === "edit") {
      const key = draftKeyFor(view.watch.rkey);
      if (!key) return null;
      return {
        key,
        draft: editDirty
          ? {
              note,
              chips,
              tagDraft: draft,
              dateSet: true,
              date: editDate.toISOString(),
              precision: editPrecision,
              undated: editUndated,
              visibility: noteVisPicked,
              catchUp: false,
              expanded,
              base: editBase(view.watch),
            }
          : null,
      };
    }
    return null;
  }
  function flushDraft() {
    if (draftDone.current) return;
    const store = draftStore();
    const cur = currentDraft();
    if (!store || !cur) return;
    if (cur.draft) saveDraft(store, cur.key, cur.draft, Date.now());
    else clearDraft(store, cur.key);
  }
  const flushRef = useRef(flushDraft);
  useEffect(() => {
    flushRef.current = flushDraft;
  });
  // Saved a moment after each change (and once more as the sheet closes).
  const draftSignature = JSON.stringify(currentDraft());
  useEffect(() => {
    const t = window.setTimeout(() => flushRef.current(), 400);
    return () => window.clearTimeout(t);
  }, [draftSignature]);
  useEffect(() => () => flushRef.current(), []);
  // The log or save went through: the draft is done with.
  function finishDraft(rkey?: string) {
    draftDone.current = true;
    const store = draftStore();
    const key = draftKeyFor(rkey);
    if (store && key) clearDraft(store, key);
  }

  // Leaving for the Friends / Private sign-in: keep the draft now and note
  // where to reopen the sheet on the way back (LogDraftReopener).
  function beforeSignIn() {
    flushDraft();
    const store = draftStore();
    const did = draftAccount();
    if (!store || !did) return;
    markReturn(
      store,
      did,
      {
        path: `${window.location.pathname}${window.location.search}`,
        target,
        ...(view.kind === "edit" ? { rkey: view.watch.rkey } : {}),
      },
      Date.now(),
    );
  }

  // The log / edit body as a column when fitted: every row keeps its height
  // except the note's.
  const fittedBody = expanded
    ? "flex flex-1 flex-col [&>*]:shrink-0"
    : keyboardUp
      ? "flex min-h-0 flex-col [&>*]:shrink-0"
      : "";

  // Tags and note: the same rows when logging and when editing a log, always
  // shown (no disclosure), each a plain row between hairlines.
  const noteText = note.trim();
  const noteCount = useMemo(() => graphemeCount(noteText), [noteText]);
  const tagsAndNote = (
    <>
      <div>
        {/* The whole row (44pt at rest) takes the tap and focuses the field.
            At most two rows of chips show; past that the row scrolls inside
            itself (the newest chip and the field kept in view). */}
        <div
          ref={chipsRef}
          onClick={(e) => {
            if (e.target === e.currentTarget) tagInputRef.current?.focus();
          }}
          className="tag-chips flex max-h-[104px] min-h-[44px] flex-wrap items-center gap-1.5 overflow-y-auto overscroll-contain py-1.5"
        >
          {chips.map((tag) => (
            <span
              key={tag}
              className="inline-flex items-center gap-1 rounded-full bg-white/10 py-1 pl-2.5 pr-1 text-xs text-gray-200"
            >
              {tag}
              <button
                type="button"
                // Keep focus in the input: this button unmounts
                // with its chip, which would drop focus to <body>.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => removeChip(tag)}
                aria-label={`Remove tag ${tag}`}
                className="flex h-4 w-4 items-center justify-center rounded-full text-gray-400 transition-colors hover:bg-white/10 hover:text-white"
              >
                <span aria-hidden="true" className="text-sm leading-none">
                  &times;
                </span>
              </button>
            </span>
          ))}
          <input
            ref={tagInputRef}
            type="text"
            value={draft}
            onChange={(e) => onDraftChange(e.target.value)}
            onKeyDown={onTagKeyDown}
            onFocus={onTagFocus}
            onBlur={onTagBlur}
            placeholder={chips.length === 0 ? "Add tags…" : "Add another…"}
            aria-label="Add a tag"
            role="combobox"
            aria-expanded={showSuggestions}
            aria-controls="tag-suggestion-list"
            aria-autocomplete="list"
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            className="h-8 min-w-[8ch] flex-1 bg-transparent text-sm placeholder-gray-500 outline-none"
          />
        </div>
        {showSuggestions && (
          <div
            ref={suggestionsRef}
            id="tag-suggestion-list"
            role="listbox"
            aria-label="Tag suggestions"
            className="flex flex-wrap gap-1.5 pb-3"
          >
            {suggestions.map((s, i) => (
              <button
                key={s}
                type="button"
                role="option"
                aria-selected={i === highlight}
                // Options are reached with the arrow keys, not
                // Tab: tabbing onto one blurs the input, which
                // unmounts the row and drops focus to <body>.
                tabIndex={-1}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => chooseSuggestion(s)}
                className={`rounded-full px-2.5 py-1 text-xs transition-colors ${
                  i === highlight
                    ? "bg-white/25 text-white"
                    : "bg-white/[0.07] text-gray-300 hover:bg-white/15 hover:text-white"
                }`}
              >
                {s}
              </button>
            ))}
          </div>
        )}
      </div>

      <div
        className={
          expanded
            ? "flex min-h-0 flex-1 flex-col !shrink"
            : keyboardUp
              ? "flex min-h-0 flex-col !shrink"
              : undefined
        }
      >
        <label htmlFor={noteId} className="sr-only">
          Note
        </label>
        <textarea
          ref={noteRef}
          id={noteId}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          onFocus={() => setNoteFocused(true)}
          onBlur={() => setNoteFocused(false)}
          rows={2}
          placeholder="Add note…"
          className={`block w-full resize-none bg-transparent py-3 text-sm leading-5 placeholder-gray-500 outline-none ${
            expanded ? "min-h-[120px] flex-1" : keyboardUp ? "min-h-[44px] shrink" : "min-h-[64px]"
          }`}
        />
        {/* How much is left, only near the limit (the note editors' style). */}
        {noteCount >= NOTE_COUNT_FROM && (
          <p
            className={`-mt-1 pb-1 text-right text-xs tabular-nums ${
              noteCount > MAX_NOTE_GRAPHEMES ? "text-red-300" : "text-gray-600"
            }`}
          >
            {noteCount}/{MAX_NOTE_GRAPHEMES}
          </p>
        )}
        {/* Editing a log whose note was emptied: saving removes the note
            (the log, its date and tags stay); "Delete log" is the other thing. */}
        {editing && editing.watch.note && !noteText && (
          <p className="-mt-1 pb-2 text-xs text-gray-500" data-note-removal>
            Saving removes the note. The log stays.
          </p>
        )}
        {/* Who can read the note: only once there is one to read, labelled so
            the choice reads as the note's. Its 44px targets' slack is taken
            back (-mt-2) so it sits close under the text. */}
        {noteText && shownVisibility && (
          <div
            ref={visibilityRowRef}
            className={`${expanded ? "" : "-mt-2"} ${writingOnKeyboard ? "hidden" : "flex"} items-center justify-between gap-3`}
          >
            <span className="text-sm text-gray-500">Note visibility</span>
            <NoteVisibilityPicker
              value={shownVisibility}
              onChange={setNoteVisPicked}
              disabled={submitting}
              className="-mr-2"
            />
          </div>
        )}
        <NoteGrantLine
          visibility={noteText && !writingOnKeyboard ? shownVisibility : null}
          onBeforeSignIn={beforeSignIn}
        />
        {restoredNotice && !writingOnKeyboard && (
          <p className="pb-2 text-xs text-gray-500">
            {needsGrant(shownVisibility, noteOptions)
              ? "Your note is still here."
              : "Signed in. Your note is still here."}
          </p>
        )}
      </div>
    </>
  );

  const errorLine = error && (
    <p role="alert" className="text-sm text-red-300">
      {error}
    </p>
  );

  // The episode's favorite heart, left of Log watch / Save: the same
  // FavoriteButton (glyph, states, optimistic toggle, re-sign-in) as the
  // episode page's, favoriting this episode (at.stim.tv.favoriteEpisode).
  // Its state is read when the sheet opens; until then an inert outline
  // holds its place so the row doesn't shift.
  const favoriteSubject = { tmdbId: target.tmdbId, season: target.season, episode: target.episode };
  const favoriteHeart =
    favoriteState === null ? (
      <span aria-hidden="true" className="flex h-12 w-12 shrink-0 items-center justify-center text-gray-700">
        <HeartIcon size={24} className="block" />
      </span>
    ) : (
      <FavoriteButton
        subject={favoriteSubject}
        title={target.title}
        initial={favoriteState}
        name={`${target.title} ${episodeLabel}`}
        size={24}
        className="flex h-12 w-12 items-center justify-center"
      />
    );

  const primaryClass =
    "w-full rounded-xl bg-white px-4 py-3 text-[15px] font-semibold text-black transition-colors active:bg-gray-200 hover:bg-gray-200 disabled:opacity-50";
  // Plain text buttons under the primary: no pill, at least 44px to tap.
  const textButtonClass =
    "flex min-h-[44px] items-center justify-center px-3 text-sm text-gray-400 transition-colors hover:text-gray-200 active:text-gray-200 disabled:opacity-50";

  // The Date row: the value that will be written, in grey; a tap opens the
  // picker under it (precisions, wheels, the "Unknown" year row, and the
  // Now / air-date shortcuts) and another tap folds it away again.
  function dateSection(opts: {
    value: DateRowValue;
    picker: React.ReactNode;
    onNow?: () => void;
    onAirDate?: () => void;
  }) {
    return (
      <div>
        <button
          type="button"
          onClick={() => setDateOpen((v) => !v)}
          aria-expanded={dateOpen}
          aria-controls={dateId}
          className="flex min-h-[44px] w-full items-center justify-between gap-3 text-left text-sm"
        >
          <span className="text-gray-200">Date</span>
          <span className="flex min-w-0 items-center gap-1.5 text-gray-400">
            {/* Spelled out on one line; a narrow phone drops the weekday
                before the year. */}
            <span className="truncate tabular-nums max-[359px]:hidden">
              {dateRowLabel(opts.value)}
            </span>
            <span className="truncate tabular-nums min-[360px]:hidden">
              {dateRowLabel(opts.value, { weekday: false })}
            </span>
            <ChevronDownIcon
              className={`h-4 w-4 shrink-0 transition-transform ${dateOpen ? "rotate-180" : ""}`}
            />
          </span>
        </button>
        {dateOpen && (
          <div id={dateId} className="pb-1 pt-1">
            {opts.picker}
            {(opts.onNow || opts.onAirDate) && (
              <div className={`-mb-1 flex ${opts.onNow && opts.onAirDate ? "justify-between" : "justify-center"}`}>
                {opts.onNow && (
                  <button
                    type="button"
                    onClick={opts.onNow}
                    aria-label="Use now"
                    className={`${textButtonClass} ${opts.onAirDate ? "-ml-3" : ""}`}
                  >
                    Now
                  </button>
                )}
                {opts.onAirDate && (
                  <button
                    type="button"
                    onClick={opts.onAirDate}
                    aria-label="Use air date"
                    className={`${textButtonClass} ${opts.onNow ? "-mr-3" : ""}`}
                  >
                    Aired {airDateLabel} · use this date
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  let body: React.ReactNode;
  let footer: React.ReactNode;

  if (view.kind === "log") {
    body = (
      <div className={`divide-y divide-white/[0.07] ${fittedBody}`}>
        {dateSection({
          value: pickedSet
            ? { date: pickedDate, precision: pickedPrecision, undated: pickedUndated }
            : { date: openedAt, precision: "exact" },
          picker: (
            <WheelDatePicker
              key={pickerKey}
              value={pickedDate}
              onChange={pickDate}
              precision={pickedPrecision}
              onPrecisionChange={pickPrecision}
              undated={pickedUndated}
              onUndatedChange={pickUndated}
              precisions={LOG_SHEET_PRECISIONS}
              showReadout={false}
            />
          ),
          onNow: pickedSet ? backToNow : undefined,
          onAirDate:
            airDate && (pickedPrecision === "day" || pickedPrecision === "exact")
              ? () => pickDate(onDayAt(airDate, pickedDate))
              : undefined,
        })}

        {catchUpEligible && (
          // One line, like the other rows: "Catch up", then what it does (or,
          // once ticked, what it will log) in the small grey text.
          <label className="flex min-h-[44px] cursor-pointer items-center gap-3">
            <input
              type="checkbox"
              checked={catchUp}
              onChange={(e) => onToggleCatchUp(e.target.checked)}
              aria-label="Catch up"
              aria-describedby={catchUpId}
              className="h-4 w-4 shrink-0 rounded accent-white"
            />
            <span className="flex min-w-0 items-baseline gap-2 whitespace-nowrap">
              <span className="shrink-0 text-sm text-gray-200">Catch up</span>
              <span id={catchUpId} className="truncate text-xs text-gray-500">
                {catchUpHelperText(catchUpPlan, episodeLabel)}
              </span>
            </span>
          </label>
        )}

        {tagsAndNote}

        {errorLine && <div className="py-2">{errorLine}</div>}
      </div>
    );
    footer = (
      <>
        <div className="flex items-center gap-1">
          {favoriteHeart}
          <button onClick={onSubmit} disabled={submitting} className={`${primaryClass} min-w-0 flex-1`}>
            {submitting ? "Logging…" : target.watched ? "Log again" : "Log watch"}
          </button>
        </div>
        {target.watched && (
          <button
            type="button"
            onClick={onEditExisting}
            disabled={submitting}
            className={`${textButtonClass} -mb-2 mt-1 w-full`}
          >
            Edit existing
          </button>
        )}
      </>
    );
  } else if (view.kind === "loading") {
    body = (
      <p role="status" className="py-6 text-center text-sm text-gray-500">
        Loading your logs…
      </p>
    );
    footer = (
      <button type="button" onClick={editRkey ? onClose : backToLog} className={`${textButtonClass} -my-2 w-full`}>
        Back
      </button>
    );
  } else if (view.kind === "list") {
    body = (
      <div>
        <p className="mb-1 text-sm text-gray-400">
          {view.watches.length} logs · newest first
        </p>
        <ul className="divide-y divide-white/[0.07]">
          {view.watches.map((w) => {
            const extra = [w.tags.join(" "), w.note ?? ""]
              .filter(Boolean)
              .join(" · ");
            return (
              <li key={w.rkey}>
                <button
                  type="button"
                  onClick={() => openEdit(w, view.watches)}
                  className="block min-h-[52px] w-full py-3 text-left transition-opacity active:opacity-60"
                >
                  <span className="block text-sm tabular-nums text-gray-100">
                    {watchLabel(w)}
                  </span>
                  {extra && (
                    <span className="mt-0.5 block truncate text-xs text-gray-500">
                      {extra}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    );
    footer = (
      <button type="button" onClick={backToLog} className={`${textButtonClass} -my-2 w-full`}>
        Back
      </button>
    );
  } else if (view.kind === "none") {
    body = (
      <>
        <p className="py-4 text-sm leading-relaxed text-gray-400">
          This episode is marked watched, but there&apos;s no diary log of it
          to edit. Imports can leave it that way.
        </p>
        {errorLine}
      </>
    );
    footer = (
      <div className="-my-2 flex justify-between">
        <button
          type="button"
          onClick={backToLog}
          disabled={submitting}
          className={`${textButtonClass} -ml-3`}
        >
          Back
        </button>
        <button
          type="button"
          onClick={onUnwatchShelfOnly}
          disabled={submitting}
          className={`${textButtonClass} -mr-3 ${
            confirmDelete ? "!text-red-300" : ""
          }`}
        >
          {submitting
            ? "Marking unwatched…"
            : confirmDelete
              ? "Tap again to mark unwatched"
              : "Mark as unwatched"}
        </button>
      </div>
    );
  } else if (view.kind === "failed") {
    body = (
      <p className="py-4 text-sm leading-relaxed text-gray-400">
        {view.message}
      </p>
    );
    footer = (
      <button type="button" onClick={backToLog} className={`${textButtonClass} -my-2 w-full`}>
        Back
      </button>
    );
  } else {
    const { watch, siblings } = view;
    body = (
      <div className={`divide-y divide-white/[0.07] ${fittedBody}`}>
        {dateSection({
          value: { date: editDate, precision: editPrecision, undated: editUndated },
          picker: (
            <WheelDatePicker
              value={editDate}
              onChange={setEditDate}
              precision={editPrecision}
              onPrecisionChange={setEditPrecision}
              undated={editUndated}
              onUndatedChange={setEditUndated}
              showReadout={false}
            />
          ),
          onAirDate:
            airDate && (editPrecision === "exact" || editPrecision === "day")
              ? () => setEditDate(onDayAt(airDate, editDate))
              : undefined,
        })}
        {tagsAndNote}
        {errorLine && <div className="py-2">{errorLine}</div>}
      </div>
    );
    footer = (
      <>
        <div className="flex items-center gap-1">
          {favoriteHeart}
          <button
            onClick={() => onSave(watch)}
            disabled={submitting || !editDirty}
            className={`${primaryClass} min-w-0 flex-1`}
          >
            {submitting ? "Saving…" : "Save"}
          </button>
        </div>
        <div className="-mb-2 mt-1 flex justify-between">
          <button
            type="button"
            onClick={() => backFromEdit(siblings)}
            disabled={submitting}
            className={`${textButtonClass} -ml-3`}
          >
            Back
          </button>
          <button
            type="button"
            onClick={() => onDelete(watch)}
            disabled={submitting}
            className={`${textButtonClass} -mr-3 ${
              confirmDelete ? "!text-red-300" : ""
            }`}
          >
            {confirmDelete ? "Tap again to delete" : "Delete log"}
          </button>
        </div>
      </>
    );
  }

  // While the note is being written on the on-screen keyboard the footer's
  // Log watch / Save steps aside; the header's X becomes that button, in the
  // same white style. It keeps the note focused through the tap: its
  // mousedown / pointerdown default (moving focus) is prevented, so the note
  // never blurs and the keyboard state can't flip mid-tap; and `ctaHeld`
  // keeps it mounted until the click lands even if something blurs the note
  // anyway.
  const ctaWatch = view.kind === "edit" ? view.watch : null;
  // The X and this button share one fixed slot and crossfade (the outgoing
  // one eases out as the incoming one eases in, both at once), in step with
  // the footer: both follow `writingOnKeyboard`.
  const ctaShown = (writingOnKeyboard || ctaHeld) && (view.kind === "log" || ctaWatch !== null);
  const headerCta =
    view.kind === "log" || ctaWatch ? (
      <button
        type="button"
        data-sheet-cta
        onPointerDown={(e) => {
          e.preventDefault();
          setCtaHeld(true);
          // A press that ends elsewhere (no click) lets go on its own.
          window.setTimeout(() => setCtaHeld(false), 1500);
        }}
        onPointerCancel={() => setCtaHeld(false)}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          window.setTimeout(() => setCtaHeld(false), 400);
          if (ctaWatch) void onSave(ctaWatch);
          else void onSubmit();
        }}
        disabled={submitting || (ctaWatch !== null && !editDirty)}
        className="group -mr-2 -mt-2 flex h-11 shrink-0 items-center px-2 disabled:cursor-default"
      >
        <span className="block rounded-xl bg-white px-3.5 py-1.5 text-sm font-semibold text-black transition-colors group-hover:bg-gray-200 group-active:bg-gray-200 group-disabled:opacity-50">
          {ctaWatch
            ? submitting
              ? "Saving…"
              : "Save"
            : submitting
              ? "Logging…"
              : "Log"}
        </span>
      </button>
    ) : null;
  const swapClass =
    "absolute right-0 top-0 transition-[opacity,transform] duration-200 ease-out motion-reduce:transition-none";

  return (
    <Sheet
      onClose={onClose}
      panelRef={panelRef}
      maxHeight="sheet-tall"
      labelledBy={headingId}
      panelProps={{
        onPointerDown,
      }}
    >
      <div ref={headerRef} className="shrink-0 touch-none">
        {/* The grab handle: drag it (or the header) up for a tall writing
            space and down again; press it to do the same from a keyboard. */}
        <button
          type="button"
          onClick={() => {
            if (suppressHandleClick.current) {
              suppressHandleClick.current = false;
              return;
            }
            setDetent(!expanded);
          }}
          aria-expanded={expanded}
          aria-label={expanded ? "Shrink the sheet" : "Expand for writing"}
          className="mx-auto flex h-5 w-24 items-start justify-center pt-2 sm:hidden"
        >
          <span className="block h-[5px] w-9 rounded-full bg-white/20" />
        </button>

        <div className="flex items-start justify-between gap-3 px-5 pt-1 sm:pt-6">
          <div id={headingId} className="min-w-0">
            <h2 className="text-lg font-semibold leading-tight">
              {target.title}
            </h2>
            <p className="mt-0.5 text-sm text-gray-400">
              {episodeLabel}
              {target.episodeName ? ` · ${target.episodeName}` : ""}
            </p>
          </div>
          {/* A fixed slot, so the title never reflows when the X and the
              header's Log / Save swap (they swap with the footer: only once
              the keyboard has settled). */}
          <div className="relative h-9 w-16 shrink-0">
            <div
              inert={ctaShown}
              className={`${swapClass} ${ctaShown ? "pointer-events-none scale-90 opacity-0" : "scale-100 opacity-100"}`}
            >
              <SheetClose onClick={onClose} />
            </div>
            {headerCta && (
              <div
                inert={!ctaShown}
                className={`${swapClass} ${ctaShown ? "scale-100 opacity-100" : "pointer-events-none scale-90 opacity-0"}`}
              >
                {headerCta}
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col">
        <div
          ref={scrollRef}
          className={`min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-5 ${
            fitted ? "flex flex-col" : ""
          }`}
        >
          {body}
        </div>

        {/* With the keyboard up the home indicator is under it: no safe-area
            padding; while the note is being written the footer steps aside. */}
        <div
          ref={footerRef}
          className={
            writingOnKeyboard && (view.kind === "log" || view.kind === "edit")
              ? "hidden"
              : keyboardUp
                ? "px-5 pb-2 pt-2"
                : "sheet-pad-bottom px-5 pt-2"
          }
        >
          {footer}
        </div>
      </div>
    </Sheet>
  );
}

