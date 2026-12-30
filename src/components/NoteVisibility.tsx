"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { holdMenuRow } from "@/components/HoldMenu";
import { ChevronDownIcon } from "@/components/ui/icons/ChevronDownIcon";
import { MenuCheckIcon } from "@/components/ui/icons/MenuCheckIcon";

export type NoteVisibility = "public" | "friends" | "private";
export type FriendsAccess = "ok" | "reauth" | "unavailable";

// What GET /api/log/note said: whether this session can keep a note
// friends-only (Friends) and in the diary space (Private), each "ok",
// "reauth" (offered, but choosing it asks to sign in again: one line under
// the editor) or "unavailable" (not offered), and the Settings default for a
// new note.
interface NoteChoice {
  friends: FriendsAccess;
  private: FriendsAccess;
  default: NoteVisibility;
}

function access(v: unknown): FriendsAccess {
  return v === "ok" || v === "reauth" ? v : "unavailable";
}

// One answer per page for a minute: the log sheet and the note editors open
// often, and the answer only changes with Settings (forgetNoteChoice) or a
// new sign-in (a full page load).
const TTL_MS = 60_000;
let cached: { at: number; promise: Promise<NoteChoice> } | null = null;
let settled: NoteChoice | null = null;

function loadNoteChoice(): Promise<NoteChoice> {
  if (cached && Date.now() - cached.at < TTL_MS) return cached.promise;
  const promise = fetch("/api/log/note", { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : null))
    .then((d: (Partial<NoteChoice> & { choice?: boolean }) | null): NoteChoice => ({
      friends: access(d?.friends),
      // An older server answered `choice` only.
      private: d?.private !== undefined ? access(d.private) : d?.choice === true ? "ok" : "unavailable",
      default: d?.default === "private" || d?.default === "friends" ? d.default : "public",
    }))
    .catch((): NoteChoice => ({ friends: "unavailable", private: "unavailable", default: "public" }));
  cached = { at: Date.now(), promise };
  void promise.then((c) => {
    settled = c;
  });
  return promise;
}

/** Drop the cached answer (Settings changed the default). */
export function forgetNoteChoice(): void {
  cached = null;
  settled = null;
}

/** The homes a note may be given from this session, in the picker's order. */
export function noteOptions(c: NoteChoice): NoteVisibility[] {
  const out: NoteVisibility[] = ["public"];
  if (c.friends !== "unavailable") out.push("friends");
  if (c.private !== "unavailable") out.push("private");
  return out;
}

function useChoice(): NoteChoice | null {
  const [choice, setChoice] = useState<NoteChoice | null>(() => settled);
  useEffect(() => {
    let live = true;
    void loadNoteChoice().then((c) => {
      if (live) setChoice(c);
    });
    return () => {
      live = false;
    };
  }, []);
  return choice;
}

/**
 * The default visibility for a new note when this session may choose per
 * note, or null when the editors show no choice (still loading, only one
 * home on offer, or a default this session can't offer: notes then go where
 * the account's default says, as before).
 */
export function useNoteChoice(): NoteVisibility | null {
  const choice = useChoice();
  if (!choice) return null;
  const options = noteOptions(choice);
  return options.length > 1 && options.includes(choice.default) ? choice.default : null;
}

/** The options the picker shows, and whether Friends / Private need a new sign-in first. */
export function useNoteOptions(): { options: NoteVisibility[]; friends: FriendsAccess; private: FriendsAccess } {
  const choice = useChoice();
  return choice
    ? { options: noteOptions(choice), friends: choice.friends, private: choice.private }
    : { options: ["public"], friends: "unavailable", private: "unavailable" };
}

/** Whether choosing `v` needs the grant sign-in first (the line under the editor). */
export function needsGrant(v: NoteVisibility | null, c: { friends: FriendsAccess; private: FriendsAccess }): boolean {
  return (v === "friends" && c.friends === "reauth") || (v === "private" && c.private === "reauth");
}

const LABELS: Record<NoteVisibility, string> = { public: "Public", friends: "Friends", private: "Private" };

// The homes on offer plus the note's current one.
function useShownOptions(value: NoteVisibility): NoteVisibility[] {
  const { options } = useNoteOptions();
  const shown = options.includes(value) ? options : [...options, value];
  return (["public", "friends", "private"] as const).filter((v) => shown.includes(v));
}

// A press that doesn't move focus: the note keeps it, and the keyboard stays.
const keepFocusProps = {
  onPointerDown: (e: React.PointerEvent) => e.preventDefault(),
  onMouseDown: (e: React.MouseEvent) => e.preventDefault(),
};

/**
 * "Public  Friends  Private": the Settings Notes row's selector (the chosen
 * word bright and bold, the others muted), sized for a label row. Only the
 * homes this session may offer (useNoteOptions), plus the note's current
 * one. Each word is a 44px tap target; `className` can take back its slack
 * (-my-3) so the row is no taller than its text. `keepFocus`: a tap leaves
 * focus (and the on-screen keyboard) where it is, in the note.
 */
export function NoteVisibilityPicker({
  value,
  onChange,
  disabled,
  keepFocus,
  className = "",
}: {
  value: NoteVisibility;
  onChange: (v: NoteVisibility) => void;
  disabled?: boolean;
  keepFocus?: boolean;
  className?: string;
}) {
  const shown = useShownOptions(value);
  return (
    <div
      role="radiogroup"
      aria-label="Who can read this note"
      className={`flex shrink-0 items-center ${className}`}
    >
      {shown.map((v) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={value === v}
          onClick={() => onChange(v)}
          {...(keepFocus ? keepFocusProps : {})}
          disabled={disabled}
          className={`min-h-11 px-2 text-sm transition-colors disabled:opacity-50 ${
            value === v ? "font-semibold text-white" : "text-gray-500 hover:text-gray-200"
          }`}
        >
          {LABELS[v]}
        </button>
      ))}
    </div>
  );
}

