"use client";

import { useEffect, useState } from "react";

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

/**
 * "Public  Friends  Private": the Settings Notes row's selector (the chosen
 * word bright and bold, the others muted), sized for a label row. Only the
 * homes this session may offer (useNoteOptions), plus the note's current
 * one. Each word is a 44px tap target; `className` can take back its slack
 * (-my-3) so the row is no taller than its text.
 */
export function NoteVisibilityPicker({
  value,
  onChange,
  disabled,
  className = "",
}: {
  value: NoteVisibility;
  onChange: (v: NoteVisibility) => void;
  disabled?: boolean;
  className?: string;
}) {
  const { options } = useNoteOptions();
  const shown = options.includes(value) ? options : [...options, value];
  return (
    <div
      role="radiogroup"
      aria-label="Who can read this note"
      className={`flex shrink-0 items-center ${className}`}
    >
      {(["public", "friends", "private"] as const)
        .filter((v) => shown.includes(v))
        .map((v) => (
          <button
            key={v}
            type="button"
            role="radio"
            aria-checked={value === v}
            onClick={() => onChange(v)}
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
