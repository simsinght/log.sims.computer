"use client";


import { draftStore } from "@/lib/client/draftAccount";
import { clearAllDrafts } from "@/lib/logDraft";
import Link from "next/link";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import SpacesSection from "@/components/SpacesSection";
import { forgetNoteChoice } from "@/components/NoteVisibility";
import { ChevronRightIcon } from "@/components/ui/icons/ChevronRightIcon";
import { apiFetch, readJson } from "@/lib/client/apiFetch";
import SettingsImport from "@/components/SettingsImport";
import {
  destructiveTextButtonClass,
  errorClass,
  headingClass,
  sectionClass,
} from "@/components/settingsStyles";

export interface NotesSetting {
  visibility: "public" | "friends" | "private";
  // Whether the PDS answered the unauthenticated spaces check. "unknown"
  // still offers Private: the consent screen and the authenticated probe
  // decide, and the result line says how it went.
  support: "supported" | "unsupported" | "unknown";
  // False when the account's settings record couldn't be read just now.
  verified: boolean;
}

// Starts the re-authorization that grants tvlog the private space, or the
// friends space (/api/auth/upgrade answers with a redirect to the PDS). A
// real form post, so the browser follows it to the consent screen.
function startUpgrade(purpose: "private" | "friends") {
  const form = document.createElement("form");
  form.method = "POST";
  form.action = "/api/auth/upgrade";
  const input = document.createElement("input");
  input.type = "hidden";
  input.name = "for";
  input.value = purpose;
  form.appendChild(input);
  document.body.appendChild(form);
  form.submit();
}

/**
 * The Notes default: public (inside each log), friends (only the text, in a
 * space on the user's PDS that their tvlog friends, people they follow who
 * follow them back, can read) or private (only the text, in a private space
 * on the user's PDS). Once private notes are on with this
 * sign-in, each note also offers Public / Private where it is written
 * (NoteVisibility), starting from this default.
 * What else changes (logs and earlier notes stay public) is said in the
 * result line right after switching, not up front.
 */
function NotesSection({
  initial,
  initialMessage,
}: {
  initial: NotesSetting;
  initialMessage: string | null;
}) {
  const router = useRouter();
  const [visibility, setVisibility] = useState(initial.visibility);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(
    initialMessage ??
      (initial.verified ? null : "Couldn't read your setting just now."),
  );

  async function choose(next: "public" | "friends" | "private") {
    if (next === visibility || busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const res = await apiFetch("/api/settings/notes", {
        method: "POST",
        json: { visibility: next },
      });
      const data = await readJson<{
        reauth: boolean | "friends";
        noteVisibility: "public" | "friends" | "private";
        message: string;
      }>(res);
      if (data.reauth) {
        // Off to the PDS to grant access; comes back to /settings?notes=…
        startUpgrade(data.reauth === "friends" ? "friends" : "private");
        return;
      }
      if (!res.ok) {
        setMessage(data.error ?? "Couldn't save. Try again in a moment.");
      } else {
        if (data.noteVisibility) setVisibility(data.noteVisibility);
        // The note editors' default (and whether they offer the choice).
        forgetNoteChoice();
        setMessage(data.message ?? null);
        router.refresh();
      }
    } catch {
      setMessage("Couldn't save. Check your connection and try again.");
    }
    setBusy(false);
  }

  const option = (value: "public" | "friends" | "private", label: string) => (
    <button
      type="button"
      role="radio"
      aria-checked={visibility === value}
      onClick={() => choose(value)}
      disabled={busy}
      className={`min-h-11 px-2 text-sm transition-colors disabled:opacity-50 ${
        visibility === value
          ? "font-semibold text-white"
          : "text-gray-500 hover:text-gray-200"
      }`}
    >
      {label}
    </button>
  );

  return (
    <section className={sectionClass}>
      <h2 id="notes-setting-label" className={headingClass}>
        Notes
      </h2>
      {/* The 44px row's slack below the text, taken back so the section
          ends as tightly as the others. */}
      <div className="-mb-3 mt-1 flex items-center justify-between gap-4">
        <p className="text-sm text-gray-400">Default for new notes.</p>
        <div
          role="radiogroup"
          aria-labelledby="notes-setting-label"
          className="-mr-2 flex shrink-0 items-center"
        >
          {option("public", "Public")}
          {option("friends", "Friends")}
          {option("private", "Private")}
        </div>
      </div>
      {message && (
        <p role="status" className="mt-3 text-sm text-gray-300">
          {message}
        </p>
      )}
    </section>
  );
}

/**
 * The tvlog display name (at.stim.tv.settings#displayName): shown wherever
 * tvlog names this account, in place of the Bluesky name (the placeholder).
 * Saved on blur or Enter; empty clears it. A quiet "Saved" beside the label.
 */
