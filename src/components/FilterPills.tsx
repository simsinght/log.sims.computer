"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { SmallCheckIcon } from "@/components/ui/icons/SmallCheckIcon";
import { SmallSearchIcon } from "@/components/ui/icons/SmallSearchIcon";
import { popoverPlacement, popoverRows, visiblePills, type PillItem, type Rect } from "@/lib/filterPills";

export type { PillItem };

const pillClass = (on: boolean) =>
  `relative flex h-9 max-w-full min-w-0 items-center rounded-full px-3.5 text-[14px] transition-colors before:absolute before:inset-x-0 before:-inset-y-1 before:content-[''] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 ${
    on ? "bg-white/[0.16] text-foreground" : "bg-white/[0.06] text-gray-300 hover:bg-white/[0.1] hover:text-gray-100"
  }`;

function SearchField({
  value,
  onChange,
  placeholder,
  label,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  label: string;
}) {
  return (
    <label className="flex h-10 items-center gap-2 rounded-[10px] bg-white/[0.06] px-3 text-gray-500 focus-within:text-gray-300">
      <SmallSearchIcon className="h-4 w-4 shrink-0" />
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={label}
        enterKeyHint="search"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        className="min-w-0 flex-1 bg-transparent text-[15px] text-foreground outline-none placeholder:text-gray-500"
      />
    </label>
  );
}

// The pills and "Show all" fill at most this many rows.
const MAX_ROWS = 2;

/**
 * One filter group of History's sheet (Genres, Tags): a search field, then
 * at most two rows of pills (chosen first, then the most used; typing narrows
 * them) with "Show all" at the right end of the second row (the pills give
 * way to it), which opens a small popover of every choice anchored to it.
 * Every tap, pill or popover row, changes the filter at once; how chosen
 * ones combine is the caller's (genres: all of them; tags: any of them).
 */
