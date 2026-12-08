"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import BingeBadge from "@/components/BingeBadge";
import { useHistoryView } from "@/components/HistoryView";
import { useScrollLock } from "@/lib/useScrollLock";
import {
  bingeFilterLabel,
  Q_MAX,
  type BingeFilter,
  type HistoryFilter,
} from "@/lib/historyFilter";
import {
  BINGE_LEVEL_MIN,
  BINGE_STANDARD_EPISODE_MINUTES,
  type BingeLevel,
} from "@/lib/showStats";

// Typing settles this long before the views ask the server.
const DEBOUNCE_MS = 300;
// The sheet's drag-to-dismiss (as the log sheet's).
const DRAG_START_PX = 8;
const DISMISS_PX = 90;

// Desktop widths only: phones have the bottom bar (HistoryBar) instead.
const rowClass = "hidden h-11 items-center sm:flex";
// How much of the layout viewport the keyboard must cover to count as up.
const KEYBOARD_THRESHOLD = 80;
const quietButton =
  "flex min-h-11 items-center text-sm transition-colors disabled:opacity-50";

function SearchIcon({ className = "" }: { className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 20 20"
      className={`h-[18px] w-[18px] ${className}`}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
    >
      <circle cx="8.5" cy="8.5" r="5.75" />
      <path d="M13 13l4.25 4.25" />
    </svg>
  );
}

function Check() {
  return (
    <svg
      aria-hidden
      viewBox="0 0 20 20"
      className="h-[18px] w-[18px] text-[#ededed]"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M4.5 10.5l3.5 3.5 7.5-8" />
    </svg>
  );
}

/** The active-filter line as text (its title, and for screen readers): the tags, then the binge stage. */
function activeLabel(f: HistoryFilter): string {
  return [...f.tags, ...(f.binge ? [bingeFilterLabel(f.binge)] : [])].join(
    " · "
  );
}

const STAGE_LEVEL: Record<Exclude<BingeFilter, "any">, BingeLevel> = {
  smoldering: 1,
  flickering: 2,
  kindling: 3,
  fire: 4,
};

// A funnel, drawn like FloatingNav's glass-button icons (24 grid, 2px stroke).
function FiltersIcon({ className = "" }: { className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M4 5h16l-6.25 7.5V19l-3.5 1.75V12.5L4 5z" />
    </svg>
  );
}

function InfoIcon() {
  return (
    <svg
      aria-hidden
      viewBox="0 0 20 20"
      className="h-4 w-4"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
    >
      <circle cx="10" cy="10" r="7.25" />
      <path d="M10 9v4.5" />
      <circle cx="10" cy="6.4" r="0.4" fill="currentColor" />
    </svg>
  );
}

const fieldClass =
  "glass-float flex h-12 min-w-0 flex-1 items-center rounded-full pl-4";
const roundClass =
  "glass-float relative flex h-12 w-12 shrink-0 items-center justify-center rounded-full";

/** Holds the controls' place while /history loads (loading.tsx), so nothing moves when it lands. */
export function HistoryControlsPlaceholder() {
  return (
    <>
      <div aria-hidden className={rowClass} />
      <div aria-hidden className="history-bar flex gap-2 sm:hidden">
        <div className={fieldClass}>
          <SearchIcon className="shrink-0 text-gray-400" />
          <span className="pl-2 text-base text-gray-500">Search</span>
        </div>
        <div className={roundClass}>
          <FiltersIcon className="h-5 w-5" />
        </div>
      </div>
      <div aria-hidden className="history-fade sm:hidden" />
    </>
  );
}

/**
 * Lifts the phone bar above the iOS keyboard: `--kb` = layout viewport height
 * − (visual viewport height + offsetTop), i.e. how much of the layout
 * viewport the keyboard covers, written straight to the bar (no React state),
 * once a frame at most (SearchView's approach). Only while `on` (the field
 * has focus).
 */
