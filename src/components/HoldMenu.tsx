"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useScrollLock } from "@/lib/useScrollLock";
import { createDragPick, type DragPick } from "@/lib/holdDrag";

/** How long a swallowed click is waited for after the press that opens the menu. */
const SWALLOW_MS = 800;
/** The menu's width and its gap from what it was opened on (CSS px). */
const MENU_W = 220;
const GAP = 8;
const EDGE = 12;

/** One row of the menu (a button with role="menuitem"). */
export const holdMenuRow =
  "flex h-11 w-full items-center gap-3 px-4 text-left text-[15px] outline-none active:bg-white/[0.12] data-[drag-hover]:bg-white/[0.12] focus-visible:bg-white/[0.08] disabled:opacity-50";

// Whether a finger is down anywhere on the page (document-level, passive),
// so a menu knows it was opened by a hold that is still going on. Installed
// by the first holdTouchGuard, before any hold can happen.
let fingerDown = false;
let trackingFingers = false;
function trackFingers(): void {
  if (trackingFingers || typeof document === "undefined") return;
  trackingFingers = true;
  const update = (e: TouchEvent) => {
    fingerDown = e.touches.length > 0;
  };
  for (const type of ["touchstart", "touchend", "touchcancel"] as const) {
    document.addEventListener(type, update, { capture: true, passive: true });
  }
}

// Menus open with the finger that opened them still down.
let heldMenus = 0;

function guardMove(e: TouchEvent): void {
  if (heldMenus > 0 && e.cancelable) e.preventDefault();
}

/**
 * A callback ref for everything that opens a hold menu (a Discover row, a
 * Next up card, a hold-to-copy title): a non-passive touchmove listener on
 * it, there from before the touch starts, which cancels the moves of a
 * finger that held it until the menu opened, so the page doesn't scroll
 * under the drag. iOS only lets a touchmove cancel scrolling when a
 * non-passive listener covered the spot where the touch began; a listener
 * added once the hold fires would be too late. Before the hold fires it does
 * nothing, so a touch that moves still scrolls (and gives up the hold).
 */
export function holdTouchGuard(el: HTMLElement | null): (() => void) | void {
  if (!el) return;
  trackFingers();
  el.addEventListener("touchmove", guardMove, { passive: false });
  return () => el.removeEventListener("touchmove", guardMove);
}

/** The hairline between two rows. */
export function HoldMenuDivider() {
  return <div className="mx-4 h-px bg-white/[0.08]" aria-hidden />;
}

/**
 * The app's press-and-hold menu (a Discover poster, a page's title or
 * synopsis): the page dimmed, what was held drawn again lit and a little
 * lifted where it is (`lift`, sized to `target`'s box), and the rows under
 * it (above when there is no room; when neither fits, by the finger).
 * Escape, a tap outside or any scroll closes it; arrow keys move between
 * the rows. `focusOnClose` gets focus back after Escape.
 *
 * Opened by a hold whose finger is still down: the page is locked
 * (lib/useScrollLock, as the sheets do; holdTouchGuard on the held element
 * makes iOS honour it for this touch), and the finger can slide onto a row
 * and lift to pick it (lib/holdDrag: the row is highlighted like a press;
 * a lift elsewhere, or before the finger has really moved, picks nothing and
 * the menu stays open for a tap).
 */
