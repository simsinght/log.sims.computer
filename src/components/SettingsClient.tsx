"use client";

import { draftStore } from "@/lib/client/draftAccount";
import { clearAllDrafts } from "@/lib/logDraft";
import { buildInfo } from "@/lib/config";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import SpacesSection from "@/components/SpacesSection";
import { forgetNoteChoice } from "@/components/NoteVisibility";
import { aboutDuration } from "@/lib/atproto/writeBudget";
import { ChevronRightIcon } from "@/components/ui/icons/ChevronRightIcon";
import { sectionHeading } from "@/components/ui/headings";
import { apiFetch, readJson } from "@/lib/client/apiFetch";

interface Summary {
  eventsFound: number;
  alreadyPresent: number;
  toImport: number;
  shows: number;
  watchlistToImport: number;
  // How long the import takes against the account's write limits.
  estimate?: string | null;
  // What the (TV-only) import left out of the export: "N movie plays skipped."
  moviesSkipped?: { plays: number; titles: number; watchlist: number; lists?: number } | null;
  // The export's custom lists (src/lib/import/importer.ts ListCounts).
  lists?: ListCounts | null;
  // The export's show and season ratings (src/lib/import/importer.ts RatingCounts).
  ratings?: RatingCounts | null;
  // What the confirmed import writes.
  scope?: ImportScope;
}

type ImportScope = "all" | "lists" | "ratings";

interface RatingCounts {
  shows: number;
  seasons: number;
  toCreate: number;
  showsToCreate: number;
  seasonsToCreate: number;
  existing: number;
  needSignIn: number;
  episodesSkipped: number;
  moviesSkipped: number;
  noTmdb: number;
  invalid: number;
}

interface ListCounts {
  found: number;
  withShows: number;
  toCreate: number;
  existing: number;
  showsToAdd: number;
  showsAlready: number;
  moviesOnly: number;
  movies: number;
  mappedToShow: number;
  other: number;
  private: number;
  overLimit: number;
  showsOverLimit: number;
}

interface Progress {
  subPhase: "listItems" | "watches" | "watchlist" | "lists" | "ratings" | "done";
  listItemsDone: number;
  listItemsTotal: number;
  watchesWritten: number;
  watchesTotal: number;
  watchlistWritten: number;
  watchlistTotal: number;
  listsWritten?: number;
  listsTotal?: number;
  ratingsWritten?: number;
  ratingsTotal?: number;
  rateLimitedUntil: number | null;
  // What the import waits on: the hourly or daily write limit, or a refusal.
  pausedReason?: "hour" | "day" | "server" | null;
}

interface Result {
  watchesWritten: number;
  watchlistWritten: number;
  watchesSkipped: number;
  listsCreated?: number;
  listShowsWritten?: number;
  ratingsWritten?: number;
  ratingsNeedSignIn?: number;
  failures: number;
  missingSubject?: number;
}

interface Status {
  // "ready": parsed and planned, waiting for the user's go (the preview).
  phase: "idle" | "parsing" | "ready" | "queued" | "importing" | "done" | "error" | "interrupted";
  // phase "interrupted": tvlog restarted mid-import; plays written of total.
  // signIn: the import is kept and continues once the account signs in again.
  interrupted?: { written: number; total: number; signIn?: boolean } | null;
  // While queued: guest imports ahead of this one (0 = next).
  queuePosition?: number | null;
  summary: Summary | null;
  progress: Progress | null;
  result: Result | null;
  error: string | null;
}

// House style (History, show pages): small grey caps headings, sections
// separated by space and a hairline, plain text controls.
const headingClass = sectionHeading;
const sectionClass = "py-6 first:pt-0";
// Plain text button, at least 44px tall.
const textButtonClass =
  "inline-flex min-h-11 items-center text-sm text-gray-400 transition-colors hover:text-white disabled:opacity-50";
