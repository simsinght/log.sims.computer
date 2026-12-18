"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import BingeBadge from "@/components/BingeBadge";
import { useHistoryView } from "@/components/HistoryView";
import { Sheet, SheetHandle } from "@/components/ui/Sheet";
import {
  ALL_BINGE_LEVELS,
  bingeFilterLabel,
  isAllBinge,
  Q_MAX,
  ratingFilterLabel,
  toggleBingeLevel,
  type HistoryFilter,
} from "@/lib/historyFilter";
import {
  BINGE_LEVEL_MIN,
  BINGE_STANDARD_EPISODE_MINUTES,
  type BingeLevel,
} from "@/lib/showStats";
import { FilterIcon } from "@/components/ui/icons/FilterIcon";
import FilterPills from "@/components/FilterPills";
import { genreName } from "@/lib/showGenres";
import { InfoIcon } from "@/components/ui/icons/InfoIcon";
import { StarIcon } from "@/components/ui/icons/StarIcon";
import { HeartIcon } from "@/components/ui/icons/HeartIcon";
import { STAR_OFF, STAR_ON } from "@/components/Stars";
import { SmallSearchIcon } from "@/components/ui/icons/SmallSearchIcon";
import { smallSectionHeading } from "@/components/ui/headings";
import { useKeyboardLift } from "@/lib/client/useKeyboardLift";
import { useHistoryBarMounted } from "@/lib/client/historyBar";

// Typing settles this long before the views ask the server.
const DEBOUNCE_MS = 300;
// The sheet's drag-to-dismiss (as the log sheet's).
const DRAG_START_PX = 8;
const DISMISS_PX = 90;

// Desktop widths only: phones have the bottom bar (HistoryBar) instead.
const rowClass = "hidden h-11 items-center sm:flex";
const quietButton =
  "flex min-h-11 items-center text-sm transition-colors disabled:opacity-50";

function SearchIcon({ className = "" }: { className?: string }) {
  return <SmallSearchIcon className={`h-[18px] w-[18px] ${className}`} />;
}

/** The active-filter line's text part: the rating, the genres, the tags. */
function textLabel(f: HistoryFilter): string {
  return [...(f.liked ? ["Liked"] : []), ...(f.rating !== null ? [ratingFilterLabel(f.rating)] : []), ...f.genres.map((g) => genreName(g)), ...f.tags].join(" · ");
}

/** The active-filter line as text (its title, and for screen readers): the rating, the genres, the tags, then the binge stage. */
function activeLabel(f: HistoryFilter): string {
  return [textLabel(f), ...(f.binge ? [bingeFilterLabel(f.binge)] : [])].filter(Boolean).join(" · ");
}

/** The sheet's filters (everything but the search) are on. */
function sheetFiltersOn(f: HistoryFilter): boolean {
  return f.tags.length > 0 || f.binge !== null || f.genres.length > 0 || f.rating !== null || f.liked;
}

