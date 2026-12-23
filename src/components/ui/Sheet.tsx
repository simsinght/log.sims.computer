"use client";

import { useEffect, useLayoutEffect, type HTMLAttributes, type ReactNode, type RefObject } from "react";
import { useScrollLock } from "@/lib/useScrollLock";
import { kbDebugColours } from "@/lib/client/kbDebug";

// Open sheets (nested ones count once each), for `html.sheet-open`.
let openSheets = 0;

/**
 * The bottom sheet shell shared by the log sheet, "Add to list" and the
 * history filter: a dimmed backdrop (a press on it, not inside the panel,
 * dismisses), and a panel that slides up from the bottom on phones and is a
 * centred dialog from `sm` up (motion and safe-area spacing: `.sheet-*` in
 * globals.css). It locks the page's scroll (touches may still scroll inside
 * the panel) and closes on Escape unless something inside consumed the key
 * (`defaultPrevented`).
 *
 * Content is the caller's: header rows, scroll areas and any drag-to-dismiss
 * (the panel's ref and pointer handlers pass through, so a caller's drag can
 * move the panel itself). It renders in place; callers that need to escape a
 * stacking context portal it to <body> themselves.
 */
export function Sheet({
  onClose,
  panelRef,
  maxHeight,
  labelledBy,
  label,
  panelProps,
  children,
}: {
  onClose: () => void;
  panelRef: RefObject<HTMLDivElement | null>;
  /** The panel's height cap, as a class (e.g. "max-h-[92dvh]"). */
  maxHeight: string;
  labelledBy?: string;
  label?: string;
  /** Extra panel attributes: pointer handlers for a caller's drag. */
  panelProps?: Omit<HTMLAttributes<HTMLDivElement>, "className" | "role" | "children">;
  children: ReactNode;
}) {
  useScrollLock(true, panelRef);

  // While a sheet is open, <html> carries `sheet-open`: on phones the root
  // canvas (whatever iOS paints outside or behind the page, e.g. around the
  // keyboard) is then the sheet's grey, while <body> still paints the page's
  // own #0a0a0a (globals.css). `?kbdebug=1` swaps in loud diagnostic colours.
  useLayoutEffect(() => {
    openSheets += 1;
    document.documentElement.classList.add("sheet-open");
    const undoDebug = kbDebugColours();
    return () => {
      undoDebug();
      openSheets -= 1;
      if (openSheets === 0) document.documentElement.classList.remove("sheet-open");
    };
  }, []);

  useEffect(() => {
    // On window, not document: React's root container is `document`, so a
    // document listener would sit beside React's delegated one and run even
    // when a field (the tag input) stops propagation. Window is always after
    // document on the bubble path; `defaultPrevented` marks a consumed key.
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape" && !e.defaultPrevented) onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="sheet-backdrop fixed inset-0 z-[100] flex items-end justify-center bg-black/60 sm:items-center sm:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        {...panelProps}
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        aria-label={label}
        className={`sheet-panel flex ${maxHeight} w-full flex-col overflow-hidden rounded-t-[30px] bg-sheet text-foreground [-webkit-tap-highlight-color:transparent] sm:max-w-md sm:rounded-[28px]`}
      >
        {children}
      </div>
    </div>
  );
}

/** The grab bar at the top of a sheet (phones only). */
export function SheetHandle() {
  return <div className="mx-auto mt-2 h-[5px] w-9 rounded-full bg-white/20 sm:hidden" />;
}

/** The × in a sheet's title row. */
export function SheetClose({ onClick }: { onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className="-mr-2 -mt-2 flex h-11 w-11 shrink-0 items-center justify-center text-2xl leading-none text-gray-500 transition-colors hover:text-gray-300"
      aria-label="Close"
    >
      &times;
    </button>
  );
}