// The one primary action of a section: a quiet white rectangle.
const primaryClass =
  "inline-flex min-h-11 items-center rounded-md bg-white px-5 text-sm font-semibold text-black transition-colors hover:bg-gray-200 disabled:cursor-not-allowed disabled:opacity-50";
const errorClass = "text-sm text-red-300";
// Said only where it matters: after a stop, never up front.
const RESUME_HINT = "Upload the same file again to continue; nothing is duplicated.";

// Poll every second while the import is moving; slower while it waits for
// the server's write limit or its turn in the queue.
const ACTIVE_POLL_MS = 1000;
const WAITING_POLL_MS = 15_000;

function fmt(n: number): string {
  return n.toLocaleString("en-US");
}

function count(n: number, one: string, many: string = `${one}s`): string {
  return `${fmt(n)} ${n === 1 ? one : many}`;
}

function isPaused(p: Progress | null | undefined): boolean {
  return Boolean(p?.rateLimitedUntil && p.rateLimitedUntil > Date.now());
}

function countsLine(s: Summary): string {
  // A re-upload: nothing in the history is new. Say that, not "0 plays · 600 shows".
  if (s.toImport === 0 && s.alreadyPresent > 0) {
    const all = `All ${count(s.alreadyPresent, "play")} already imported`;
    return s.watchlistToImport > 0 ? `${all} · ${fmt(s.watchlistToImport)} watchlist` : all;
  }
  const parts = [count(s.toImport, "play"), count(s.shows, "show")];
  if (s.watchlistToImport > 0) parts.push(`${fmt(s.watchlistToImport)} watchlist`);
  if (s.alreadyPresent > 0) parts.push(`${fmt(s.alreadyPresent)} already imported`);
  return parts.join(" · ");
}

// "3 lists · 39 shows": what the import adds to the account's lists.
function listsLine(l: ListCounts): string | null {
  if (l.withShows === 0) return null;
  if (l.toCreate === 0 && l.showsToAdd === 0) {
    return `${count(l.existing, "list")} already imported`;
  }
  const lists = l.toCreate + l.existing;
  const parts = [count(lists, "list"), count(l.showsToAdd, "show")];
  if (l.showsAlready > 0) parts.push(`${fmt(l.showsAlready)} already on them`);
  return parts.join(" · ");
}

// "12 shows · 30 seasons": the ratings the import adds.
function ratingsLine(r: RatingCounts): string | null {
  if (r.shows + r.seasons === 0) return null;
  if (r.showsToCreate + r.seasonsToCreate === 0) return `${count(r.existing, "rating")} already here`;
  const parts: string[] = [];
  if (r.showsToCreate > 0) parts.push(count(r.showsToCreate, "show"));
  if (r.seasonsToCreate > 0) parts.push(count(r.seasonsToCreate, "season"));
  if (r.existing > 0) parts.push(`${fmt(r.existing)} already here`);
  return parts.join(" · ");
}

// Everything in the export that isn't TV, said before anything is written.
function notTvLine(s: Summary): string | null {
  const m = s.moviesSkipped;
  const l = s.lists;
  const parts: string[] = [];
  if (m?.plays) parts.push(count(m.plays, "movie play"));
  if (m?.watchlist) parts.push(count(m.watchlist, "watchlist movie"));
  if (l?.movies) parts.push(`${count(l.movies, "movie")} on lists`);
  if (l?.other) parts.push(`${fmt(l.other)} other list ${l.other === 1 ? "entry" : "entries"}`);
  if (s.ratings?.moviesSkipped) parts.push(count(s.ratings.moviesSkipped, "movie rating"));
  if (parts.length === 0) return null;
  let line = `Not TV, left out: ${parts.join(", ")}.`;
  if (l?.moviesOnly) {
    line += ` ${count(l.moviesOnly, "list has", "lists have")} no show and won't be made.`;
  }
  return line;
}