// The menu's width and its gap from the button (CSS px).
const MENU_W = 160;
const MENU_GAP = 4;
const MENU_EDGE = 8;

/**
 * The same choice as a compact button ("Public ⌄", the Date row's grey and
 * chevron) opening a small menu (the profile menu's look: the hold menu's
 * rows, a tick on the current one). Neither the button nor a row takes
 * focus, so the note keeps it and the on-screen keyboard stays. The menu is
 * fixed to the screen under the button, or above it when the visible area
 * (above the keyboard) has no room below; a pick, Escape, a press outside
 * or a scroll closes it. The button's 44px target overhangs its line
 * (-my-2.5) so the line stays short.
 */
export function NoteVisibilityMenu({
  value,
  onChange,
  disabled,
}: {
  value: NoteVisibility;
  onChange: (v: NoteVisibility) => void;
  disabled?: boolean;
}) {
  const shown = useShownOptions(value);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    const place = () => {
      const r = button.current?.getBoundingClientRect();
      if (!r) return;
      const h = menu.current?.offsetHeight ?? 0;
      const vv = window.visualViewport;
      const top0 = vv ? vv.offsetTop : 0;
      const bottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
      const below = r.bottom + MENU_GAP;
      const top = below + h <= bottom - MENU_EDGE ? below : Math.max(top0 + MENU_EDGE, r.top - MENU_GAP - h);
      const left = Math.max(MENU_EDGE, Math.min(r.right - MENU_W, window.innerWidth - MENU_W - MENU_EDGE));
      setPos({ left, top });
    };
    place();
    window.visualViewport?.addEventListener("resize", place);
    window.addEventListener("resize", place);
    return () => {
      window.visualViewport?.removeEventListener("resize", place);
      window.removeEventListener("resize", place);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    // Before the sheet's own Escape (on window), which then stays open.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      setOpen(false);
    };
    const onScroll = (e: Event) => {
      if (!menu.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open]);

  return (
    <div ref={wrap} data-note-vis className="flex justify-end">
      <button
        ref={button}
        type="button"
        aria-label={`Who can read this note: ${LABELS[value]}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((o) => !o)}
        {...keepFocusProps}
        disabled={disabled}
        className="-my-2.5 -mr-2 flex min-h-11 items-center gap-1 px-2 text-sm text-gray-400 transition-colors hover:text-gray-200 disabled:opacity-50"
      >
        {LABELS[value]}
        <ChevronDownIcon className={`h-4 w-4 shrink-0 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div
          ref={menu}
          id={menuId}
          role="menu"
          aria-label="Who can read this note"
          // Not the start of a sheet drag.
          onPointerDown={(e) => e.stopPropagation()}
          className="fixed z-[110] rounded-xl bg-sheet py-1 shadow-lg ring-1 ring-white/10"
          style={{ width: MENU_W, left: pos?.left ?? -9999, top: pos?.top ?? -9999 }}
        >
          {shown.map((v) => (
            <button
              key={v}
              type="button"
              role="menuitemradio"
              aria-checked={value === v}
              {...keepFocusProps}
              onClick={() => {
                onChange(v);
                setOpen(false);
              }}
              className={`${holdMenuRow} justify-between [@media(hover:hover)]:hover:bg-white/[0.08]`}
            >
              {LABELS[v]}
              {value === v && <MenuCheckIcon className="h-4 w-4 shrink-0" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Sends the browser through the sign-in that grants friends-only and
 * private notes (/api/auth/upgrade, for=grant: a token from the spaces
 * client, which reaches both spaces), coming back to this page. A real form
 * post, so the browser follows it to the consent screen.
 */
export function startFriendsGrant(): void {
  const form = document.createElement("form");
  form.method = "POST";
  form.action = "/api/auth/upgrade";
  for (const [k, v] of [
    ["for", "grant"],
    ["next", `${window.location.pathname}${window.location.search}`],
  ]) {
    const input = document.createElement("input");
    input.type = "hidden";
    input.name = k;
    input.value = v;
    form.appendChild(input);
  }
  document.body.appendChild(form);
  form.submit();
}

/**
 * Under a note editor when Friends or Private is picked but this sign-in
 * can't keep such notes yet: one line and the sign-in, at the point of use
 * only. Saving without it is refused (never another home instead).
 */
export function NoteGrantLine({
  visibility,
  onBeforeSignIn,
}: {
  visibility: NoteVisibility | null;
  // Runs just before the page leaves for the sign-in (the log sheet saves
  // its draft and marks where to reopen).
  onBeforeSignIn?: () => void;
}) {
  const options = useNoteOptions();
  if (!needsGrant(visibility, options)) return null;
  return (
    <p className="flex items-center justify-between gap-3 text-xs text-gray-500">
      <span>{visibility === "private" ? "Private notes need a new sign-in." : "Friends-only notes need a new sign-in."}</span>
      <button
        type="button"
        onClick={() => {
          onBeforeSignIn?.();
          startFriendsGrant();
        }}
        className="-mr-2 min-h-11 shrink-0 px-2 text-sm font-medium text-gray-300 transition-colors hover:text-white"
      >
        Sign in
      </button>
    </p>
  );
}
