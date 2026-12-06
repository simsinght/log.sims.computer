"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import SpacesSection from "@/components/SpacesSection";
import { aboutDuration } from "@/lib/atproto/writeBudget";

interface Summary {
  eventsFound: number;
  alreadyPresent: number;
  toImport: number;
  // Shows and movies together.
  works: number;
  watchlistToImport: number;
  // How long the import takes against the account's write limits.
  estimate?: string | null;
  // The titles split (works = shows + movies). With `shows` present the
  // counts line names shows (and movies) instead of titles.
  shows?: number;
  movies?: number;
  // What a TV-only import left out of the export: "N movie plays skipped."
  moviesSkipped?: { plays: number; titles: number; watchlist: number } | null;
}

interface Progress {
  subPhase: "listItems" | "watches" | "watchlist" | "done";
  listItemsDone: number;
  listItemsTotal: number;
  watchesWritten: number;
  watchesTotal: number;
  watchlistWritten: number;
  watchlistTotal: number;
  rateLimitedUntil: number | null;
  // What the import waits on: the hourly or daily write limit, or a refusal.
  pausedReason?: "hour" | "day" | "server" | null;
}

interface Result {
  watchesWritten: number;
  watchlistWritten: number;
  watchesSkipped: number;
  failures: number;
}

interface Status {
  phase: "idle" | "parsing" | "queued" | "importing" | "done" | "error" | "interrupted";
  // phase "interrupted": tvlog restarted mid-import; plays written of total.
  interrupted?: { written: number; total: number } | null;
  // While queued: guest imports ahead of this one (0 = next).
  queuePosition?: number | null;
  summary: Summary | null;
  progress: Progress | null;
  result: Result | null;
  error: string | null;
}

// House style (History, show pages): small grey caps headings, sections
// separated by space and a hairline, plain text controls.
const headingClass =
  "text-sm font-semibold uppercase tracking-wide text-gray-500";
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
  const parts = [count(s.toImport, "play")];
  if (typeof s.shows === "number") {
    parts.push(count(s.shows, "show"));
    if (s.movies) parts.push(count(s.movies, "movie"));
  } else {
    // `works` counts shows and movies alike.
    parts.push(count(s.works, "title"));
  }
  if (s.watchlistToImport > 0) parts.push(`${fmt(s.watchlistToImport)} watchlist`);
  if (s.alreadyPresent > 0) parts.push(`${fmt(s.alreadyPresent)} already imported`);
  return parts.join(" · ");
}

function phaseLabel(p: Progress): string {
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
  return 1;
}

function doneLine(r: Result): string {
  if (r.watchesWritten === 0 && r.watchlistWritten === 0) return "Nothing new to import.";
  const parts = [];
  if (r.watchesWritten > 0) parts.push(count(r.watchesWritten, "play"));
  if (r.watchlistWritten > 0)
    parts.push(count(r.watchlistWritten, "watchlist item"));
  return `Imported ${parts.join(" and ")}.`;
}

export interface NotesSetting {
  visibility: "public" | "private";
  // Whether the PDS answered the unauthenticated spaces check. "unknown"
  // still offers Private: the consent screen and the authenticated probe
  // decide, and the result line says how it went.
  support: "supported" | "unsupported" | "unknown";
  // False when the account's settings record couldn't be read just now.
  verified: boolean;
}

// Starts the re-authorization that grants tvlog the private space
// (/api/auth/upgrade answers with a redirect to the PDS). A real form post,
// so the browser follows it to the consent screen.
function startUpgrade() {
  const form = document.createElement("form");
  form.method = "POST";
  form.action = "/api/auth/upgrade";
  document.body.appendChild(form);
  form.submit();
}

/**
 * The Notes default: public (inside each log) or private (only the text, in
 * a private space on the user's PDS). No picker when logging; this is it.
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

  async function choose(next: "public" | "private") {
    if (next === visibility || busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/settings/notes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ visibility: next }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        reauth?: boolean;
        noteVisibility?: "public" | "private";
        message?: string;
        error?: string;
      };
      if (data.reauth) {
        // Off to the PDS to grant access; comes back to /settings?notes=…
        startUpgrade();
        return;
      }
      if (!res.ok) {
        setMessage(data.error ?? "Couldn't save. Try again in a moment.");
      } else {
        if (data.noteVisibility) setVisibility(data.noteVisibility);
        setMessage(data.message ?? null);
        router.refresh();
      }
    } catch {
      setMessage("Couldn't save. Check your connection and try again.");
    }
    setBusy(false);
  }

  const option = (value: "public" | "private", label: string) => (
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

function AccountSection({
  handle,
  did,
  publicDiary,
  notesPrivate,
}: {
  handle: string;
  did: string;
  publicDiary: boolean;
  notesPrivate: boolean;
}) {
  const [signingOut, setSigningOut] = useState(false);
  async function onSignOut() {
    setSigningOut(true);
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
      <p className="mt-3 text-sm text-gray-500">
        {publicDiary
          ? notesPrivate
            ? "Your diary is public. Notes are private."
            : "Your diary is public."
          : "Your diary is private."}
      </p>
    </section>
  );
}

// GET /api/import/movies: movie records an earlier import left in the account.
interface MovieCounts {
  logs: number;
  shelfItems: number;
  watchlistItems: number;
  lists: number;
}

// What "Remove N movies" counts: the lists go with their items.
function movieTotal(c: MovieCounts | null | undefined): number {
  return c ? c.logs + c.shelfItems + c.watchlistItems : 0;
}

/**
 * "Remove N movies": a plain text action with a two-tap confirm, like
 * "Delete log" in the edit sheet. Reads its count from GET
 * /api/import/movies when it mounts, which is on page load and again when an
 * import finishes (the Import section hides it while one runs), and after
 * every removal.
 */