function useKeyboardLift(
  ref: React.RefObject<HTMLElement | null>,
  on: boolean
) {
  useEffect(() => {
    const el = ref.current;
    const vv = window.visualViewport;
    if (!el || !on || !vv) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      // Pinch-zoomed: leave it where it is rather than chase the zoom.
      if (vv.scale > 1.01) return;
      const kb = Math.max(
        0,
        Math.round(window.innerHeight - (vv.height + vv.offsetTop))
      );
      el.style.setProperty("--kb", `${kb}px`);
      el.toggleAttribute("data-keyboard", kb > KEYBOARD_THRESHOLD);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    vv.addEventListener("resize", schedule);
    vv.addEventListener("scroll", schedule);
    window.addEventListener("resize", schedule);
    schedule();
    return () => {
      if (frame) cancelAnimationFrame(frame);
      vv.removeEventListener("resize", schedule);
      vv.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      el.removeAttribute("data-keyboard");
    };
  }, [ref, on]);
}

/**
 * /history's search and filters. Phones: a bar floating at the bottom, iOS
 * Notes style (HistoryBar): a wide glass search field and a round Filters
 * button (a funnel) at the right edge; no Home button here, the header
 * wordmark goes home. Desktop widths: under the title row, a small search
 * glyph that opens into a field (it stays open while it holds text), and the
 * funnel. Both open a bottom sheet of binge stages and the account's tags.
 * Active sheet filters read back as one plain line with "Clear" (and a dot on
 * the funnel). Everything is matched on
 * the server over the whole history (src/lib/historySearch.ts); the URL
 * carries it (HistoryView).
 */