export function HoldMenu({
  target,
  label,
  keyboard,
  point,
  lift,
  focusOnClose,
  onClose,
  children,
}: {
  target: HTMLElement;
  label: string;
  keyboard: boolean;
  /** Where the finger was, for a target too tall to put the menu by. */
  point?: { x: number; y: number } | null;
  lift: (box: DOMRect) => ReactNode;
  focusOnClose?: HTMLElement | null;
  onClose: () => void;
  children: ReactNode;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ box: DOMRect; left: number; top: number } | null>(null);
  // Opened by a hold still under way (read once, as the menu mounts).
  const [held] = useState(() => fingerDown);
  useScrollLock(held);

  useEffect(() => {
    if (!held) return;
    heldMenus++;
    const rows = () =>
      [...(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])].filter((b) => !b.disabled);
    const rowAt = (x: number, y: number): number | null => {
      const el = document.elementFromPoint(x, y)?.closest<HTMLButtonElement>('[role="menuitem"]');
      if (!el || !menuRef.current?.contains(el)) return null;
      const i = rows().indexOf(el);
      return i < 0 ? null : i;
    };
    let live = true;
    let pick: DragPick | null = null;
    let lit: HTMLElement | null = null;
    const light = (i: number | null) => {
      const el = i === null ? null : (rows()[i] ?? null);
      if (el === lit) return;
      lit?.removeAttribute("data-drag-hover");
      lit = el;
      lit?.setAttribute("data-drag-hover", "");
    };
    const stop = () => {
      if (!live) return;
      live = false;
      heldMenus--;
      light(null);
    };
    const onMove = (e: TouchEvent) => {
      if (!live || e.touches.length !== 1) return;
      if (e.cancelable) e.preventDefault();
      const t = e.touches[0];
      // The menu is in place by the first move; the row under the opening
      // point then (if any) can only be picked after a real move.
      pick ??= createDragPick(point ?? null, point ? rowAt(point.x, point.y) : null);
      light(pick.move(t.clientX, t.clientY, rowAt(t.clientX, t.clientY)));
    };
    const onEnd = (e: TouchEvent) => {
      if (!live) return;
      const t = e.changedTouches[0];
      const chosen = pick && t ? pick.lift(rowAt(t.clientX, t.clientY)) : null;
      stop();
      if (chosen === null) return;
      if (e.cancelable) e.preventDefault();
      // Exactly what a tap on the row does.
      rows()[chosen]?.click();
    };
    // A new touch (a tap on the menu or the dimmed page) is not this drag.
    const onStart = () => stop();
    document.addEventListener("touchmove", onMove, { passive: false });
    document.addEventListener("touchend", onEnd);
    document.addEventListener("touchcancel", stop);
    document.addEventListener("touchstart", onStart, { passive: true });
    return () => {
      stop();
      document.removeEventListener("touchmove", onMove);
      document.removeEventListener("touchend", onEnd);
      document.removeEventListener("touchcancel", stop);
      document.removeEventListener("touchstart", onStart);
    };
  }, [held, point]);

  useLayoutEffect(() => {
    const r = target.getBoundingClientRect();
    const h = menuRef.current?.offsetHeight ?? 100;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const left = Math.min(Math.max(EDGE, point && r.height > vh / 3 ? point.x - MENU_W / 2 : r.left), vw - MENU_W - EDGE);
    const below = r.bottom + GAP;
    const above = r.top - GAP - h;
    const top =
      below + h <= vh - EDGE
        ? below
        : above >= EDGE || !point
          ? Math.max(EDGE, above)
          : Math.min(Math.max(EDGE, point.y + GAP * 3), vh - EDGE - h);
    setPos({ box: r, left, top });
  }, [target, point]);

  useEffect(() => {
    const close = (restore: boolean) => {
      onClose();
      if (restore) focusOnClose?.focus();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close(true);
        return;
      }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        const items = [...(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
        if (items.length === 0) return;
        e.preventDefault();
        const i = items.indexOf(document.activeElement as HTMLElement);
        const next = e.key === "ArrowDown" ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
        items[next].focus();
      }
    };
    // A scroll closes it; a held menu locks the page instead (the lock's
    // own jump to the top would read as a scroll).
    const onScroll = () => close(false);
    document.addEventListener("keydown", onKey);
    if (!held) window.addEventListener("scroll", onScroll, { capture: true, passive: true });
    if (keyboard) menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    return () => {
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [keyboard, focusOnClose, onClose, held]);

  return createPortal(
    <div className="fixed inset-0 z-[70]" data-hold-menu>
      {/* The dimmed page: a tap anywhere on it closes the menu. */}
      <div className="absolute inset-0 bg-black/60" onClick={onClose} aria-hidden />
      {pos && lift(pos.box)}
      <div
        ref={menuRef}
        role="menu"
        aria-label={label}
        className="absolute rounded-xl bg-sheet py-1 shadow-lg ring-1 ring-white/10"
        style={{ width: MENU_W, left: pos?.left ?? -9999, top: pos?.top ?? -9999 }}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}

/**
 * Swallows the next click (capture phase) if it comes within SWALLOW_MS,
 * unless it lands in the menu: the press that opens the menu opens nothing.
 */
export function swallowNextClick(): void {
  const onClick = (e: MouseEvent) => {
    // The menu's own items, and the haptic switch's label (lib/client/haptic).
    if ((e.target as Element | null)?.closest?.("[data-hold-menu] [role=menu], [data-haptic]")) return;
    e.preventDefault();
    e.stopPropagation();
    done();
  };
  const timer = setTimeout(() => done(), SWALLOW_MS);
  function done() {
    clearTimeout(timer);
    document.removeEventListener("click", onClick, true);
  }
  document.addEventListener("click", onClick, true);
}
