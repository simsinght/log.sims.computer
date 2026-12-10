"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { Poster, THUMB_POSTER_BOX } from "@/components/ui/Poster";
import { GripIcon } from "@/components/ui/icons/GripIcon";
import { ToTopIcon } from "@/components/ui/icons/ToTopIcon";
import { CloseIcon } from "@/components/ui/icons/CloseIcon";
import { showToast } from "@/components/Toaster";
import { apiFetch, readJson } from "@/lib/client/apiFetch";
import { MAX_WRITES_PER_MOVE } from "@/lib/ordering";
import { useTuckFloatingNav } from "@/lib/client/tuckNav";

/** One row of a ReorderList. */
export interface ReorderItem {
  key: string;
  title: string;
  caption?: string | null;
  posterUrl: string | null;
}

// Near the top/bottom edge of the screen, a drag scrolls the page (px of
// edge, px per frame at the very edge).
const EDGE = 72;
const MAX_SPEED = 14;
// Keyboard moves are sent once the keys stop (one request per "drop").
const KEY_COMMIT_MS = 700;

function reducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Edit mode for a user-ordered collection (favorites of one kind, a custom
 * list): a compact vertical list, each row a drag handle, a small poster,
 * the title, "Move to top" and (with `onRemove`) remove.
 *
 * Dragging: pointer events on the handle (touch-action none, so the page
 * doesn't scroll from it): the row lifts and follows the finger, the others
 * slide out of the way (a quick transform; none with reduced motion), and
 * the page scrolls when the finger nears the top or bottom edge. Dropping
 * sends ONE request (POST `endpoint` { key, after, before }); the list
 * changes at once and goes back if the request fails. Keyboard: focus a
 * handle, arrow keys move the row (Home: to the top), announced in a live
 * region, sent when the keys stop.
 *
 * A drop never lands further down than the server would write for
 * (src/lib/ordering.ts maxDropIndex: at most MAX_WRITES_PER_MOVE rows below
 * the user's ordered ones); "Move to top" always works.
 */
export function ReorderList({
  items: initial,
  positioned: initialPositioned,
  endpoint,
  label,
  onRemove,
  removeLabel = "Remove",
  onOrder,
}: {
  items: ReorderItem[];
  // How many leading items already have a position (the ordered prefix).
  positioned: number;
  endpoint: string;
  // What the list is (for the screen-reader name), e.g. "Shows".
  label: string;
  // Remove one (un-favorite / take off the list); resolves false on failure.
  onRemove?: (item: ReorderItem) => Promise<boolean>;
  removeLabel?: string;
  // Called with the row keys whenever the shown order changes.
  onOrder?: (keys: string[]) => void;
}) {
  const [items, setItems] = useState(initial);
  const [positioned, setPositioned] = useState(initialPositioned);
  const [drag, setDrag] = useState<{ key: string; from: number; over: number; dy: number } | null>(null);
  const [announce, setAnnounce] = useState("");
  const rows = useRef(new Map<string, HTMLLIElement>());
  const handles = useRef(new Map<string, HTMLButtonElement>());
  const geo = useRef<{ tops: number[]; heights: number[]; startY: number; startScroll: number; lastY: number } | null>(null);
  const raf = useRef<number | null>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const keyMove = useRef<{ key: string; before: ReorderItem[]; timer: number } | null>(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;

  const helpId = useId();
  // The floating Home button would sit over the rows' right-edge controls.
  useTuckFloatingNav(true);
  // Different rows from the parent (a server refresh, a removal) reset the
  // list; the same rows in another order (our own moves echoed back) don't.
  const sig = initial
    .map((x) => x.key)
    .sort()
    .join(",");
  const lastSig = useRef(sig);
  useEffect(() => {
    if (lastSig.current === sig) return;
    lastSig.current = sig;
    setItems(initial);
    setPositioned(initialPositioned);
  }, [sig, initial, initialPositioned]);

  useEffect(() => () => stopScroll(), []);

  const onOrderRef = useRef(onOrder);
  onOrderRef.current = onOrder;
  const orderSig = items.map((x) => x.key).join(",");
  useEffect(() => {
    onOrderRef.current?.(orderSig ? orderSig.split(",") : []);
  }, [orderSig]);

  function maxIndex(from: number, list: ReorderItem[]): number {
    // The ordered prefix without the moved item, plus the batch bound.
    const p = from < positioned ? positioned - 1 : positioned;
    return Math.min(list.length - 1, p + MAX_WRITES_PER_MOVE - 1);
  }

  function moved(list: ReorderItem[], from: number, to: number): ReorderItem[] {
    const next = list.slice();
    const [x] = next.splice(from, 1);
    next.splice(to, 0, x);
    return next;
  }

  /** Sends one move (queued behind any in flight); rolls back to `before` on failure. */
  function commit(key: string, next: ReorderItem[], before: ReorderItem[]) {
    const i = next.findIndex((x) => x.key === key);
    const body = { key, after: i > 0 ? next[i - 1].key : null, before: i < next.length - 1 ? next[i + 1].key : null };
    queue.current = queue.current.then(async () => {
      try {
        const res = await apiFetch(endpoint, { method: "POST", json: body });
        const out = await readJson<{ order: string[]; positioned: number }>(res);
        if (!res.ok) throw new Error(out.error ?? "Couldn't save the order");
        if (typeof out.positioned === "number") setPositioned(out.positioned);
        if (Array.isArray(out.order)) {
          // The server's order (it re-anchors on a stale neighbour): keep
          // the loaded rows in it.
          const rank = new Map(out.order.map((k, n) => [k, n]));
          setItems((cur) =>
            [...cur].sort((a, b) => (rank.get(a.key) ?? Infinity) - (rank.get(b.key) ?? Infinity)),
          );
        }
      } catch (err) {
        setItems(before);
        showToast(err instanceof Error ? err.message : "Couldn't save the order", "warning");
      }
    });
  }

  function moveTo(from: number, to: number) {
    const list = itemsRef.current;
    if (to === from) return;
    const next = moved(list, from, to);
    setItems(next);
    setAnnounce(`${list[from].title}, position ${to + 1} of ${list.length}`);
    commit(list[from].key, next, list);
  }

  // --- drag ------------------------------------------------------------------------

  function stopScroll() {
    if (raf.current !== null) cancelAnimationFrame(raf.current);
    raf.current = null;
  }

  function update(clientY: number) {
    const g = geo.current;
    if (!g) return;
    g.lastY = clientY;
    setDrag((d) => {
      if (!d) return d;
      const dy = clientY - g.startY + (window.scrollY - g.startScroll);
      const center = g.tops[d.from] + g.heights[d.from] / 2 + dy;
      let over = 0;
      for (let i = 0; i < g.tops.length; i++) {
        if (i === d.from) continue;
        if (g.tops[i] + g.heights[i] / 2 < center) over++;
      }
      over = Math.min(over, maxIndex(d.from, itemsRef.current));
      return { ...d, dy, over };
    });
  }

  function scrollLoop() {
    const g = geo.current;
    if (!g) return;
    const y = g.lastY;
    const h = window.innerHeight;
    const speed =
      y < EDGE ? -MAX_SPEED * ((EDGE - y) / EDGE) : y > h - EDGE ? MAX_SPEED * ((y - (h - EDGE)) / EDGE) : 0;
    if (speed !== 0) {
      window.scrollBy(0, speed);
      update(y);
    }
    raf.current = requestAnimationFrame(scrollLoop);
  }

  function onPointerDown(e: ReactPointerEvent<HTMLButtonElement>, index: number) {
    if (e.button !== 0 || drag) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const list = itemsRef.current;
    const tops: number[] = [];
    const heights: number[] = [];
    for (const it of list) {
      const r = rows.current.get(it.key)?.getBoundingClientRect();
      tops.push((r?.top ?? 0) + window.scrollY);
      heights.push(r?.height ?? 0);
    }
    geo.current = { tops, heights, startY: e.clientY, startScroll: window.scrollY, lastY: e.clientY };
    setDrag({ key: list[index].key, from: index, over: index, dy: 0 });
    stopScroll();
    raf.current = requestAnimationFrame(scrollLoop);
  }

  function onPointerMove(e: ReactPointerEvent<HTMLButtonElement>) {
    if (!drag) return;
    e.preventDefault();
    update(e.clientY);
  }

  function endDrag(cancel: boolean) {
    stopScroll();
    const d = drag;
    geo.current = null;
    setDrag(null);
    if (!d || cancel) return;
    moveTo(d.from, d.over);
  }

  // --- keyboard ----------------------------------------------------------------------

  function onKeyDown(e: KeyboardEvent<HTMLButtonElement>, index: number) {
    const list = itemsRef.current;
    let to: number | null = null;
    if (e.key === "ArrowUp") to = Math.max(0, index - 1);
    else if (e.key === "ArrowDown") to = Math.min(maxIndex(index, list), index + 1);
    else if (e.key === "Home") to = 0;
    if (to === null) return;
    e.preventDefault();
    if (to === index) return;
    const key = list[index].key;
    const next = moved(list, index, to);
    setItems(next);
    setAnnounce(`${list[index].title}, position ${to + 1} of ${list.length}`);
    // One request once the keys stop.
    const pending = keyMove.current;
    if (pending && pending.key !== key) {
      window.clearTimeout(pending.timer);
      commit(pending.key, list, pending.before);
      keyMove.current = null;
    }
    const before = keyMove.current?.before ?? list;
    if (keyMove.current) window.clearTimeout(keyMove.current.timer);
    keyMove.current = {
      key,
      before,
      timer: window.setTimeout(() => {
        keyMove.current = null;
        commit(key, itemsRef.current, before);
      }, KEY_COMMIT_MS),
    };
    requestAnimationFrame(() => handles.current.get(key)?.focus());
  }

  async function remove(item: ReorderItem) {
    if (!onRemove) return;
    const before = itemsRef.current;
    const at = before.findIndex((x) => x.key === item.key);
    setItems(before.filter((x) => x.key !== item.key));
    if (at >= 0 && at < positioned) setPositioned((p) => p - 1);
    if (!(await onRemove(item))) {
      setItems(before);
      if (at >= 0 && at < positioned) setPositioned((p) => p + 1);
    }
  }

  const slide = reducedMotion() ? "" : "transition-transform duration-150 ease-out";
  const shift = drag ? (geo.current?.heights[drag.from] ?? 0) : 0;

  return (
    <>
      <ul aria-label={label} className="divide-y divide-gray-800/70">
        {items.map((item, i) => {
          const dragging = drag?.key === item.key;
          let y = 0;
          if (drag && !dragging) {
            if (drag.from < drag.over && i > drag.from && i <= drag.over) y = -shift;
            else if (drag.from > drag.over && i >= drag.over && i < drag.from) y = shift;
          }
          return (
            <li
              key={item.key}
              ref={(el) => {
                if (el) rows.current.set(item.key, el);
                else rows.current.delete(item.key);
              }}
              style={{ transform: dragging ? `translateY(${drag!.dy}px)` : y ? `translateY(${y}px)` : undefined }}
              className={`relative flex items-center gap-2 py-2 ${dragging ? "" : "bg-background"} ${
                dragging ? "z-10 rounded-md bg-raised shadow-xl shadow-black/60 ring-1 ring-gray-700" : drag ? slide : ""
              }`}
            >
              <button
                type="button"
                ref={(el) => {
                  if (el) handles.current.set(item.key, el);
                  else handles.current.delete(item.key);
                }}
                aria-label={`Reorder ${item.title}${item.caption ? ` ${item.caption}` : ""}`}
                aria-describedby={helpId}
                onPointerDown={(e) => onPointerDown(e, i)}
                onPointerMove={onPointerMove}
                onPointerUp={() => endDrag(false)}
                onPointerCancel={() => endDrag(true)}
                onKeyDown={(e) => onKeyDown(e, i)}
                onContextMenu={(e) => e.preventDefault()}
                className={`-my-2 -ml-3 flex min-h-14 w-11 shrink-0 cursor-grab touch-none select-none items-center justify-center text-gray-500 [-webkit-touch-callout:none] hover:text-gray-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 ${
                  dragging ? "cursor-grabbing text-gray-200" : ""
                }`}
              >
                <GripIcon className="h-5 w-5" />
              </button>
              <Poster url={item.posterUrl} box={THUMB_POSTER_BOX} sizes="40px" fallback={null} />
              <div className={`min-w-0 flex-1 transition-transform ${dragging ? "scale-[1.02]" : ""}`}>
                <p className="truncate text-sm leading-5">{item.title}</p>
                {item.caption && <p className="truncate text-xs leading-4 text-gray-400">{item.caption}</p>}
              </div>
              <button
                type="button"
                onClick={() => moveTo(i, 0)}
                disabled={i === 0}
                aria-hidden={i === 0 || undefined}
                tabIndex={i === 0 ? -1 : undefined}
                aria-label={`Move ${item.title}${item.caption ? ` ${item.caption}` : ""} to top`}
                title="Move to top"
                className={`flex h-11 w-11 shrink-0 items-center justify-center text-gray-500 hover:text-white ${i === 0 ? "invisible" : ""}`}
              >
                <ToTopIcon className="h-5 w-5" />
              </button>
              {onRemove && (
                <button
                  type="button"
                  onClick={() => void remove(item)}
                  aria-label={`${removeLabel} ${item.title}${item.caption ? ` ${item.caption}` : ""}`}
                  className="-mr-2 flex h-11 w-11 shrink-0 items-center justify-center text-gray-500 hover:text-white"
                >
                  <CloseIcon className="h-4 w-4" />
                </button>
              )}
            </li>
          );
        })}
      </ul>
      <p id={helpId} className="sr-only">
        Drag, or use the arrow keys, to reorder.
      </p>
      <p aria-live="polite" className="sr-only">
        {announce}
      </p>
    </>
  );
}
