"use client";

import { useEffect } from "react";

/**
 * Tucks the floating Home/Search buttons (FloatingNav's `useTucked`) while
 * `on`: an edit mode whose rows carry their own right-edge controls (the
 * reorder lists). A count on <html data-nav-tucked>, so two at once don't
 * undo each other; restored on unmount.
 */
export const NAV_TUCKED_ATTR = "data-nav-tucked";

export function useTuckFloatingNav(on: boolean): void {
  useEffect(() => {
    if (!on) return;
    const el = document.documentElement;
    const n = Number(el.getAttribute(NAV_TUCKED_ATTR) ?? "0") + 1;
    el.setAttribute(NAV_TUCKED_ATTR, String(n));
    return () => {
      const left = Number(el.getAttribute(NAV_TUCKED_ATTR) ?? "1") - 1;
      if (left > 0) el.setAttribute(NAV_TUCKED_ATTR, String(left));
      else el.removeAttribute(NAV_TUCKED_ATTR);
    };
  }, [on]);
}
