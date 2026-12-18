"use client";

import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { PAGE_PUSH_END, pagePushing } from "@/components/PagePush";

// Air between a line's end and the text it points at.
const GAP = 7;
// The curve's glide and the labels' slot change share this duration.
const ANIM_MS = 200;

export interface SwitchOption<V extends string> {
  v: V;
  label: string;
}
// Slot heights (px), kept in step with the classes in `option` below. Phones:
// the selected label gets a taller slot than the other two (the control's
// total height never changes, only which label has the room); desktop: all
// three alike.
const SLOTS = { phone: { on: 30, off: 20 }, wide: { on: 32, off: 32 } };
const WIDE = "(min-width: 640px)";

interface Pt {
  x: number;
  y: number;
}
interface Geo {
  // tvlog → History, phones only (when both sit on one row).
  lead: { x1: number; x2: number; y: number } | null;
  from: Pt;
  to: Record<string, Pt>;
}

// A smooth S from `a` to `b`: both ends leave horizontally.
function sCurve(a: Pt, b: Pt): string {
  const mx = (a.x + b.x) / 2;
  return `M${a.x} ${a.y}C${mx} ${a.y} ${mx} ${b.y} ${b.x} ${b.y}`;
}

const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

function slots() {
  return window.matchMedia(WIDE).matches ? SLOTS.wide : SLOTS.phone;
}

// Label i's centre, from the control's top, in the layout where it is the
// selected one: the other labels' slots above it, then half its own.
function centreWhenOn(i: number, s: { on: number; off: number }): number {
  return i * s.off + s.on / 2;
}

/**
 * A page title with a view switch at its right (/history's Episodes /
 * Seasons / Shows; the favorites page's kinds). With fewer than two
 * `options`, just the title in the same place. On phones the row
 * sits in the app header's row (.title-in-header): "History" truly centred,
 * the labels stacked at the right edge of the content column, running
 * past the row's bottom edge (the list leaves room for them), and two thin
 * decorative lines — straight from the "tvlog" wordmark to the title, and an
 * S-curve from the title to the selected label. Desktop: the labels stack
 * beside a left-aligned title, with the curve only.
 *
 * The switch is a radiogroup that answers to a drag as well as a tap:
 * pressing anywhere in its band and moving up or down picks the label nearest
 * the finger (the candidate), and the curve and the roomier selected slot
 * glide to it as it changes; nothing switches until the finger lifts, and
 * then only once, to the last candidate. A tap is a drag that never moved,
 * so a tap in a gap still lands on the nearest label. pointercancel
 * (e.g. the system taking the touch) puts everything back. Keyboard: Tab to
 * the selected label, arrow keys move the selection.
 *
 * Line ends: x from measured text boxes (re-measured on resize and font
 * load); y from the slot heights, so the curve heads for where a label is
 * going rather than where it is mid-glide. Nothing is drawn until measured.
 *
 * Rendered by loading.tsx too (outside the provider: view null), where the
 * labels hold their place invisibly so nothing moves when the page lands.
 */
