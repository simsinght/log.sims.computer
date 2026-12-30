"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ProfileIcon } from "@/components/ui/icons/ProfileIcon";
import { holdMenuRow } from "@/components/HoldMenu";

/**
 * The round profile icon at the right end of the header at desktop widths: a
 * menu button with a small dropdown of Profile (/profile) and Settings
 * (/settings), the reply menu's look (NoteReplies) with the hold menu's rows.
 * (On a phone the profile link is in the floating corner on the home screen
 * instead, and Settings is the corner on the profile: FloatingNav.)
 *
 * Click toggles it; Escape, a click outside, or Tab past the last row
 * closes it; arrow keys (and Home/End) move between the rows, Tab and
 * Shift+Tab too; Enter follows a row. Opened from the keyboard (Enter,
 * Space, ArrowDown/Up) focus goes to a row; Escape and a picked row put it
 * back on the icon. A new page closes it.
 *
 * The visible circle is 40px; an invisible ::before ring widens the tap target
 * to 48px without changing the look.
 */
const ITEMS = [
  { href: "/profile", label: "Profile" },
  { href: "/settings", label: "Settings" },
] as const;

export default function ProfileLink({ className = "" }: { className?: string }) {
  const [open, setOpen] = useState(false);
  // Which row takes focus as it opens: 0 or -1 (the last) from the keyboard, null for a click.
  const [focusOnOpen, setFocusOnOpen] = useState<number | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const pathname = usePathname();

  useEffect(() => setOpen(false), [pathname]);

  useEffect(() => {
    if (!open) return;
    const rows = () => [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    if (focusOnOpen !== null) rows().at(focusOnOpen)?.focus();
    const onDown = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
        button.current?.focus();
        return;
      }
      const items = rows();
      const i = items.indexOf(document.activeElement as HTMLElement);
      if (i < 0) return;
      const to =
        e.key === "ArrowDown" ? (i + 1) % items.length
        : e.key === "ArrowUp" ? (i - 1 + items.length) % items.length
        : e.key === "Home" ? 0
        : e.key === "End" ? items.length - 1
        : null;
      if (to === null) return;
      e.preventDefault();
      items[to].focus();
    };
    // Tab off the rows (past the last, or anywhere outside) closes it.
    const onFocusIn = (e: FocusEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    document.addEventListener("focusin", onFocusIn);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("focusin", onFocusIn);
    };
  }, [open, focusOnOpen]);

  const openWith = (row: number | null) => {
    setFocusOnOpen(row);
    setOpen(true);
  };

  return (
    <div ref={wrap} className="relative">
      <button
        ref={button}
        type="button"
        aria-label="Profile"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        // A click (detail > 0) opens without moving focus; Enter or Space
        // (detail 0) puts it on the first row.
        onClick={(e) => (open ? setOpen(false) : openWith(e.detail === 0 ? 0 : null))}
        onKeyDown={(e) => {
          if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
          e.preventDefault();
          const row = e.key === "ArrowDown" ? 0 : -1;
          if (open) menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]')[row < 0 ? ITEMS.length - 1 : row]?.focus();
          else openWith(row);
        }}
        className={`relative flex h-10 w-10 items-center justify-center rounded-full border border-gray-700 bg-surface text-gray-300 transition-colors before:absolute before:-inset-1 before:content-[''] hover:border-gray-500 hover:text-white ${className}`}
      >
        <ProfileIcon className="h-5 w-5" />
      </button>
      {open && (
        <div
          ref={menu}
          id={menuId}
          role="menu"
          aria-label="Profile"
          className="absolute right-0 top-full z-50 mt-2 min-w-32 rounded-xl bg-sheet py-1 shadow-lg ring-1 ring-white/10"
        >
          {ITEMS.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              prefetch={false}
              role="menuitem"
              onClick={() => {
                setOpen(false);
                button.current?.focus();
              }}
              className={`${holdMenuRow} [@media(hover:hover)]:hover:bg-white/[0.08]`}
            >
              {item.label}
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
