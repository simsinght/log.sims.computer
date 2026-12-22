"use client";

import { useRef, type PointerEvent as ReactPointerEvent, type RefObject } from "react";

// The log sheet's dismiss gesture (src/components/LogDialog.tsx), for the
// other bottom sheets: the same thresholds.
const DRAG_START_PX = 8;
const DISMISS_PX = 90;
const FLICK_PX_PER_MS = 0.5;
const FLICK_MIN_PX = 24;

/**
 * Swipe down to dismiss a bottom sheet, phones only, as the log sheet does:
 * a press anywhere on the panel (`onPointerDown`, for Sheet's `panelProps`)
 * becomes a drag once it moves down more than sideways, when it started in
 * the header (`headerRef`) or while the scroll area (`scrollRef`) is at its
 * top; the panel follows the finger and closes past 90px or on a flick,
 * else springs back. Up, sideways, or a scrolled list: the gesture is the
 * content's. Fields and anything marked `[data-no-sheet-drag]` never start
 * one. Backdrop taps and Escape stay Sheet's.
 */
export function useSheetDismissDrag({
  panelRef,
  scrollRef,
  headerRef,
  onClose,
}: {
  panelRef: RefObject<HTMLDivElement | null>;
  scrollRef?: RefObject<HTMLElement | null>;
  headerRef?: RefObject<HTMLElement | null>;
  onClose: () => void;
}): { onPointerDown: (e: ReactPointerEvent<HTMLDivElement>) => void } {
  const drag = useRef<{ id: number; x: number; y: number; lastY: number; lastT: number; v: number; dy: number; active: boolean } | null>(null);

  function onPointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    if (!window.matchMedia("(max-width: 639px)").matches) return;
    const from = e.target as HTMLElement;
    if (from.closest("input, textarea, select, [data-no-sheet-drag], .wheel-col")) return;
    const fromHeader = headerRef?.current?.contains(from) ?? false;
    const atTop = (scrollRef?.current?.scrollTop ?? 0) <= 0;
    if (!fromHeader && !atTop) return;
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, lastY: e.clientY, lastT: e.timeStamp, v: 0, dy: 0, active: false };
    const move = (ev: PointerEvent) => onMove(ev);
    const end = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      onEnd(ev);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  }

  function onMove(e: PointerEvent) {
    const s = drag.current;
    const panel = panelRef.current;
    if (!s || !panel || e.pointerId !== s.id) return;
    const dy = e.clientY - s.y;
    const dx = e.clientX - s.x;
    if (!s.active) {
      if (dy > DRAG_START_PX && dy > Math.abs(dx)) {
        s.active = true;
        panel.setPointerCapture(s.id);
        panel.style.animation = "none";
        panel.style.transition = "none";
      } else {
        // Up or sideways: the content's gesture (a list scrolling, a tap).
        if (Math.abs(dx) > DRAG_START_PX || dy < -DRAG_START_PX) drag.current = null;
        return;
      }
    }
    const dt = e.timeStamp - s.lastT;
    if (dt > 0) {
      s.v = (e.clientY - s.lastY) / dt;
      s.lastY = e.clientY;
      s.lastT = e.timeStamp;
    }
    s.dy = Math.max(0, dy);
    panel.style.transform = `translateY(${s.dy}px)`;
  }

  function onEnd(e: PointerEvent) {
    const s = drag.current;
    const panel = panelRef.current;
    if (!s || e.pointerId !== s.id) return;
    drag.current = null;
    if (!s.active || !panel) return;
    if (panel.hasPointerCapture(s.id)) panel.releasePointerCapture(s.id);
    if (s.dy > DISMISS_PX || (s.v > FLICK_PX_PER_MS && s.dy > FLICK_MIN_PX)) {
      onClose();
      return;
    }
    panel.style.transition = "transform .2s cubic-bezier(.32,.72,0,1)";
    panel.style.transform = "translateY(0)";
  }

  return { onPointerDown };
}