export default function TitleSwitch<V extends string>({
  title,
  options,
  value,
  onChange,
  ariaLabel,
}: {
  title: string;
  options: readonly SwitchOption<V>[];
  // Null until known (the switch holds its place invisibly).
  value: V | null;
  onChange: (v: V) => void;
  ariaLabel: string;
}) {
  const VIEWS = options.length >= 2 ? options : [];
  const view = value;
  const setView = onChange;
  const rowRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLSpanElement>(null);
  const groupRef = useRef<HTMLDivElement>(null);
  const labelRefs = useRef<Record<string, HTMLSpanElement | null>>({});
  const buttonRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const curveRef = useRef<SVGPathElement>(null);
  const endRef = useRef<Pt | null>(null);
  const [geo, setGeo] = useState<Geo | null>(null);
  // While a pointer is down on the switch: the label it would pick.
  const [candidate, setCandidate] = useState<V | null>(null);
  // The drag's pointer, and the control's top and slot heights at its start
  // (fixed for the drag, so slots gliding under the finger can't feed back
  // into which label is nearest).
  const dragRef = useRef<{
    id: number;
    top: number;
    s: { on: number; off: number };
  } | null>(null);
  // When the last press ended: the click that follows it is already handled.
  const pressEndRef = useRef(-Infinity);

  const shown = candidate ?? view;

  const measure = useCallback(() => {
    // Mid-push the page is shifted but the header's wordmark isn't: keep the
    // last measurement and take a new one when the push ends.
    if (pagePushing()) return;
    const row = rowRef.current?.getBoundingClientRect();
    const title = titleRef.current?.getBoundingClientRect();
    if (!row || !title || title.width === 0) return;
    const group = groupRef.current?.getBoundingClientRect() ?? row;
    const boxes = VIEWS.map(({ v }) =>
      labelRefs.current[v]?.getBoundingClientRect()
    );
    if (boxes.some((b) => !b)) return;
    const mid = (r: DOMRect) => r.top + r.height / 2 - row.top;
    const titleY = mid(title);
    const from = { x: title.right - row.left + GAP, y: titleY };
    const s = slots();
    const to = Object.fromEntries(
      VIEWS.map(({ v }, i) => [
        v,
        {
          x: boxes[i]!.left - row.left - GAP,
          y: group.top - row.top + centreWhenOn(i, s),
        },
      ])
    ) as Record<string, Pt>;
    let lead: Geo["lead"] = null;
    const mark = document
      .querySelector(".app-wordmark")
      ?.getBoundingClientRect();
    if (mark && mark.width > 0 && Math.abs(mid(mark) - titleY) < 8) {
      const x1 = mark.right - row.left + GAP;
      const x2 = title.left - row.left - GAP;
      if (x2 - x1 >= 12) lead = { x1, x2, y: (mid(mark) + titleY) / 2 };
    }
    setGeo({ lead, from, to });
    // Re-measured when the options change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [VIEWS.map((o) => o.v).join()]);

  useLayoutEffect(() => {
    measure();
    const ro = new ResizeObserver(measure);
    for (const el of [
      rowRef.current,
      titleRef.current,
      groupRef.current,
      ...VIEWS.map((o) => labelRefs.current[o.v]),
      document.querySelector(".app-wordmark"),
    ]) {
      if (el) ro.observe(el);
    }
    window.addEventListener("resize", measure);
    window.addEventListener(PAGE_PUSH_END, measure);
    document.fonts?.ready.then(measure).catch(() => {});
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
      window.removeEventListener(PAGE_PUSH_END, measure);
    };
    // VIEWS changes only with `measure`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [measure]);

  const curveFits =
    geo !== null && VIEWS.length > 0 && Object.values(geo.to).every((p) => p.x - geo.from.x >= 16);

  // Glide the curve's end to the shown label (instant on first draw and under
  // reduced motion); a new target mid-glide starts from wherever the end is.
  // The path's `d` is only ever set here, never by React, so a re-render
  // can't snap it mid-glide.
  useLayoutEffect(() => {
    const path = curveRef.current;
    if (!geo || !shown || !path) return;
    const target = geo.to[shown];
    const start = endRef.current;
    const reduce = window.matchMedia(
      "(prefers-reduced-motion: reduce)"
    ).matches;
    if (!start || reduce || !path.getAttribute("d")) {
      path.setAttribute("d", sCurve(geo.from, target));
      endRef.current = target;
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
  }, [geo, shown, curveFits]);

  // The label nearest `clientY`, judged against where each label sits when
  // it is the selected one; so the finger is always inside its candidate's
  // slot, however the slots have moved.
  function nearest(clientY: number): V {
    const d = dragRef.current;
    if (!d) return VIEWS[0].v;
    const y = clientY - d.top;
    let best = 0;
    for (let i = 1; i < VIEWS.length; i++) {
      if (
        Math.abs(y - centreWhenOn(i, d.s)) <
        Math.abs(y - centreWhenOn(best, d.s))
      )
        best = i;
    }
    return VIEWS[best].v;
  }

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    const group = groupRef.current;
    if (
      !view ||
      !group ||
      dragRef.current ||
      (e.pointerType === "mouse" && e.button !== 0)
    ) {
      return;
    }
    try {
      group.setPointerCapture(e.pointerId);
    } catch {}
    dragRef.current = {
      id: e.pointerId,
      top: group.getBoundingClientRect().top,
      s: slots(),
    };
    setCandidate(nearest(e.clientY));
  }

  function onPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (dragRef.current?.id !== e.pointerId) return;
    const c = nearest(e.clientY);
    setCandidate((was) => (was === c ? was : c));
  }

  function onPointerUp(e: React.PointerEvent<HTMLDivElement>) {
    if (dragRef.current?.id !== e.pointerId) return;
    const c = nearest(e.clientY);
    dragRef.current = null;
    pressEndRef.current = e.timeStamp;
    setCandidate(null);
    if (c !== view) setView(c);
  }

  function onPointerCancel(e: React.PointerEvent<HTMLDivElement>) {
    if (dragRef.current?.id !== e.pointerId) return;
    dragRef.current = null;
    setCandidate(null);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (!view) return;
    const step =
      e.key === "ArrowDown" || e.key === "ArrowRight"
        ? 1
        : e.key === "ArrowUp" || e.key === "ArrowLeft"
          ? -1
          : 0;
    if (!step) return;
    e.preventDefault();
    const i = VIEWS.findIndex((o) => o.v === view);
    const next = VIEWS[(i + step + VIEWS.length) % VIEWS.length].v;
    setView(next);
    buttonRefs.current[next]?.focus();
  }

  const option = (v: V, label: string) => {
    const on = shown === v;
    return (
      <button
        key={v}
        ref={(el) => {
          buttonRefs.current[v] = el;
        }}
        type="button"
        role="radio"
        aria-checked={view === v}
        tabIndex={view === v ? 0 : -1}
        disabled={view === null}
        // Presses are handled by the group (press, drag, lift), so the click
        // a press ends with is ignored; this is for Enter/Space and assistive
        // tech that clicks without a press.
        onClick={(e) => {
          if (e.timeStamp - pressEndRef.current > 1000) setView(v);
        }}
        // Phones: the selected label's slot is 30px, the others 20px (SLOTS),
        // stacked from just under the row's top, so the control is 70px
        // whichever is selected; the slot heights glide with the curve. Each
        // runs the control's full width (out into the page's 16px gutter on
        // the right, and well left of the text, for an easy press); the text
        // stays on the column edge. Desktop: 32px each, text left.
        className={`flex w-full items-center justify-end pr-4 text-[15px] leading-5 transition-[height,color] duration-200 ease-in-out motion-reduce:transition-none sm:h-8 sm:justify-start sm:p-0 sm:pl-1 sm:text-[13px] sm:leading-4 ${
          on
            ? "h-[30px] text-foreground"
            : "h-5 text-gray-500 hover:text-gray-300"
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
        <span ref={titleRef}>{title}</span>
      </h1>
      {VIEWS.length > 0 && (
        <div
          ref={groupRef}
          role="radiogroup"
          aria-label={ariaLabel}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
          onKeyDown={onKeyDown}
          // touch-action none: a drag here moves the selection, never the page.
          className={`pointer-events-auto absolute right-0 top-[13px] -mr-4 flex w-[112px] touch-none select-none flex-col sm:static sm:m-0 sm:w-28 ${
            view === null ? "invisible" : ""
          }`}
        >
          {VIEWS.map(({ v, label }) => option(v, label))}
        </div>
      )}
      {geo && (view || VIEWS.length === 0) && (
        <svg
          aria-hidden
          className="pointer-events-none absolute left-0 top-0 h-full w-full overflow-visible text-gray-600/75"
          fill="none"
          stroke="currentColor"
          strokeWidth={1}
          strokeLinecap="round"
        >
          {geo.lead && (
            <line
              x1={geo.lead.x1}
              y1={geo.lead.y}
              x2={geo.lead.x2}
              y2={geo.lead.y}
            />
          )}
          {curveFits && <path ref={curveRef} />}
        </svg>
      )}
    </div>
  );
}
