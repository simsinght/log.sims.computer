"use client";

import { useRef, type KeyboardEvent } from "react";
import Link from "next/link";

export interface Segment<T extends string> {
  value: T;
  label: string;
}

/**
 * A full-width segmented control: a dark rounded track across the content
 * width, equal segments, the chosen one a filled white block (the Cast |
 * Crew control's look, a size up: 44px tall, 15px semibold labels).
 * Tab semantics (tablist / tab, arrow keys, Home / End). Either buttons
 * (`onChange`) or links (`hrefFor`: the URL holds the choice, e.g. a full
 * page's tabs). `panelId`: the element the tabs control.
 */
export default function SegmentedControl<T extends string>({
  label,
  segments,
  value,
  onChange,
  hrefFor,
  panelId,
  className = "",
}: {
  label: string;
  segments: Segment<T>[];
  value: T;
  onChange?: (v: T) => void;
  hrefFor?: (v: T) => string;
  panelId?: string;
  className?: string;
}) {
  const refs = useRef<(HTMLElement | null)[]>([]);
  const onKeyDown = (e: KeyboardEvent<HTMLElement>, i: number) => {
    let next: number | null = null;
    if (e.key === "ArrowRight") next = (i + 1) % segments.length;
    else if (e.key === "ArrowLeft") next = (i - 1 + segments.length) % segments.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = segments.length - 1;
    if (next === null) return;
    e.preventDefault();
    refs.current[next]?.focus();
    if (!hrefFor) onChange?.(segments[next].value);
  };
  const cls = (on: boolean) =>
    `flex h-11 min-w-0 flex-1 basis-0 items-center justify-center whitespace-nowrap rounded-[10px] px-2 text-[15px] font-semibold transition-[background-color,color,transform] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80 ${
      on ? "bg-white text-black active:bg-gray-200" : "text-gray-400 hover:text-gray-200 active:bg-white/[0.08]"
    }`;
  return (
    <div role="tablist" aria-label={label} className={`flex gap-1 rounded-xl bg-white/[0.06] p-1 ${className}`} data-segmented>
      {segments.map((s, i) => {
        const on = s.value === value;
        const common = {
          role: "tab" as const,
          "aria-selected": on,
          "aria-controls": panelId,
          tabIndex: on ? 0 : -1,
          onKeyDown: (e: KeyboardEvent<HTMLElement>) => onKeyDown(e, i),
          className: cls(on),
        };
        return hrefFor ? (
          <Link
            key={s.value}
            ref={(el) => {
              refs.current[i] = el;
            }}
            href={hrefFor(s.value)}
            replace
            scroll={false}
            prefetch={false}
            {...common}
          >
            {s.label}
          </Link>
        ) : (
          <button
            key={s.value}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            onClick={() => onChange?.(s.value)}
            {...common}
          >
            {s.label}
          </button>
        );
      })}
    </div>
  );
}