function RemoveMovies() {
  const router = useRouter();
  const [counts, setCounts] = useState<MovieCounts | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [removed, setRemoved] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/import/movies");
      if (res.ok) setCounts((await res.json()) as MovieCounts);
    } catch {
      /* the action just stays hidden */
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!confirming) return;
    const timer = window.setTimeout(() => setConfirming(false), 4000);
    return () => window.clearTimeout(timer);
  }, [confirming]);

  async function onClick() {
    if (!confirming) {
      setConfirming(true);
      return;
    }
    setConfirming(false);
    setBusy(true);
    setError(null);
    setRemoved(null);
    try {
      const res = await fetch("/api/import/movies/remove", { method: "POST" });
      // 200 {removed, remaining}; 429/503 {error, removed, remaining} when it
      // stopped part way; 409 {error} while an import runs.
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        removed?: MovieCounts;
        remaining?: MovieCounts;
      };
      const gone = movieTotal(data.removed);
      if (data.remaining) setCounts(data.remaining);
      if (res.ok) {
        setRemoved(gone);
      } else if (data.removed && data.remaining) {
        const reason = data.error ?? "Try again in a moment.";
        setError(
          `Removed ${count(gone, "movie")}. ${fmt(movieTotal(data.remaining))} left: ${reason}`,
        );
      } else {
        setError(data.error ?? `Couldn't remove movies (HTTP ${res.status}).`);
      }
      if (gone > 0) router.refresh();
    } catch {
      setError("Couldn't remove movies. Check your connection and try again.");
    } finally {
      setBusy(false);
      void load();
    }
  }

  const total = movieTotal(counts);
  const showButton = total > 0 || busy;
  return (
    <>
      {removed !== null && (
        <p role="status" className="mt-3 text-sm text-gray-400">
          Removed {count(removed, "movie")}.
        </p>
      )}
      {showButton && (
        // A 44px row like the Notes toggle, its slack below taken back so
        // the next line sits as close as after plain text.
        <div className="-mb-3 mt-1">
          <button
            onClick={() => void onClick()}
            disabled={busy}
            className={`${textButtonClass} ${confirming ? "!text-red-300" : ""}`}
          >
            {busy
              ? "Removing…"
              : confirming
                ? "Tap again to remove"
                : `Remove ${count(total, "movie")}`}
          </button>
        </div>
      )}
      {error && <p className={`mt-3 ${errorClass}`}>{error}</p>}
    </>
  );
}

function ImportSection({ sampleEnabled }: { sampleEnabled: boolean }) {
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
        data.phase === "interrupted"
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
      let data: { error?: string; started?: boolean };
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
      if (!res.ok || !data.started) {
        setError(data.error ?? "Import failed to start.");
        return;
      }
      setStartedHere(true);
      startPolling();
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

  function onLoadSample() {
    void submit({
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sample: true }),
    });
  }

  const phase = status?.phase;
  const summary = status?.summary ?? null;
  const queued = phase === "queued";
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

      {!running && (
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
              {fmt(status.interrupted.total)} when tvlog restarted. {RESUME_HINT}
            </p>
          )}
          {phase === "error" && (
            <p role="status" className={`mt-3 ${errorClass}`}>
              Import stopped: {status?.error ?? "unknown error"}. {RESUME_HINT}
            </p>
          )}
          {!uploading && <RemoveMovies />}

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
}: {
  handle: string;
  did: string;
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
        notesPrivate={notes?.visibility === "private"}
      />
      {publicDiary && notes && (
        <NotesSection initial={notes} initialMessage={notesMessage} />
      )}
      {spacesCapable !== false && <SpacesSection />}
      <ImportSection sampleEnabled={sampleImportEnabled} />
    </div>
  );
}
