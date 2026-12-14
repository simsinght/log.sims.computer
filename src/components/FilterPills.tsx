"use client";

import { useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Sheet, SheetHandle } from "@/components/ui/Sheet";
import { SmallCheckIcon } from "@/components/ui/icons/SmallCheckIcon";
import { SmallSearchIcon } from "@/components/ui/icons/SmallSearchIcon";

import { visiblePills, type PillItem } from "@/lib/filterPills";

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

/**
 * One filter group of History's sheet (Genres, Tags): a search field, a
 * handful of pills (chosen first, then the most used; typing narrows them)
 * and "Show all", a list of every choice with its own search that closes on
 * Done or a tap outside. Every pill toggles; how chosen pills combine is the
 * caller's (genres: all of them; tags: any of them).
 */
export default function FilterPills({
  name,
  items,
  selected,
  onToggle,
  loadingText,
  emptyText,
}: {
  name: string;
  items: readonly PillItem[] | null;
  selected: readonly string[];
  onToggle: (key: string) => void;
  loadingText: string;
  emptyText: string;
}) {
  const [query, setQuery] = useState("");
  const [all, setAll] = useState(false);
  const pills = useMemo(() => (items ? visiblePills(items, selected, query) : []), [items, selected, query]);
  const lower = name.toLowerCase();

  if (items === null) return <p className="mt-2 pb-2 text-sm text-gray-600">{loadingText}</p>;
  if (items.length === 0 && selected.length === 0) return <p className="mt-2 pb-2 text-sm text-gray-600">{emptyText}</p>;
  return (
    <div data-filter-pills={lower}>
      <div className="mt-2">
        <SearchField value={query} onChange={setQuery} placeholder={`Search ${lower}`} label={`Search ${lower}`} />
      </div>
      <div className="mt-2.5 flex flex-wrap gap-2" role="group" aria-label={name}>
        {pills.map((p) => {
          const on = selected.includes(p.key);
          return (
            <button key={p.key} type="button" aria-pressed={on} onClick={() => onToggle(p.key)} className={pillClass(on)}>
              <span className="truncate">{p.label}</span>
            </button>
          );
        })}
        {query && pills.length === 0 && <p className="flex h-9 items-center text-sm text-gray-600">No match.</p>}
      </div>
      {items.length > pills.length && (
        <button
          type="button"
          onClick={() => setAll(true)}
          className="-mb-1 mt-1 flex min-h-11 items-center text-sm text-gray-400 transition-colors hover:text-gray-200"
        >
          Show all {items.length.toLocaleString()}
        </button>
      )}
      {all && <AllList name={name} items={items} selected={selected} onToggle={onToggle} onClose={() => setAll(false)} />}
    </div>
  );
}

/** Every choice, searchable and selectable; Done or a tap outside closes it. */
function AllList({
  name,
  items,
  selected,
  onToggle,
  onClose,
}: {
  name: string;
  items: readonly PillItem[];
  selected: readonly string[];
  onToggle: (key: string) => void;
  onClose: () => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const shown = q ? items.filter((i) => i.label.toLowerCase().includes(q)) : items;
  const lower = name.toLowerCase();
  return createPortal(
    <Sheet onClose={onClose} panelRef={panelRef} maxHeight="max-h-[80dvh]" label={`All ${lower}`}>
      <div className="shrink-0">
        <SheetHandle />
        <div className="flex items-center justify-between px-5 pb-2 pt-3 sm:pt-5">
          <h2 className="text-lg font-semibold">{name}</h2>
          <button
            type="button"
            onClick={onClose}
            className="-mr-3 flex min-h-11 items-center px-3 text-sm font-medium text-gray-300 transition-colors hover:text-white"
          >
            Done
          </button>
        </div>
        <div className="px-5 pb-1">
          <SearchField value={query} onChange={setQuery} placeholder={`Search ${lower}`} label={`Search all ${lower}`} />
        </div>
      </div>
      <ul className="hf-scroll min-h-0 flex-1 divide-y divide-white/[0.06] overflow-y-auto overscroll-contain px-5 pb-2" data-filter-all={lower}>
        {shown.map(({ key, label, count }) => {
          const on = selected.includes(key);
          return (
            <li key={key}>
              <button
                type="button"
                role="checkbox"
                aria-checked={on}
                onClick={() => onToggle(key)}
                className="flex min-h-12 w-full items-center gap-3 text-left text-[15px]"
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
      <div className="sheet-spacer shrink-0" />
    </Sheet>,
    document.body,
  );
}
