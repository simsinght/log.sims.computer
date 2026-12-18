"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** How long a swallowed click is waited for after the press that opens the menu. */
const SWALLOW_MS = 800;
/** The menu's width and its gap from what it was opened on (CSS px). */
const MENU_W = 220;
const GAP = 8;
const EDGE = 12;

/** One row of the menu (a button with role="menuitem"). */
export const holdMenuRow =
  "flex h-11 w-full items-center gap-3 px-4 text-left text-[15px] outline-none active:bg-white/[0.12] focus-visible:bg-white/[0.08] disabled:opacity-50";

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
    const onScroll = () => close(false);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, { capture: true, passive: true });
    if (keyboard) menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    return () => {
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [keyboard, focusOnClose, onClose]);

  return createPortal(
    <div className="fixed inset-0 z-50" data-hold-menu>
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
