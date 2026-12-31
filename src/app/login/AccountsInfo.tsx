"use client";

import { useEffect, useRef } from "react";
import { InfoIcon } from "@/components/ui/icons/InfoIcon";

export const ACCOUNTS_INFO_ID = "signin-info";

/** Which accounts sign in: the same words for the (i) note and the line. */
export function AccountsInfoText() {
  return (
    <>
      Bluesky, Blacksky or any atmosphere account.
      <br />
      Like name.bsky.social or your own domain.
    </>
  );
}

/**
 * The (i) inside the handle field's right edge and the note it opens under
 * the field. Both are placed by CSS alone, absolute to the field's wrapper
 * (HandleTypeahead's `relative` div; rendered as its `trailing`): the button
 * fills the field's height at the right, the note spans the field's width
 * just below it, over whatever follows, so nothing moves when it opens and
 * it can't run off a narrow screen. The button never takes focus from the
 * field on a tap (no blur, so the iOS keyboard stays where it is). Closes on
 * a second tap, a tap anywhere else, or Escape.
 */
export function AccountsInfo({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const note = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      const t = e.target as Node;
      if (button.current?.contains(t) || note.current?.contains(t)) return;
      onOpenChange(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") onOpenChange(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", esc);
    };
  }, [open, onOpenChange]);

  return (
    <>
      <button
        ref={button}
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => onOpenChange(!open)}
        aria-expanded={open}
        aria-controls={ACCOUNTS_INFO_ID}
        aria-label="Which accounts work"
        className={`absolute inset-y-0 right-0 flex w-12 items-center justify-center rounded-r-xl transition-colors ${
          open ? "text-gray-300" : "text-gray-500 hover:text-gray-300"
        }`}
      >
        <InfoIcon className="h-5 w-5" />
      </button>
      <div
        ref={note}
        id={ACCOUNTS_INFO_ID}
        hidden={!open}
        className="absolute inset-x-0 top-full z-30 mt-2 rounded-xl bg-sheet px-4 py-3 text-[13px] leading-snug text-gray-300 shadow-lg ring-1 ring-white/10"
      >
        <AccountsInfoText />
      </div>
    </>
  );
}