/** Everything the sheet sets, cleared (the search stays). */
function clearSheet(f: HistoryFilter): HistoryFilter {
  return { ...f, tags: [], binge: null, genres: [], rating: null, liked: false };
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
          <FilterIcon className="h-5 w-5" />
        </div>
      </div>
      <div aria-hidden className="history-fade sm:hidden" />
    </>
  );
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
  // The bar takes the floating corner's bottom row (AppChrome: no Home over it).
  useHistoryBarMounted();
  const { filter, setFilter, noteAuthor } = useHistoryView();
  const searchLabel = noteAuthor ? "Search this history" : "Search your history";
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

  const sheetActive = sheetFiltersOn(filter);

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
              aria-label={searchLabel}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              // 16px: iOS zooms the page into any smaller field.
              className="h-9 min-w-0 flex-1 bg-transparent pl-2 text-base text-foreground placeholder-gray-600 outline-none [&::-webkit-search-cancel-button]:hidden"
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
            aria-label={searchLabel}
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
            sheetActive ? "text-foreground" : "text-gray-400 hover:text-gray-200"
          }`}
        >
          <FilterIcon className="h-[18px] w-[18px]" />
          {sheetActive && (
            <span
              aria-hidden
              className="absolute right-2 top-[11px] h-1.5 w-1.5 rounded-full bg-foreground"
            />
          )}
        </button>
      </div>
      {sheetActive && (
        // Phones: under the title row, clear of the view switch hanging at
        // the right edge (112px wide).
        <div className="mb-2 mt-3 flex items-baseline gap-4 pr-[104px] sm:justify-between text-[13px] sm:-mt-1 sm:mb-0 sm:pr-0">
          {/* Genres and tags as text; the chosen binge levels as their own artwork
              ("Binged" for all four), which draws above the line into the
              row's air. */}
          <p
            className="flex min-w-0 items-baseline gap-1.5 text-gray-400"
            title={activeLabel(filter)}
            aria-label={activeLabel(filter)}
          >
            {textLabel(filter) && <span className="min-w-0 truncate">{textLabel(filter)}</span>}
            {filter.binge && textLabel(filter) && (
              <span aria-hidden>·</span>
            )}
            {isAllBinge(filter.binge) && <span>Binged</span>}
            {filter.binge && !isAllBinge(filter.binge) && (
              <span aria-hidden className="flex shrink-0 items-baseline gap-2 whitespace-nowrap text-xs" data-binge-active>
                {filter.binge.map((l) => (
                  <BingeBadge key={l} level={l} />
                ))}
              </span>
            )}
          </p>
          <button
            type="button"
            onClick={() => setFilter(clearSheet(filter))}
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
  const { noteAuthor } = useHistoryView();
  const searchLabel = noteAuthor ? "Search this history" : "Search your history";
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
            aria-label={searchLabel}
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
          <FilterIcon className="h-5 w-5" />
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

// The binge toggles: "Any" (every level: binged at all; a shortcut that
// selects all four, and clears them when they all are), then the four levels
// as their own artwork, each on or off by itself. None on = no binge filter.
const LEVELS: { level: BingeLevel; label: string }[] = [
  { level: 1, label: "Smoldering" },
  { level: 2, label: "Flickering" },
  { level: 3, label: "Kindling" },
  { level: 4, label: "Fire" },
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
// `ratings` / `favorites`: the index holds this history's ratings /
// favorites (the Rated / Liked filters are offered).
type Genres = { genres: { genre: string; name: string; shows: number }[]; names: Record<string, string>; ratings: boolean; favorites: boolean };
// The Liked / Rated toggles: Binge's "Any" look, a little narrower.
function toggleClass(on: boolean): string {
  return `relative flex h-11 shrink-0 items-center justify-center rounded-[10px] px-3 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 ${
    on ? "bg-white/[0.16] text-foreground" : "bg-white/[0.04] text-gray-400 hover:bg-white/[0.08] hover:text-gray-200"
  }`;
}

// Each history's tags and genres (by API base: yours, or someone else's
// public ones), kept for the page's life (the sheet opens often).
const tagsMemo = new Map<string, Tags>();
const genresMemo = new Map<string, Genres>();

/** One list for the sheet (`${api}/<what>`), memoised per history; null while loading. */
function useFilterList<T>(api: string, what: string, memo: Map<string, T>, pick: (body: unknown) => T): { list: T | null; failed: boolean } {
  const [list, setList] = useState<T | null>(memo.get(api) ?? null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    fetch(`${api}/${what}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: unknown) => {
        const v = pick(d);
        memo.set(api, v);
        if (live) setList(v);
      })
      .catch(() => {
        if (live && !memo.has(api)) setFailed(true);
      });
    return () => {
      live = false;
    };
    // `pick` and `memo` are module-level per caller.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, what]);
  return { list, failed };
}