function DisplayNameField({
  initial,
  placeholder,
}: {
  initial: string | null;
  placeholder: string;
}) {
  const router = useRouter();
  const [value, setValue] = useState(initial ?? "");
  const saved = useRef(initial ?? "");
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);

  async function save() {
    const next = value.trim();
    if (busy.current) return;
    if (next === saved.current) {
      setValue(next);
      return;
    }
    busy.current = true;
    setState("saving");
    setError(null);
    try {
      const res = await apiFetch("/api/settings/display-name", {
        method: "PUT",
        json: { displayName: next || null },
      });
      const data = await readJson<{ displayName: string | null }>(res);
      if (!res.ok) {
        setState("error");
        setError(data.error ?? "Couldn't save. Try again in a moment.");
        return;
      }
      saved.current = data.displayName ?? "";
      setValue(saved.current);
      setState("saved");
      router.refresh();
    } catch {
      setState("error");
      setError("Couldn't save. Check your connection and try again.");
    } finally {
      busy.current = false;
    }
  }

  return (
    <form
      className="mt-4"
      onSubmit={(e) => {
        e.preventDefault();
        (e.currentTarget.elements.namedItem("displayName") as HTMLInputElement | null)?.blur();
      }}
    >
      <div className="flex items-baseline justify-between gap-4">
        <label htmlFor="display-name" className="text-sm text-gray-400">
          Display name
        </label>
        <span role="status" className="text-sm text-gray-500">
          {state === "saving" ? "Saving…" : state === "saved" ? "Saved" : ""}
        </span>
      </div>
      <input
        id="display-name"
        name="displayName"
        type="text"
        enterKeyHint="done"
        autoComplete="nickname"
        autoCorrect="off"
        spellCheck={false}
        maxLength={200}
        value={value}
        placeholder={placeholder}
        onChange={(e) => {
          setValue(e.target.value);
          if (state !== "saving") setState("idle");
        }}
        onBlur={() => void save()}
        readOnly={state === "saving"}
        className="mt-1 w-full rounded-xl border border-gray-800 bg-surface px-4 py-3 text-base text-foreground placeholder-gray-600 outline-none transition-colors read-only:opacity-60 focus:border-gray-600"
      />
      {error && <p className={`mt-2 ${errorClass}`}>{error}</p>}
    </form>
  );
}

function AccountSection({
  handle,
  publicDiary,
  displayName,
  blueskyName,
}: {
  handle: string;
  publicDiary: boolean;
  displayName: string | null;
  blueskyName: string | null;
}) {
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  async function onSignOut() {
    setSigningOut(true);
    setSignOutError(null);
    try {
      const res = await fetch("/api/auth/logout", { method: "POST" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch {
      // Still signed in (offline, or the server never answered): keep the
      // drafts and say so.
      setSignOutError("Couldn't sign out. Check your connection and try again.");
      setSigningOut(false);
      return;
    }
    // Log sheet drafts are this device's copy of unsent writing: signing out
    // removes them (@/lib/logDraft), once it has happened.
    const store = draftStore();
    if (store) clearAllDrafts(store);
    window.location.href = "/";
  }
  return (
    <section className={sectionClass}>
      <h2 className={headingClass}>Account</h2>
      <div className="mt-1 flex items-center justify-between gap-4">
        <p className="min-w-0 truncate text-sm font-medium">{handle}</p>
        <button
          onClick={onSignOut}
          disabled={signingOut}
          className={`${destructiveTextButtonClass} -mr-2 shrink-0 px-2`}
        >
          {signingOut ? "Signing out…" : "Sign out"}
        </button>
      </div>
      {signOutError && <p className={`mt-2 ${errorClass}`}>{signOutError}</p>}
      <DisplayNameField initial={displayName} placeholder={blueskyName || handle} />
      {/* A public diary says nothing here: the Notes section below covers
          what is public. A whole diary in a space has no Notes section. */}
      {!publicDiary && <p className="mt-3 text-sm text-gray-500">Your diary is private.</p>}
    </section>
  );
}

// A row into Find friends (/settings/friends).
function FriendsSection() {
  return (
    <section className={sectionClass}>
      <Link
        href="/settings/friends"
        prefetch={false}
        className="-my-3 flex min-h-11 items-center justify-between text-sm font-medium text-gray-200 transition-colors hover:text-white"
      >
        Find friends
        <ChevronRightIcon className="h-4 w-4 text-gray-500" />
      </Link>
    </section>
  );
}


export default function SettingsClient({
  handle,
  did,
  sampleImportEnabled,
  spacesCapable,
  publicDiary,
  notes,
  notesMessage,
  displayName,
  blueskyName,
}: {
  handle: string;
  did: string;
  // The tvlog display name (null: none set) and the Bluesky one (the
  // field's placeholder; the handle when there is none).
  displayName: string | null;
  blueskyName: string | null;
  sampleImportEnabled: boolean;
  // Tri-state from the session: false = known non-capable (bsky.social), render
  // nothing and make no space calls; true/null = capable or not-yet-probed, let
  // the section resolve for itself.
  spacesCapable: boolean | null;
  // The diary lives in the public repo (not a whole diary in a space), so
  // anyone can read it.
  publicDiary: boolean;
  // The Notes row, or null when it isn't offered (see the settings page).
  notes: NotesSetting | null;
  notesMessage: string | null;
}) {
  return (
    <div className="mt-6 divide-y divide-gray-900">
      <AccountSection
        handle={handle}
        publicDiary={publicDiary}
        displayName={displayName}
        blueskyName={blueskyName}
      />
      <FriendsSection />
      {publicDiary && notes && (
        <NotesSection initial={notes} initialMessage={notesMessage} />
      )}
      {spacesCapable !== false && <SpacesSection />}
      <SettingsImport sampleEnabled={sampleImportEnabled} did={did} />
    </div>
  );
}