export default function HistoryControls() {
  const { filter, setFilter } = useHistoryView();
  const [text, setText] = useState(filter.q);
  const [open, setOpen] = useState(filter.q !== "");
  const [sheet, setSheet] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  // The latest filter, for the debounced write (other parts may change meanwhile).
  const filterRef = useRef(filter);
  filterRef.current = filter;

  useEffect(() => {
    const q = text.replace(/\s+/g, " ").trim();
    if (q === filterRef.current.q) return;
    const id = setTimeout(
      () => setFilter({ ...filterRef.current, q }),
      DEBOUNCE_MS
    );
    return () => clearTimeout(id);
  }, [text, setFilter]);

  function openSearch() {
    // Render the field now and focus it while still inside the tap: iOS
    // only raises the keyboard for a focus the user's gesture made.
    flushSync(() => setOpen(true));
    inputRef.current?.focus();
  }

  function clearSearch() {
    setText("");
    setFilter({ ...filterRef.current, q: "" });
    inputRef.current?.focus();
  }

  const sheetActive = filter.tags.length > 0 || filter.binge !== null;

  return (
    <>
      <div className={rowClass}>
        {open ? (
          <div className="flex min-w-0 flex-1 items-center border-b border-gray-800 focus-within:border-gray-600">
            <SearchIcon className="shrink-0 text-gray-500" />
            <input
              ref={inputRef}
              type="search"
              enterKeyHint="search"
              value={text}
              maxLength={Q_MAX}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  if (text) clearSearch();
                  else setOpen(false);
                }
                if (e.key === "Enter") e.currentTarget.blur();
              }}
              onBlur={() => {
                if (!text.trim()) setOpen(false);
              }}
              placeholder="Shows, episodes, notes, tags"
              aria-label="Search your history"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              // 16px: iOS zooms the page into any smaller field.
              className="h-9 min-w-0 flex-1 bg-transparent pl-2 text-base text-[#ededed] placeholder-gray-600 outline-none [&::-webkit-search-cancel-button]:hidden"
            />
            {text && (
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={clearSearch}
                aria-label="Clear search"
                className="-mr-2 flex h-11 w-9 shrink-0 items-center justify-center text-lg leading-none text-gray-500 hover:text-gray-300"
              >
                &times;
              </button>
            )}
          </div>
        ) : (
          <button
            type="button"
            onClick={openSearch}
            aria-label="Search your history"
            className={`${quietButton} -ml-[13px] w-11 justify-center text-gray-400 hover:text-gray-200`}
          >
            <SearchIcon />
          </button>
        )}
        <button
          type="button"
          onClick={() => setSheet(true)}
          aria-haspopup="dialog"
          aria-label={sheetActive ? "Filters (on)" : "Filters"}
          title="Filters"
          className={`${quietButton} relative w-11 shrink-0 justify-center ${
            sheetActive ? "text-[#ededed]" : "text-gray-400 hover:text-gray-200"
          }`}
        >
          <FiltersIcon className="h-[18px] w-[18px]" />
          {sheetActive && (
            <span
              aria-hidden
              className="absolute right-2 top-[11px] h-1.5 w-1.5 rounded-full bg-[#ededed]"
            />
          )}
        </button>
      </div>
      {sheetActive && (
        // Phones: under the title row, clear of the view switch hanging at
        // the right edge (112px wide).
        <div className="mb-2 mt-3 flex items-baseline gap-4 pr-[104px] sm:justify-between text-[13px] sm:-mt-1 sm:mb-0 sm:pr-0">
          {/* Tags as text; a binge stage as its own artwork ("Binged" for
              any), which draws above the line into the row's air. */}
          <p
            className="flex min-w-0 items-baseline gap-1.5 text-gray-400"
            title={activeLabel(filter)}
            aria-label={activeLabel(filter)}
          >
            {filter.tags.length > 0 && (
              <span className="min-w-0 truncate">
                {filter.tags.join(" · ")}
              </span>
            )}
            {filter.binge && filter.tags.length > 0 && (
              <span aria-hidden>·</span>
            )}
            {filter.binge === "any" && <span>Binged</span>}
            {filter.binge && filter.binge !== "any" && (
              <span aria-hidden className="shrink-0 whitespace-nowrap text-xs">
                <BingeBadge level={STAGE_LEVEL[filter.binge]} />
              </span>
            )}
          </p>
          <button
            type="button"
            onClick={() => setFilter({ ...filter, tags: [], binge: null })}
            className="-mr-2 -my-3 flex min-h-11 shrink-0 items-center px-2 text-gray-500 hover:text-gray-300"
          >
            Clear
          </button>
        </div>
      )}
      <HistoryBar
        text={text}
        setText={setText}
        onClear={() => {
          setText("");
          setFilter({ ...filterRef.current, q: "" });
        }}
        onFilters={() => setSheet(true)}
        filtersActive={sheetActive}
      />
      {sheet && <FilterSheet onClose={() => setSheet(false)} />}
    </>
  );
}

/**
 * The phone's bottom bar: a real <input> (a tap on it focuses it inside the
 * gesture, so iOS raises the keyboard), lifted above the keyboard while it
 * has focus; a clear (x) while it holds text; and the round Filters button,
 * with a dot while a sheet filter is set. Dragging the page while typing
 * puts the keyboard away, as iOS lists do.
 */