function FilterSheet({ onClose }: { onClose: () => void }) {
  const { filter, setFilter, api, noteAuthor, view, setView } = useHistoryView();
  // A rating chosen on Episodes (which have no ratings) shows Seasons,
  // where ratings are; Shows stays as it is.
  function setRating(rating: HistoryFilter["rating"]) {
    setFilter({ ...filter, rating });
    if (rating !== null && view === "episodes") setView("seasons");
  }
  const { list: tags, failed } = useFilterList<Tags>(api, "tags", tagsMemo, (d) => (d as { tags: Tags }).tags);
  const { list: genres, failed: genresFailed } = useFilterList<Genres>(api, "genres", genresMemo, (d) => {
    const b = d as Partial<Genres>;
    return { genres: b.genres ?? [], names: b.names ?? {}, ratings: b.ratings === true, favorites: b.favorites === true };
  });
  const genreNames = new Map(Object.entries(genres?.names ?? {}));
  const [info, setInfo] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; y: number; dy: number } | null>(null);


  function toggleGenre(g: string) {
    const genres = filter.genres.includes(g) ? filter.genres.filter((x) => x !== g) : [...filter.genres, g];
    setFilter({ ...filter, genres });
  }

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

  const heading = smallSectionHeading;

  return createPortal(
    <Sheet onClose={onClose} panelRef={panelRef} maxHeight="max-h-[85dvh]" label="Filter history">
      <div
        className="shrink-0 touch-none"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
      >
        <SheetHandle />
        <div className="flex items-center justify-between px-5 pb-1 pt-3 sm:pt-5">
          <h2 className="text-lg font-semibold">Filter</h2>
          <div className="-mr-3 flex items-center">
            {sheetFiltersOn(filter) && (
              <button
                type="button"
                onClick={() => setFilter(clearSheet(filter))}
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
            <InfoIcon className="h-4 w-4" />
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
        {/* Toggles, any combination (not a segmented control: more than
            one can be on): "Any" selects every level (and clears them when
            all are on), then the four levels as their own artwork. On is a
            lighter fill (the badges are drawn for a dark ground); each is a
            44px target; the smoke and flames rise past the top (nothing
            here clips). */}
        <div role="group" aria-label="Binge levels" className="mt-2 flex gap-1.5" data-binge-toggles>
          {(() => {
            const all = isAllBinge(filter.binge);
            const toggle = (on: boolean) =>
              `relative flex h-11 min-w-0 flex-1 basis-0 items-center justify-center rounded-[10px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 ${
                on ? "bg-white/[0.16] text-foreground" : "bg-white/[0.04] text-gray-400 hover:bg-white/[0.08] hover:text-gray-200"
              }`;
            return (
              <>
                <button
                  type="button"
                  aria-pressed={all}
                  aria-label="Any binge level"
                  title="Any binge level"
                  onClick={() => setFilter({ ...filter, binge: all ? null : [...ALL_BINGE_LEVELS] })}
                  className={`${toggle(all)} text-[13px] font-medium`}
                >
                  Any
                </button>
                {LEVELS.map(({ level, label }) => {
                  const on = filter.binge?.includes(level) ?? false;
                  return (
                    <button
                      key={level}
                      type="button"
                      aria-pressed={on}
                      aria-label={label}
                      title={label}
                      onClick={() => setFilter({ ...filter, binge: toggleBingeLevel(filter.binge, level) })}
                      className={`${toggle(on)} text-xs`}
                    >
                      <BingeBadge level={level} />
                    </button>
                  );
                })}
              </>
            );
          })()}
        </div>

        {/* Your rating: "Rated" (any), or a minimum in whole stars (tap the
            lit minimum again to clear). Matches only what is rated itself:
            seasons on Seasons, shows on Shows (choosing one on Episodes
            switches to Seasons). Only when the index holds this history's
            ratings. */}
        {((genres?.ratings || filter.rating !== null) || (genres?.favorites || filter.liked)) && (
          <>
            <h3 className={`${heading} mt-5`}>Liked and rated</h3>
            {/* One row: Liked, Rated, then the stars (a minimum in whole
                stars). Compact enough for 402pt: 13px toggles, 38px stars. */}
            <div role="group" aria-label="Liked and rated" className="mt-2 flex items-center gap-1" data-rating-filter>
              {(genres?.favorites || filter.liked) && (
                <button
                  type="button"
                  aria-pressed={filter.liked}
                  onClick={() => setFilter({ ...filter, liked: !filter.liked })}
                  className={`${toggleClass(filter.liked)} gap-1`}
                  data-liked-filter
                >
                  <HeartIcon filled={filter.liked} className="block h-3.5 w-3.5" />
                  Liked
                </button>
              )}
              {(genres?.ratings || filter.rating !== null) && (
                <>
                  <button
                    type="button"
                    aria-pressed={filter.rating === "rated"}
                    onClick={() => setRating(filter.rating === "rated" ? null : "rated")}
                    className={toggleClass(filter.rating === "rated")}
                  >
                    Rated
                  </button>
                  <div className="flex min-w-0 flex-1 justify-end">
                    {[1, 2, 3, 4, 5].map((n) => {
                      const min = typeof filter.rating === "number" ? filter.rating : 0;
                      const lit = min >= n * 2;
                      const current = min === n * 2;
                      return (
                        <button
                          key={n}
                          type="button"
                          aria-pressed={current}
                          aria-label={`${n} ${n === 1 ? "star" : "stars"} and up`}
                          onClick={() => setRating(current ? null : n * 2)}
                          className="flex h-11 w-[38px] items-center justify-center transition-opacity active:opacity-70"
                        >
                          <StarIcon filled={lit} size={24} className={`block ${lit ? STAR_ON : STAR_OFF}`} />
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          </>
        )}

        {/* Genres (every chosen one narrows: anime AND sci-fi) and tags
            (any chosen one), each a search field, a handful of pills and
            "Show all" (FilterPills). */}
        <h3 className={`${heading} mt-5`}>Genres</h3>
        <FilterPills
          name="Genres"
          items={genres ? genres.genres.map((g) => ({ key: g.genre, label: genreName(g.genre, new Map([[g.genre, g.name]])), count: g.shows })) : genresFailed ? [] : null}
          selected={filter.genres}
          onToggle={toggleGenre}
          labelFor={(k) => genreName(k, genreNames)}
          loadingText="Loading…"
          emptyText={genresFailed ? "Couldn’t load genres." : "No genres yet."}
        />

        <h3 className={`${heading} mt-5`}>Tags</h3>
        <FilterPills
          name="Tags"
          items={tags ? tags.map((t) => ({ key: t.tag, label: t.tag, count: t.count })) : failed ? [] : null}
          selected={filter.tags}
          onToggle={toggleTag}
          loadingText="Loading…"
          emptyText={failed ? (noteAuthor ? "Couldn’t load tags." : "Couldn’t load your tags.") : noteAuthor ? "No tags on these logs." : "No tags on your logs yet."}
        />
      </div>

      <div className="sheet-spacer shrink-0" />
    </Sheet>,
    document.body
  );
}
