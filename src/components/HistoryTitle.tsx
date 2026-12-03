"use client";

import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useHistoryView, type HistoryViewName } from "@/components/HistoryView";

// Air between a line's end and the text it points at.
const GAP = 7;
const ANIM_MS = 200;

interface Pt {
  x: number;
  y: number;
}
interface Geo {
  // tvlog → History, phones only (when both sit on one row).
  lead: { x1: number; x2: number; y: number } | null;
  from: Pt;
  to: Record<HistoryViewName, Pt>;
}

// A smooth S from `a` to `b`: both ends leave horizontally.
function sCurve(a: Pt, b: Pt): string {
  const mx = (a.x + b.x) / 2;
  return `M${a.x} ${a.y}C${mx} ${a.y} ${mx} ${b.y} ${b.x} ${b.y}`;
}

const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

/**
 * /history's title and its Episodes/Seasons/Shows switch. On phones the row
 * sits in the app header's row (.title-in-header): "History" truly centred,
 * the three labels stacked at the right edge of the content column, running
 * past the row's bottom edge (the list leaves room for them), and two thin
 * decorative lines — straight from the "tvlog" wordmark to the title, and an
 * S-curve from the title to the selected label, which glides to the other
 * label on a switch. Line ends come from measured text boxes (re-measured on
 * resize and font load) and nothing is drawn until they are known. Desktop:
 * the labels stack beside a left-aligned title, with the curve only.
 *
 * Rendered by loading.tsx too (outside the provider: view null), where the
 * labels hold their place invisibly so nothing moves when the page lands.
 */
export default function HistoryTitle() {
  const { view, setView } = useHistoryView();
  const rowRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLSpanElement>(null);
  const labelRefs = useRef<Record<HistoryViewName, HTMLSpanElement | null>>({
    episodes: null,
    seasons: null,
    shows: null,
  });
  const curveRef = useRef<SVGPathElement>(null);
  const endRef = useRef<Pt | null>(null);
  const [geo, setGeo] = useState<Geo | null>(null);

  const measure = useCallback(() => {
    const row = rowRef.current?.getBoundingClientRect();
    const title = titleRef.current?.getBoundingClientRect();
    const ep = labelRefs.current.episodes?.getBoundingClientRect();
    const se = labelRefs.current.seasons?.getBoundingClientRect();
    const sh = labelRefs.current.shows?.getBoundingClientRect();
    if (!row || !title || !ep || !se || !sh || title.width === 0) return;
    const mid = (r: DOMRect) => r.top + r.height / 2 - row.top;
    const titleY = mid(title);
    const from = { x: title.right - row.left + GAP, y: titleY };
    const to = {
      episodes: { x: ep.left - row.left - GAP, y: mid(ep) },
      seasons: { x: se.left - row.left - GAP, y: mid(se) },
      shows: { x: sh.left - row.left - GAP, y: mid(sh) },
    };
    let lead: Geo["lead"] = null;
    const mark = document.querySelector(".app-wordmark")?.getBoundingClientRect();
    if (mark && mark.width > 0 && Math.abs(mid(mark) - titleY) < 8) {
      const x1 = mark.right - row.left + GAP;
      const x2 = title.left - row.left - GAP;
      if (x2 - x1 >= 12) lead = { x1, x2, y: (mid(mark) + titleY) / 2 };
    }
    setGeo({ lead, from, to });
  }, []);

  useLayoutEffect(() => {
    measure();
    const ro = new ResizeObserver(measure);
    for (const el of [
      rowRef.current,
      titleRef.current,
      labelRefs.current.episodes,
      labelRefs.current.seasons,
      labelRefs.current.shows,
      document.querySelector(".app-wordmark"),
    ]) {
      if (el) ro.observe(el);
    }
    window.addEventListener("resize", measure);
    document.fonts?.ready.then(measure).catch(() => {});
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [measure]);

  const curveFits =
    geo !== null &&
    Object.values(geo.to).every((p) => p.x - geo.from.x >= 16);

  // Glide the curve's end to the selected label (instant on first draw, on a
  // re-measure, and under reduced motion). The path's `d` is only ever set
  // here, never by React, so a re-render can't snap it mid-glide.
  useLayoutEffect(() => {
    const path = curveRef.current;
    if (!geo || !view || !path) return;
    const target = geo.to[view];
    const start = endRef.current;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    endRef.current = target;
    if (!start || reduce || !path.getAttribute("d")) {
      path.setAttribute("d", sCurve(geo.from, target));
      return;
    }
    let raf = 0;
    const t0 = performance.now();
    const step = (now: number) => {
      const k = ease(Math.min(1, (now - t0) / ANIM_MS));
      const p = {
        x: start.x + (target.x - start.x) * k,
        y: start.y + (target.y - start.y) * k,
      };
      path.setAttribute("d", sCurve(geo.from, p));
      endRef.current = p;
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [geo, view, curveFits]);

  const option = (v: HistoryViewName, label: string) => {
    return (
      <button
        type="button"
        aria-pressed={view === v}
        disabled={view === null}
        onClick={() => setView(v)}
        // Phones: three 30px targets stacked from just under the row's top:
        // "Episodes" level with the title, "Seasons" across the 56px row's
        // bottom edge and "Shows" just under it, beside the first heading.
        // They run out into the page's 16px gutter on the right; the text
        // stays on the column edge.
        className={`flex h-[30px] min-w-[80px] items-center justify-end pl-3 pr-4 text-[15px] leading-5 transition-colors sm:h-auto sm:min-h-8 sm:min-w-0 sm:justify-start sm:p-0 sm:pl-1 sm:text-[13px] sm:leading-4 ${
          view === v ? "text-[#ededed]" : "text-gray-500 hover:text-gray-300"
        }`}
      >
        <span
          ref={(el) => {
            labelRefs.current[v] = el;
          }}
        >
          {label}
        </span>
      </button>
    );
  };

  return (
    <div
      ref={rowRef}
      className="title-in-header relative sm:mb-6 sm:flex sm:items-center sm:gap-12"
    >
      <h1 className="truncate px-[76px] text-center text-3xl font-bold leading-[3.5rem] tracking-tight sm:px-0 sm:text-left sm:leading-9">
        <span ref={titleRef}>History</span>
      </h1>
      <div
        role="group"
        aria-label="Group history by"
        className={`pointer-events-auto absolute right-0 top-[13px] -mr-4 flex flex-col items-end sm:static sm:m-0 sm:items-start ${
          view === null ? "invisible" : ""
        }`}
      >
        {option("episodes", "Episodes")}
        {option("seasons", "Seasons")}
        {option("shows", "Shows")}
      </div>
      {geo && view && (
        <svg
          aria-hidden
          className="pointer-events-none absolute left-0 top-0 h-full w-full overflow-visible text-gray-600/75"
          fill="none"
          stroke="currentColor"
          strokeWidth={1}
          strokeLinecap="round"
        >
          {geo.lead && (
            <line x1={geo.lead.x1} y1={geo.lead.y} x2={geo.lead.x2} y2={geo.lead.y} />
          )}
          {curveFits && <path ref={curveRef} />}
        </svg>
      )}
    </div>
  );
}