export default function FilterPills({
  name,
  items,
  selected,
  onToggle,
  labelFor,
  loadingText,
  emptyText,
}: {
  name: string;
  items: readonly PillItem[] | null;
  selected: readonly string[];
  onToggle: (key: string) => void;
  // The label of a chosen key that isn't among `items` (a URL's genre with no shows here).
  labelFor?: (key: string) => string;
  loadingText: string;
  emptyText: string;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const candidates = useMemo(() => {
    if (!items) return [];
    const v = visiblePills(items, selected, query);
    return labelFor ? v.map((p) => (items.some((i) => i.key === p.key) ? p : { ...p, label: labelFor(p.key) })) : v;
  }, [items, selected, query, labelFor]);
  // How many candidates fit in two rows with "Show all" (measured after layout).
  const [fit, setFit] = useState(candidates.length);
  const [width, setWidth] = useState(0);
  // What is laid out, as a value (the arrays are new on every render): a
  // change starts the fit over from every candidate.
  const shape = `${width}|${selected.join("\u0000")}|${candidates.map((c) => `${c.key}\u0001${c.label}`).join("\u0000")}|${items?.length ?? -1}`;
  useLayoutEffect(() => setFit(candidates.length), [shape]); // eslint-disable-line react-hooks/exhaustive-deps
  const pills = candidates.slice(0, fit);
  const more = !!items && !query && items.length > pills.length;
  useLayoutEffect(() => {
    const row = rowRef.current;
    if (!row || fit === 0) return;
    const tops = new Set([...row.children].map((c) => (c as HTMLElement).offsetTop));
    if (tops.size > MAX_ROWS) setFit((n) => n - 1);
  }, [fit, shape, more]);
  useEffect(() => {
    const row = rowRef.current;
    if (!row || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.round(e.contentRect.width)));
    ro.observe(row);
    return () => ro.disconnect();
  }, [items]);
  const lower = name.toLowerCase();

  if (items === null) return <p className="mt-2 pb-2 text-sm text-gray-600">{loadingText}</p>;
  if (items.length === 0 && selected.length === 0) return <p className="mt-2 pb-2 text-sm text-gray-600">{emptyText}</p>;
  return (
    <div data-filter-pills={lower}>
      <div className="mt-2">
        <SearchField value={query} onChange={setQuery} placeholder={`Search ${lower}`} label={`Search ${lower}`} />
      </div>
      <div ref={rowRef} className="mt-2.5 flex flex-wrap gap-2" role="group" aria-label={name}>
        {pills.map((p) => {
          const on = selected.includes(p.key);
          return (
            <button key={p.key} type="button" aria-pressed={on} onClick={() => onToggle(p.key)} className={pillClass(on)}>
              <span className="truncate">{p.label}</span>
            </button>
          );
        })}
        {query && pills.length === 0 && <p className="flex h-9 items-center text-sm text-gray-600">No match.</p>}
        {more && (
          <button
            ref={anchorRef}
            type="button"
            onClick={() => setOpen(true)}
            aria-haspopup="dialog"
            aria-expanded={open}
            className="relative ml-auto flex h-9 shrink-0 items-center px-1 text-sm text-gray-400 transition-colors before:absolute before:inset-x-0 before:-inset-y-1 before:content-[''] hover:text-gray-200"
            data-show-all
          >
            Show all {items.length.toLocaleString()}
          </button>
        )}
      </div>
      {open && anchorRef.current && (
        <AllPopover
          name={name}
          items={items}
          selected={selected}
          onToggle={onToggle}
          anchor={anchorRef.current}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}

// The popover's size before it is fitted to the room: about 60% of a phone's
// width and seven rows of choices under its search field.
const POPOVER_WIDTH = 248;
const POPOVER_HEIGHT = 7 * 44 + 64 + 52;

/** The visual viewport less the safe areas (read from CSS env() through a probe). */
function usableView(): Rect {
  const vv = window.visualViewport;
  const w = vv?.width ?? window.innerWidth;
  const h = vv?.height ?? window.innerHeight;
  const ox = vv?.offsetLeft ?? 0;
  const oy = vv?.offsetTop ?? 0;
  const probe = document.createElement("div");
  probe.style.cssText =
    "position:fixed;visibility:hidden;pointer-events:none;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)";
  document.body.appendChild(probe);
  const cs = getComputedStyle(probe);
  const inset = (v: string) => parseFloat(v) || 0;
  const r = { left: ox + inset(cs.paddingLeft), top: oy + inset(cs.paddingTop), right: ox + w - inset(cs.paddingRight), bottom: oy + h - inset(cs.paddingBottom) };
  probe.remove();
  return r;
}

/**
 * Every choice, in a small floating panel anchored to "Show all" (below it
 * when there is room, else above; inside the viewport and safe areas): a
 * search field, the rows with counts and ticks, Done. Not a state of its own:
 * each tap changes the filter at once (the pills and the list behind it
 * follow). A tap outside or Escape closes only this panel, never the Filter
 * sheet under it.
 */
function AllPopover({
  name,
  items,
  selected,
  onToggle,
  anchor,
  onClose,
}: {
  name: string;
  items: readonly PillItem[];
  selected: readonly string[];
  onToggle: (key: string) => void;
  anchor: HTMLElement;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [place, setPlace] = useState<{ left: number; top: number; maxHeight: number; above: boolean } | null>(null);
  // The side it opened on, kept while it is up (the keyboard must not flip it).
  const side = useRef<"above" | "below" | undefined>(undefined);
  // The chosen ones at opening come first; fixed while it is up, so a tapped
  // row stays where the thumb is.
  const [chosenAtOpen] = useState(() => [...selected]);
  const listRef = useRef<HTMLUListElement>(null);
  const q = query.trim().toLowerCase();
  const above = place?.above ?? false;
  const shown = popoverRows(q ? items.filter((i) => i.label.toLowerCase().includes(q)) : items, chosenAtOpen, above);
  const lower = name.toLowerCase();

  const measure = useCallback(() => {
    const a = anchor.getBoundingClientRect();
    const p = popoverPlacement(a, usableView(), { width: POPOVER_WIDTH, height: POPOVER_HEIGHT }, side.current);
    side.current = p.above ? "above" : "below";
    setPlace(p);
  }, [anchor]);
  // Opening above, the list reads upwards from the search row: start (and,
  // after a search, stay) scrolled to its end, nearest the thumb.
  useLayoutEffect(() => {
    const ul = listRef.current;
    if (ul && above) ul.scrollTop = ul.scrollHeight;
  }, [above, q, place?.maxHeight]);
  useLayoutEffect(() => {
    measure();
    const vv = window.visualViewport;
    vv?.addEventListener("resize", measure);
    window.addEventListener("resize", measure);
    return () => {
      vv?.removeEventListener("resize", measure);
      window.removeEventListener("resize", measure);
    };
  }, [measure]);

  useEffect(() => {
    // Capture, before the Filter sheet's own Escape (window, bubbling): this
    // closes the popover only, and marks the key used so the sheet stays.
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const list = (
    <ul
      ref={listRef}
      className={`min-h-0 flex-1 divide-y divide-white/[0.06] overflow-y-auto overscroll-contain px-4 ${above ? "pt-1.5" : "pb-1.5"}`}
      data-popover-list
    >
      {shown.map(({ key, label, count }) => {
        const on = selected.includes(key);
        return (
          <li key={key}>
            <button
              type="button"
              role="checkbox"
              aria-checked={on}
              onClick={() => onToggle(key)}
              className="flex min-h-11 w-full items-center gap-2.5 text-left text-[15px]"
            >
              <span className={`min-w-0 flex-1 truncate ${on ? "text-foreground" : "text-gray-300"}`}>{label}</span>
              <span className="shrink-0 text-xs tabular-nums text-gray-600">{count.toLocaleString()}</span>
              <span className="w-[18px] shrink-0">{on && <SmallCheckIcon className="h-[18px] w-[18px] text-foreground" />}</span>
            </button>
          </li>
        );
      })}
      {shown.length === 0 && <li className="py-3 text-sm text-gray-600">No match.</li>}
    </ul>
  );

  return createPortal(
    <div
      className="fixed inset-0 z-[110] bg-black/30"
      // A whole tap (down and up here) closes it: closing on the press would
      // let the rest of that tap land on the sheet's backdrop beneath and
      // close the Filter sheet too.
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      data-popover-backdrop
    >
      {place && (
        <div
          role="dialog"
          aria-label={`All ${lower}`}
          className="fixed flex flex-col overflow-hidden rounded-[22px] border border-white/[0.08] bg-[#232326]/95 shadow-2xl backdrop-blur-xl"
          style={{ left: place.left, top: place.top, width: POPOVER_WIDTH, maxHeight: place.maxHeight }}
          data-filter-all={lower}
          data-scroll-allow
        >
          {/* The search and Done sit on the edge nearest Show all (the
              thumb): at the bottom when it opened above, else at the top. */}
          {above && list}
          <div className={`flex shrink-0 items-center gap-2 px-3 ${above ? "pb-3 pt-1" : "pb-1 pt-3"}`} data-popover-controls>
            <div className="min-w-0 flex-1">
              <SearchField value={query} onChange={setQuery} placeholder={`Search ${lower}`} label={`Search all ${lower}`} />
            </div>
            <button
              type="button"
              onClick={onClose}
              className="flex h-10 shrink-0 items-center px-1.5 text-sm font-medium text-gray-300 transition-colors hover:text-white"
            >
              Done
            </button>
          </div>
          {!above && list}
        </div>
      )}
    </div>,
    document.body,
  );
}