function listNotes(l: ListCounts | null | undefined): string[] {
  if (!l) return [];
  const out: string[] = [];
  if (l.mappedToShow > 0) {
    out.push(`${count(l.mappedToShow, "season or episode", "seasons or episodes")} on lists added as the show.`);
  }
  if (l.private > 0) {
    out.push(`${count(l.private, "list is", "lists are")} private on Trakt; lists here are public.`);
  }
  if (l.overLimit + l.showsOverLimit > 0) {
    out.push("Some lists are past tvlog's limits and are left out.");
  }
  return out;
}

function ratingNotes(r: RatingCounts | null | undefined): string[] {
  if (!r) return [];
  const out: string[] = [];
  if (r.episodesSkipped > 0) out.push(`${count(r.episodesSkipped, "episode rating")} left out.`);
  if (r.needSignIn > 0) out.push("Your sign-in can’t save ratings yet. Sign in again: this upload waits here.");
  return out;
}

function hasRatingWork(s: Summary | null): boolean {
  return Boolean(s?.ratings && s.ratings.toCreate > 0);
}

// Ratings to import that this sign-in can't write (the rating grant came
// after it): the preview offers "Sign in again" first.
function needsRatingSignIn(s: Summary | null): boolean {
  return Boolean(s?.ratings && s.ratings.needSignIn > 0);
}

// The sign-in for this account, back to Settings' import (its waiting preview).
function signInAgainHref(did: string): string {
  return `/api/auth/login?handle=${encodeURIComponent(did)}&next=${encodeURIComponent("/settings")}`;
}

function hasListWork(s: Summary | null): boolean {
  const l = s?.lists;
  return Boolean(l && (l.toCreate > 0 || l.showsToAdd > 0));
}

function hasOtherWork(s: Summary | null): boolean {
  return Boolean(s && (s.toImport > 0 || s.watchlistToImport > 0));
}

function phaseLabel(p: Progress): string {
  if (p.subPhase === "lists" && !isPaused(p))
    return `Adding to lists ${fmt(p.listsWritten ?? 0)} of ${fmt(p.listsTotal ?? 0)}`;
  if (p.subPhase === "ratings" && !isPaused(p))
    return `Adding ratings ${fmt(p.ratingsWritten ?? 0)} of ${fmt(p.ratingsTotal ?? 0)}`;
  if (isPaused(p)) {
    const at = `${fmt(p.watchesWritten)} of ${fmt(p.watchesTotal)}`;
    const resumes = `Resumes in ${aboutDuration((p.rateLimitedUntil ?? 0) - Date.now())}.`;
    return p.pausedReason === "day"
      ? `Paused for today at ${at}. ${resumes}`
      : `Paused at ${at}. ${resumes}`;
  }
  if (p.subPhase === "listItems")
    return `Preparing ${fmt(p.listItemsDone)} of ${fmt(p.listItemsTotal)}`;
  if (p.subPhase === "watches")
    return `Importing ${fmt(p.watchesWritten)} of ${fmt(p.watchesTotal)}`;
  if (p.subPhase === "watchlist")
    return `Adding watchlist ${fmt(p.watchlistWritten)} of ${fmt(p.watchlistTotal)}`;
  return "Finishing…";
}

function progressFraction(p: Progress): number {
  const ratio = (done: number, total: number) =>
    total > 0 ? done / total : 0;
  if (p.subPhase === "listItems") return ratio(p.listItemsDone, p.listItemsTotal);
  if (p.subPhase === "watches") return ratio(p.watchesWritten, p.watchesTotal);
  if (p.subPhase === "watchlist")
    return ratio(p.watchlistWritten, p.watchlistTotal);
  if (p.subPhase === "lists") return ratio(p.listsWritten ?? 0, p.listsTotal ?? 0);
  if (p.subPhase === "ratings") return ratio(p.ratingsWritten ?? 0, p.ratingsTotal ?? 0);
  return 1;
}