function HistoryBar({
  text,
  setText,
  onClear,
  onFilters,
  filtersActive,
}: {
  text: string;
  setText: (t: string) => void;
  onClear: () => void;
  onFilters: () => void;
  filtersActive: boolean;
}) {
  const barRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [focused, setFocused] = useState(false);
  useKeyboardLift(barRef, focused);

  useEffect(() => {
    if (!focused) return;
    const onTouchMove = (e: TouchEvent) => {
      if (!barRef.current?.contains(e.target as Node)) inputRef.current?.blur();
    };
    document.addEventListener("touchmove", onTouchMove, { passive: true });
    return () => document.removeEventListener("touchmove", onTouchMove);
  }, [focused]);

  return (
    <>
      <div ref={barRef} className="history-bar flex gap-2 sm:hidden">
        <label className={fieldClass}>
          <SearchIcon className="shrink-0 text-gray-400" />
          <input
            ref={inputRef}
            type="search"
            enterKeyHint="search"
            value={text}
            maxLength={Q_MAX}
            onChange={(e) => setText(e.target.value)}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                if (text) onClear();
                else e.currentTarget.blur();
              }
              if (e.key === "Enter") e.currentTarget.blur();
            }}
            placeholder="Search"
            aria-label="Search your history"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            // 16px: iOS zooms the page into any smaller field.
            className="h-full min-w-0 flex-1 bg-transparent pl-2 pr-3 text-base text-[#f5f5f7] placeholder-gray-400 outline-none [&::-webkit-search-cancel-button]:hidden"
          />
          {text && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                onClear();
                inputRef.current?.focus();
              }}
              aria-label="Clear search"
              className="flex h-12 w-11 shrink-0 items-center justify-center"
            >
              <span
                aria-hidden
                className="flex h-[18px] w-[18px] items-center justify-center rounded-full bg-white/30 text-[13px] leading-none text-[#1c1c1e]"
              >
                &times;
              </span>
            </button>
          )}
        </label>
        <button
          type="button"
          onClick={onFilters}
          aria-haspopup="dialog"
          aria-label={filtersActive ? "Filters (on)" : "Filters"}
          className={`${roundClass} active:scale-95`}
        >
          <FiltersIcon className="h-5 w-5" />
          {filtersActive && (
            <span
              aria-hidden
              className="absolute right-[9px] top-[9px] h-2 w-2 rounded-full bg-[#f5f5f7]"
            />
          )}
        </button>
      </div>
      <div aria-hidden className="history-fade sm:hidden" />
    </>
  );
}

// "Any" is no binge filter (null): the sheet's default, drawn selected.
// (`?binge=any`, binged at any stage, still works from a URL; the sheet then
// selects nothing and the active line reads "Binged".)
const STAGES: {
  b: BingeFilter | null;
  label: string;
  level: BingeLevel | null;
}[] = [
  { b: null, label: "Any", level: null },
  { b: "smoldering", label: "Smoldering", level: 1 },
  { b: "flickering", label: "Flickering", level: 2 },
  { b: "kindling", label: "Kindling", level: 3 },
  { b: "fire", label: "Fire", level: 4 },
];

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

// What each stage means, from the thresholds themselves (showStats): level 1
// is strictly more than its figure, the others from theirs on.
const STAGE_RULES: { level: BingeLevel; text: string }[] = BINGE_LEVEL_MIN.map(
  (n, i) => ({
    level: (i + 1) as BingeLevel,
    text:
      i === 0
        ? `More than ${plural(n, "episode")} a day`
        : i === 1
          ? `${n}+ episodes a day`
          : `${n}+`,
  })
);
// Under them, the unit those counts are in.
const STAGE_UNIT = `An episode counts as ${BINGE_STANDARD_EPISODE_MINUTES} minutes.`;

type Tags = { tag: string; count: number }[];
// The account's tags, kept for the page's life (the sheet opens often).
let tagsMemo: Tags | null = null;

