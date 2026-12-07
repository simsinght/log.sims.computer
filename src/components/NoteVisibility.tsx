"use client";

import { useEffect, useState } from "react";

export type NoteVisibility = "public" | "private";

// What GET /api/log/note said: whether this session can keep a note in
// either home, and the Settings default for a new note.
interface NoteChoice {
  choice: boolean;
  default: NoteVisibility;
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
    .then((d: Partial<NoteChoice> | null): NoteChoice => ({
      choice: d?.choice === true,
      default: d?.default === "private" ? "private" : "public",
    }))
    .catch((): NoteChoice => ({ choice: false, default: "public" }));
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

/**
 * The default visibility for a new note when this session may choose per
 * note, or null when the editors show no choice (still loading, or this
 * session can't write private notes right now: notes then go where the
 * account's default says, as before).
 */
export function useNoteChoice(): NoteVisibility | null {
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
  return choice?.choice ? choice.default : null;
}

/**
 * "Public  Private": the Settings Notes row's two-word selector (the chosen
 * word bright and bold, the other muted), sized for a label row. Each word
 * is a 44px tap target; `className` can take back its slack (-my-3) so the
 * row is no taller than its text.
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
  const option = (v: NoteVisibility, label: string) => (
    <button
      type="button"
      role="radio"
      aria-checked={value === v}
      onClick={() => onChange(v)}
      disabled={disabled}
      className={`min-h-11 px-2 text-sm transition-colors disabled:opacity-50 ${
        value === v ? "font-semibold text-white" : "text-gray-500 hover:text-gray-200"
      }`}
    >
      {label}
    </button>
  );
  return (
    <div
      role="radiogroup"
      aria-label="Who can read this note"
      className={`flex shrink-0 items-center ${className}`}
    >
      {option("public", "Public")}
      {option("private", "Private")}
    </div>
  );
}