function doneLine(r: Result): string {
  const listShows = r.listShowsWritten ?? 0;
  const listsMade = r.listsCreated ?? 0;
  const ratings = r.ratingsWritten ?? 0;
  if (r.watchesWritten === 0 && r.watchlistWritten === 0 && listShows === 0 && listsMade === 0 && ratings === 0)
    return r.failures + (r.missingSubject ?? 0) > 0
      ? `Nothing imported. ${fmt(r.failures + (r.missingSubject ?? 0))} couldn't be written.`
      : "Nothing new to import.";
  const parts = [];
  if (r.watchesWritten > 0) parts.push(count(r.watchesWritten, "play"));
  if (r.watchlistWritten > 0)
    parts.push(count(r.watchlistWritten, "watchlist item"));
  if (listsMade > 0 || listShows > 0)
    parts.push(listsMade > 0 ? `${count(listsMade, "list")} (${count(listShows, "show")})` : `${count(listShows, "show")} on lists`);
  if (ratings > 0) parts.push(count(ratings, "rating"));
  const missed = r.failures + (r.missingSubject ?? 0);
  return `Imported ${parts.join(", ")}.${missed > 0 ? ` ${fmt(missed)} couldn't be written.` : ""}`;
}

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
  did,
  publicDiary,
  displayName,
  blueskyName,
}: {
  handle: string;
  did: string;
  publicDiary: boolean;
  displayName: string | null;
  blueskyName: string | null;
}) {
  const [signingOut, setSigningOut] = useState(false);
  async function onSignOut() {
    setSigningOut(true);
    // Log sheet drafts are this device's copy of unsent writing: signing out
    // removes them (@/lib/logDraft).
    const store = draftStore();
    if (store) clearAllDrafts(store);
    await fetch("/api/auth/logout", { method: "POST" });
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
          className={`${textButtonClass} -mr-2 shrink-0 px-2`}
        >
          {signingOut ? "Signing out…" : "Sign out"}
        </button>
      </div>
      <p className="truncate font-mono text-xs text-gray-600">{did}</p>
      {/* Which build this is, for "is the new version running?" questions. */}
      <p className="font-mono text-xs text-gray-700">
        Build {buildInfo().commit} · {buildInfo().id}
      </p>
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

function ImportSection({ sampleEnabled, did }: { sampleEnabled: boolean; did: string }) {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Started from this page (not picked up on load): say it can be left.
  const [startedHere, setStartedHere] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Bumped by stopPolling so a poll already in flight doesn't reschedule.
  const pollGen = useRef(0);

  const stopPolling = useCallback(() => {
    pollGen.current++;
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  // One status read; answers how long to wait for the next, or null to stop.
  const poll = useCallback(async (): Promise<number | null> => {
    try {
      const res = await fetch("/api/import/status");
      if (!res.ok) return ACTIVE_POLL_MS;
      const data = (await res.json()) as Status;
      // "idle" right after a running import: tvlog restarted and left no
      // marker. Say where it stopped instead of dropping the import silently.
      setStatus((prev) => {
        const p = prev?.progress;
        const wasRunning =
          prev?.phase === "importing" || prev?.phase === "parsing" || prev?.phase === "queued";
        if (data.phase === "idle" && wasRunning && p && p.watchesTotal > 0)
          return {
            phase: "interrupted",
            interrupted: { written: p.watchesWritten, total: p.watchesTotal },
            summary: null,
            progress: null,
            result: null,
            error: null,
          };
        return data;
      });
      // Imported history (even a partial one that errored) changes every
      // page: drop the client router cache. Only reached while polling.
      if (data.phase === "done" || data.phase === "error") router.refresh();
      if (
        data.phase === "done" ||
        data.phase === "error" ||
        data.phase === "idle" ||
        data.phase === "interrupted" ||
        data.phase === "ready"
      )
        return null;
      if (data.phase === "queued") return WAITING_POLL_MS;
      if (isPaused(data.progress)) {
        // Wake about when the pause ends, at most WAITING_POLL_MS from now.
        const left = (data.progress?.rateLimitedUntil ?? 0) - Date.now() + 500;
        return Math.min(WAITING_POLL_MS, Math.max(ACTIVE_POLL_MS, left));
      }
      return ACTIVE_POLL_MS;
    } catch {
      return ACTIVE_POLL_MS; // transient; keep polling
    }
  }, [router]);

  const startPolling = useCallback(() => {
    stopPolling();
    const gen = pollGen.current;
    const tick = async () => {
      timerRef.current = null;
      const delay = await poll();
      if (gen !== pollGen.current || delay === null) return;
      timerRef.current = setTimeout(() => void tick(), delay);
    };
    void tick();
  }, [poll, stopPolling]);

  // A phone that comes back to the page (timers frozen in the background)
  // reads the status now rather than showing a stale pause until the next
  // slow poll.
  useEffect(() => {
    const wake = () => {
      if (document.visibilityState === "visible" && timerRef.current) startPolling();
    };
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("pageshow", wake);
    return () => {
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("pageshow", wake);
    };
  }, [startPolling]);

  // Resume view if an import is already running when the page loads.
  useEffect(() => {
    void (async () => {
      const res = await fetch("/api/import/status");
      if (!res.ok) return;
      const data = (await res.json()) as Status;
      if (
        data.phase === "parsing" ||
        data.phase === "queued" ||
        data.phase === "importing"
      ) {
        setStatus(data);
        startPolling();
      } else if (data.phase !== "idle") {
        // "ready": a preview left waiting; it shows again with its buttons.
        setStatus(data);
      }
    })();
    return stopPolling;
  }, [startPolling, stopPolling]);

  async function submit(init: RequestInit) {
    setError(null);
    setUploading(true);
    try {
      const res = await fetch("/api/import", { method: "POST", ...init });
      // An error page from the server or the CDN is not JSON: say which
      // status came back instead of blaming the connection.
      const text = await res.text();
      let data: { error?: string; ready?: boolean; summary?: Summary };
      try {
        data = JSON.parse(text) as typeof data;
      } catch {
        setError(`The server couldn't take the upload (HTTP ${res.status}). Try again in a moment.`);
        return;
      }
      if (res.status === 409) {
        setError(data.error ?? "An import is already running for this account.");
        startPolling();
        return;
      }
      if (!res.ok || !data.ready || !data.summary) {
        setError(data.error ?? "Import failed to start.");
        return;
      }
      // The preview: nothing is written until Import (or Lists only).
      setStatus({ phase: "ready", summary: data.summary, progress: null, result: null, error: null });
    } catch {
      setError("Upload failed. Check your connection and try again.");
    } finally {
      setUploading(false);
    }
  }

  async function onImport() {
    if (!file) return;
    // Upload an in-memory copy, not the picked file itself: some iOS/Safari
    // versions send a disk-backed File from a page with a service worker as
    // an EMPTY multipart body (WebKit bug 319985), which the server can only
    // report as an unreadable upload. Exports are small (well under 100 MB).
    let copy: File;
    try {
      copy = new File([await file.arrayBuffer()], file.name, {
        type: file.type || "application/zip",
      });
    } catch {
      setError("Couldn't read that file. Choose it again and retry.");
      return;
    }
    const body = new FormData();
    body.append("file", copy);
    void submit({ body });
  }

  async function start(scope: ImportScope) {
    setError(null);
    setUploading(true);
    try {
      const res = await apiFetch("/api/import/start", { method: "POST", json: { scope } });
      const data = await readJson<{ started: boolean }>(res);
      if (!res.ok || !data.started) {
        setError(data.error ?? "Import failed to start.");
        if (res.status === 409) setStatus(null);
        return;
      }
      setStartedHere(true);
      setFile(null);
      startPolling();
    } catch {
      setError("Couldn't start the import. Check your connection and try again.");
    } finally {
      setUploading(false);
    }
  }

  async function cancel() {
    setStatus(null);
    setError(null);
    await fetch("/api/import/start", { method: "DELETE" }).catch(() => {});
  }

  function onLoadSample() {
    void submit({
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sample: true }),
    });
  }

  const phase = status?.phase;
  const summary = status?.summary ?? null;
  const queued = phase === "queued";
  const ready = phase === "ready";
  const running = phase === "importing" || phase === "parsing" || queued;
  const skipped = summary?.moviesSkipped?.plays ?? 0;

  let phaseLine: string | null = null;
  if (queued) {
    const ahead = status?.queuePosition;
    phaseLine =
      typeof ahead === "number"
        ? ahead > 0
          ? `Queued. ${fmt(ahead)} ahead.`
          : "Queued. Yours is next."
        : "Queued.";
  } else if (running) {
    phaseLine = status?.progress ? phaseLabel(status.progress) : "Reading the export…";
  }

  return (
    <section className={sectionClass}>
      <h2 className={headingClass}>Import from Trakt</h2>

      {running && (
        <div className="mt-3">
          {summary && (
            <p className="text-sm tabular-nums text-gray-300">{countsLine(summary)}</p>
          )}
          {skipped > 0 && (
            <p className="text-sm text-gray-500">{count(skipped, "movie play")} skipped.</p>
          )}
          {summary?.estimate && (
            <p className="text-sm text-gray-500">{summary.estimate}</p>
          )}
          {!queued && status?.progress && (
            <div className="mt-4 h-1 w-full overflow-hidden bg-gray-800">
              <div
                className={`h-full transition-all ${
                  isPaused(status.progress) ? "bg-gray-500" : "bg-white"
                }`}
                style={{
                  width: `${Math.round(progressFraction(status.progress) * 100)}%`,
                }}
              />
            </div>
          )}
          <p
            role="status"
            className={`text-sm tabular-nums text-gray-400 ${
              !queued && status?.progress ? "mt-2" : summary ? "mt-3" : ""
            }`}
          >
            {phaseLine}
          </p>
          {startedHere && (
            <p className="text-sm text-gray-600">You can leave this page.</p>
          )}
        </div>
      )}

      {ready && summary && (
        <div className="mt-3" data-import-preview>
          {hasOtherWork(summary) || summary.alreadyPresent > 0 ? (
            <p className="text-sm tabular-nums text-gray-300">{countsLine(summary)}</p>
          ) : null}
          {summary.lists && listsLine(summary.lists) && (
            <p className="text-sm tabular-nums text-gray-300">Lists: {listsLine(summary.lists)}</p>
          )}
          {summary.ratings && ratingsLine(summary.ratings) && (
            <p className="text-sm tabular-nums text-gray-300">Ratings: {ratingsLine(summary.ratings)}</p>
          )}
          {notTvLine(summary) && <p className="mt-2 text-sm text-gray-400">{notTvLine(summary)}</p>}
          {[...listNotes(summary.lists), ...ratingNotes(summary.ratings)].map((n) => (
            <p key={n} className="text-sm text-gray-500">
              {n}
            </p>
          ))}
          {summary.estimate && hasOtherWork(summary) && (
            <p className="mt-2 text-sm text-gray-500">{summary.estimate}</p>
          )}
          <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1">
            {needsRatingSignIn(summary) ? (
              <>
                {/* Ratings to import but this sign-in can't write them: sign in
                    again first. The preview (and the uploaded export) waits on
                    the server; back here, it shows the ratings and one tap
                    imports them. Importing now would leave them out. */}
                <a href={signInAgainHref(did)} className={primaryClass} data-import-signin>
                  Sign in again
                </a>
                {(hasOtherWork(summary) || hasListWork(summary)) && (
                  <button onClick={() => void start("all")} disabled={uploading} className={textButtonClass}>
                    Import without ratings
                  </button>
                )}
              </>
            ) : hasOtherWork(summary) || hasListWork(summary) === hasRatingWork(summary) ? (
              <button onClick={() => void start("all")} disabled={uploading} className={primaryClass}>
                Import
              </button>
            ) : hasListWork(summary) ? (
              <button onClick={() => void start("lists")} disabled={uploading} className={primaryClass}>
                Import lists
              </button>
            ) : (
              // A plain import: with only ratings new, it writes only them
              // (executeImport skips phases the plan found nothing for).
              <button onClick={() => void start("all")} disabled={uploading} className={primaryClass}>
                Import ratings
              </button>
            )}
            {hasListWork(summary) && (hasOtherWork(summary) || hasRatingWork(summary)) && (
              <button onClick={() => void start("lists")} disabled={uploading} className={textButtonClass}>
                Lists only
              </button>
            )}
            <button onClick={() => void cancel()} disabled={uploading} className={textButtonClass}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {!running && !ready && (
        <>
          {phase === "done" && status?.result && (
            <div className="mt-3">
              <p role="status" className="text-sm text-emerald-400">
                {doneLine(status.result)}
              </p>
              {skipped > 0 && (
                <p className="text-sm text-gray-500">
                  {count(skipped, "movie play")} skipped.
                </p>
              )}
            </div>
          )}
          {phase === "interrupted" && status?.interrupted && (
            <p role="status" className={`mt-3 ${errorClass}`}>
              Stopped at {fmt(status.interrupted.written)} of{" "}
              {fmt(status.interrupted.total)}
              {status.interrupted.signIn ? ". Sign in again to continue." : ` when tvlog restarted. ${RESUME_HINT}`}
            </p>
          )}
          {phase === "error" && (
            <p role="status" className={`mt-3 ${errorClass}`}>
              Import stopped: {status?.error ?? "unknown error"}. {RESUME_HINT}
            </p>
          )}

          <p className={`${phase && phase !== "idle" ? "mt-5" : "mt-3"} text-sm text-gray-400`}>
            Upload the .zip from Trakt&nbsp;→ Settings&nbsp;→ Data.
          </p>
          <div className="mt-1 flex items-center justify-between gap-4">
            <label className={`${textButtonClass} min-w-0 cursor-pointer`}>
              <input
                type="file"
                accept=".zip,application/zip"
                className="hidden"
                onChange={(e) => {
                  setFile(e.target.files?.[0] ?? null);
                  setError(null);
                }}
              />
              {file ? (
                <>
                  <span className="min-w-0 truncate text-gray-200">{file.name}</span>
                  <span className="ml-2 shrink-0 text-gray-500">Change</span>
                </>
              ) : (
                <span className="text-gray-200 underline decoration-gray-600 underline-offset-4">
                  Choose file
                </span>
              )}
            </label>
            {file && (
              <button
                onClick={() => void onImport()}
                disabled={uploading}
                className={`${primaryClass} shrink-0`}
              >
                {uploading ? "Uploading…" : "Import"}
              </button>
            )}
          </div>
          {sampleEnabled && (
            <button
              onClick={onLoadSample}
              disabled={uploading}
              className={textButtonClass}
            >
              Load sample export
            </button>
          )}
        </>
      )}

      {error && <p className={`mt-2 ${errorClass}`}>{error}</p>}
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
        did={did}
        publicDiary={publicDiary}
        displayName={displayName}
        blueskyName={blueskyName}
      />
      <FriendsSection />
      {publicDiary && notes && (
        <NotesSection initial={notes} initialMessage={notesMessage} />
      )}
      {spacesCapable !== false && <SpacesSection />}
      <ImportSection sampleEnabled={sampleImportEnabled} did={did} />
    </div>
  );
}