function FilterSheet({ onClose }: { onClose: () => void }) {
  const { filter, setFilter } = useHistoryView();
  const [tags, setTags] = useState<Tags | null>(tagsMemo);
  const [failed, setFailed] = useState(false);
  const [info, setInfo] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; y: number; dy: number } | null>(null);
  useScrollLock(true, panelRef);

  useEffect(() => {
    let live = true;
    fetch("/api/history/tags")
      .then((r) =>
        r.ok ? r.json() : Promise.reject(new Error(String(r.status)))
      )
      .then((d: { tags: Tags }) => {
        tagsMemo = d.tags;
        if (live) setTags(d.tags);
      })
      .catch(() => {
        if (live && !tagsMemo) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  function toggleTag(t: string) {
    const tags = filter.tags.includes(t)
      ? filter.tags.filter((x) => x !== t)
      : [...filter.tags, t];
    setFilter({ ...filter, tags });
  }

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    drag.current = { id: e.pointerId, y: e.clientY, dy: 0 };
  }
  function onPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    const panel = panelRef.current;
    if (!d || !panel || d.id !== e.pointerId) return;
    d.dy = Math.max(0, e.clientY - d.y);
    if (d.dy < DRAG_START_PX) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    panel.style.animation = "none";
    panel.style.transition = "none";
    panel.style.transform = `translateY(${d.dy}px)`;
  }
  function onPointerEnd(e: React.PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    const panel = panelRef.current;
    drag.current = null;
    if (!d || !panel || d.id !== e.pointerId || d.dy < DRAG_START_PX) return;
    if (d.dy > DISMISS_PX) return onClose();
    panel.style.transition = "transform .2s cubic-bezier(.32,.72,0,1)";
    panel.style.transform = "translateY(0)";
  }

  const heading = "text-xs font-semibold uppercase tracking-wide text-gray-500";
  const row = "flex min-h-12 w-full items-center gap-3 text-left text-[15px]";

  return createPortal(
    <div
      className="hf-backdrop fixed inset-0 z-[100] flex items-end justify-center bg-black/60 sm:items-center sm:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <style>{sheetStyles}</style>
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Filter history"
        className="hf-panel flex max-h-[85dvh] w-full flex-col overflow-hidden rounded-t-[30px] bg-[#161616] text-[#ededed] [-webkit-tap-highlight-color:transparent] sm:max-w-md sm:rounded-[28px]"
      >
        <div
          className="shrink-0 touch-none"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerEnd}
          onPointerCancel={onPointerEnd}
        >
          <div className="mx-auto mt-2 h-[5px] w-9 rounded-full bg-white/20 sm:hidden" />
          <div className="flex items-center justify-between px-5 pb-1 pt-3 sm:pt-5">
            <h2 className="text-lg font-semibold">Filter</h2>
            <div className="-mr-3 flex items-center">
              {(filter.tags.length > 0 || filter.binge !== null) && (
                <button
                  type="button"
                  onClick={() =>
                    setFilter({ ...filter, tags: [], binge: null })
                  }
                  className={`${quietButton} px-3 text-gray-500 hover:text-gray-300`}
                >
                  Clear
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                className={`${quietButton} px-3 font-medium text-gray-300 hover:text-white`}
              >
                Done
              </button>
            </div>
          </div>
        </div>

        <div className="hf-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-2">
          <div className="mt-2 flex items-center gap-1">
            <h3 className={heading}>Binge</h3>
            <button
              type="button"
              onClick={() => setInfo((v) => !v)}
              aria-expanded={info}
              aria-controls="binge-info"
              aria-label="What the binge levels mean"
              className={`-my-3 flex h-11 w-9 items-center justify-center transition-colors ${
                info ? "text-gray-300" : "text-gray-500 hover:text-gray-300"
              }`}
            >
              <InfoIcon />
            </button>
          </div>
          {info && (
            // The stages' thresholds, each beside its artwork (whose smoke
            // and flames rise into the line above: rows are tall enough).
            <ul
              id="binge-info"
              className="mb-1 mt-1 space-y-1 text-[13px] text-gray-400"
            >
              {STAGE_RULES.map(({ level, text }) => (
                <li key={level} className="flex h-7 items-end gap-3 pb-1">
                  <span
                    aria-hidden
                    className="w-14 shrink-0 whitespace-nowrap text-xs"
                  >
                    <BingeBadge level={level} />
                  </span>
                  <span>{text}</span>
                </li>
              ))}
              <li className="pt-0.5 text-xs text-gray-500">{STAGE_UNIT}</li>
            </ul>
          )}
          {/* One segmented control (the episode page's Guest stars / Cast /
              Crew track): "Any" (no binge filter, selected by default), then
              the four stages as their own artwork, level 1-2-3-4. Tapping the
              selected stage goes back to "Any". The selected
              segment is a lighter fill, not the white one there: the badges
              are drawn for a dark ground. A compact track: the smoke and flames
              draw above the word and overflow it. */}
          <div
            role="radiogroup"
            aria-label="Binge"
            className="mt-2.5 flex gap-0.5 rounded-[10px] bg-white/[0.06] p-0.5"
          >
            {STAGES.map(({ b, label, level }) => {
              const on = filter.binge === b;
              return (
                <button
                  key={b ?? "none"}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  aria-label={label}
                  title={label}
                  onClick={() => setFilter({ ...filter, binge: on ? null : b })}
                  // 32px segments in a 36px track; the smoke and flame tips
                  // rise out of it (nothing here clips), and the press area
                  // reaches past it to 44px (the ::before).
                  className={`relative flex h-8 min-w-0 flex-1 basis-0 items-center justify-center rounded-lg transition-colors before:absolute before:inset-x-0 before:-inset-y-1.5 before:content-[''] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 ${
                    level === null ? "text-[13px] font-medium" : "text-xs"
                  } ${on ? "bg-white/[0.16] text-[#ededed]" : "text-gray-400 hover:bg-white/[0.05] hover:text-gray-200"}`}
                >
                  {level === null ? "Any" : <BingeBadge level={level} />}
                </button>
              );
            })}
          </div>

          <h3 className={`${heading} mt-5`}>Tags</h3>
          {tags === null ? (
            <p className="mt-3 pb-4 text-sm text-gray-600">
              {failed ? "Couldn’t load your tags." : "Loading…"}
            </p>
          ) : tags.length === 0 ? (
            <p className="mt-3 pb-4 text-sm text-gray-600">
              No tags on your logs yet.
            </p>
          ) : (
            <ul className="mt-1 divide-y divide-white/[0.06]">
              {/* No tag filter, the default: drawn chosen, as "Any" above. */}
              <li>
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={filter.tags.length === 0}
                  onClick={() => setFilter({ ...filter, tags: [] })}
                  className={row}
                >
                  <span
                    className={`min-w-0 flex-1 truncate ${filter.tags.length === 0 ? "text-[#ededed]" : "text-gray-300"}`}
                  >
                    All
                  </span>
                  <span className="w-[18px] shrink-0">
                    {filter.tags.length === 0 && <Check />}
                  </span>
                </button>
              </li>
              {tags.map(({ tag, count }) => {
                const on = filter.tags.includes(tag);
                return (
                  <li key={tag}>
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={on}
                      onClick={() => toggleTag(tag)}
                      className={row}
                    >
                      <span
                        className={`min-w-0 flex-1 truncate ${on ? "text-[#ededed]" : "text-gray-300"}`}
                      >
                        {tag}
                      </span>
                      <span className="shrink-0 text-xs tabular-nums text-gray-600">
                        {count.toLocaleString()}
                      </span>
                      <span className="w-[18px] shrink-0">
                        {on && <Check />}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="hf-footer shrink-0" />
      </div>
    </div>,
    document.body
  );
}

const sheetStyles = `
@keyframes hfBackdrop { from { opacity: 0 } to { opacity: 1 } }
@keyframes hfSheet { from { transform: translateY(100%) } to { transform: translateY(0) } }
@keyframes hfDialog { from { opacity: 0; transform: translateY(8px) scale(.98) } to { opacity: 1; transform: none } }
.hf-backdrop { animation: hfBackdrop .2s ease-out; }
.hf-panel { animation: hfSheet .32s cubic-bezier(.32,.72,0,1); }
.hf-footer { height: calc(env(safe-area-inset-bottom) + 8px); }
@media (min-width: 640px) {
  .hf-panel { animation: hfDialog .18s ease-out; }
  .hf-footer { height: 12px; }
}
@media (prefers-reduced-motion: reduce) {
  .hf-backdrop, .hf-panel { animation: none; }
}
`;
