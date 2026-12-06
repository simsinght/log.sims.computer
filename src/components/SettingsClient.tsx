"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import SpacesSection from "@/components/SpacesSection";
import { aboutDuration } from "@/lib/atproto/writeBudget";

interface Summary {
  eventsFound: number;
  alreadyPresent: number;
  toImport: number;
  works: number;
  // Titles split (works = shows + movies); movies a TV-only import left out.
  shows?: number;
  moviesSkipped?: { plays: number; titles: number; watchlist: number };
  watchlistToImport: number;
  // How long the import takes against the account's write limits.
  estimate?: string | null;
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

function fmt(n: number): string {
  return n.toLocaleString("en-US");
}

function phaseLabel(p: Progress): string {
  if (p.rateLimitedUntil && p.rateLimitedUntil > Date.now()) {
    const resumes = `Resumes in ${aboutDuration(p.rateLimitedUntil - Date.now())}.`;
    const count = `${fmt(p.watchesWritten)} of ${fmt(p.watchesTotal)} imported.`;
    return p.pausedReason === "day"
      ? `Paused for today: your server limits writes per day. ${resumes} ${count}`
      : `Paused: your server limits writes. ${resumes} ${count}`;
  }
  if (p.subPhase === "listItems")
    return `Preparing shows… ${fmt(p.listItemsDone)}/${fmt(p.listItemsTotal)}`;
  if (p.subPhase === "watches")
    return `Importing… ${fmt(p.watchesWritten)}/${fmt(p.watchesTotal)}`;
  if (p.subPhase === "watchlist")
    return `Adding watchlist… ${fmt(p.watchlistWritten)}/${fmt(p.watchlistTotal)}`;
  return "Finishing up…";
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

export interface NotesSetting {
  visibility: "public" | "private";
  // Whether the PDS answered the unauthenticated spaces check: "unknown"
  // offers "Try private notes" and lets the consent screen decide.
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
 */
function NotesRow({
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
      (initial.verified
        ? null
        : "Couldn't read your current setting from your PDS just now."),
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
        setMessage(data.error ?? "Couldn't save the setting. Try again in a moment.");
      } else {
        if (data.noteVisibility) setVisibility(data.noteVisibility);
        setMessage(data.message ?? null);
        router.refresh();
      }
    } catch {
      setMessage("Couldn't save the setting. Check your connection and try again.");
    }
    setBusy(false);
  }

  const privateLabel =
    initial.support === "unknown" && visibility === "public"
      ? "Try private notes"
      : "Private (only you)";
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
    <div className="mt-4 border-t border-gray-800 pt-3">
      <div className="flex items-center justify-between gap-4">
        <span id="notes-setting-label" className="text-sm text-gray-500">
          Notes
        </span>
        <div
          role="radiogroup"
          aria-labelledby="notes-setting-label"
          className="-mr-2 flex items-center"
        >
          {option("public", "Public")}
          {option("private", privateLabel)}
        </div>
      </div>
      <p className="mt-1 text-xs text-gray-500">
        Your logs stay public. Private keeps the text of new notes in a space
        on your PDS that only you can read; notes already published stay
        public.
      </p>
      {message && (
        <p role="status" className="mt-2 text-xs text-gray-300">
          {message}
        </p>
      )}
    </div>
  );
}

function AccountSection({
  handle,
  did,
  publicDiary,
  notes,
  notesMessage,
}: {
  handle: string;
  did: string;
  publicDiary: boolean;
  notes: NotesSetting | null;
  notesMessage: string | null;
}) {
  const [signingOut, setSigningOut] = useState(false);
  async function onSignOut() {
    setSigningOut(true);
    await fetch("/api/auth/logout", { method: "POST" });
    window.location.href = "/";
  }
  return (
    <section className="rounded-lg border border-gray-800 bg-[#141414] p-5">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-gray-500">
        Account
      </h2>
      <dl className="mt-4 space-y-3 text-sm">
        <div className="flex items-baseline justify-between gap-4">
          <dt className="text-gray-500">Handle</dt>
          <dd className="font-medium">{handle}</dd>
        </div>
        <div className="flex items-baseline justify-between gap-4">
          <dt className="text-gray-500">DID</dt>
          <dd className="min-w-0 truncate font-mono text-xs text-gray-300">
            {did}
          </dd>
        </div>
      </dl>
      {publicDiary && (
        <p className="mt-4 text-xs text-gray-500">
          {notes?.visibility === "private"
            ? "Your diary is in your public repo: anyone can see what you logged and when. New notes are private."
            : "Your diary is in your public repo: anyone can see what you logged, when, and your notes."}
        </p>
      )}
      {publicDiary && notes && (
        <NotesRow initial={notes} initialMessage={notesMessage} />
      )}
      <button
        onClick={onSignOut}
        disabled={signingOut}
        className="mt-5 rounded-full border border-gray-700 px-4 py-2 text-sm font-medium text-gray-300 transition-colors hover:border-gray-500 hover:text-white disabled:opacity-50"
      >
        {signingOut ? "Signing out…" : "Sign out"}
      </button>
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

function moviesLabel(n: number): string {
  return `${fmt(n)} ${n === 1 ? "movie" : "movies"}`;
}

function ImportSection({ sampleEnabled }: { sampleEnabled: boolean }) {
  const router = useRouter();
  const [movieCounts, setMovieCounts] = useState<MovieCounts | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [removeMessage, setRemoveMessage] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopPolling = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  const poll = useCallback(async () => {
    try {
      const res = await fetch("/api/import/status");
      if (!res.ok) return;
      const data = (await res.json()) as Status;
      setStatus(data);
      if (
        data.phase === "done" ||
        data.phase === "error" ||
        data.phase === "idle" ||
        data.phase === "interrupted"
      )
        stopPolling();
      // Imported history (even a partial one that errored) changes every
      // page: drop the client router cache. Only reached while polling.
      if (data.phase === "done" || data.phase === "error") router.refresh();
    } catch {
      /* transient; keep polling */
    }
  }, [stopPolling, router]);

  const startPolling = useCallback(() => {
    stopPolling();
    void poll();
    pollRef.current = setInterval(poll, 1000);
  }, [poll, stopPolling]);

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

  const loadMovieCounts = useCallback(async () => {
    try {
      const res = await fetch("/api/import/movies");
      if (res.ok) setMovieCounts((await res.json()) as MovieCounts);
    } catch {
      /* the action just stays hidden */
    }
  }, []);

  useEffect(() => {
    void loadMovieCounts();
  }, [loadMovieCounts]);

  // Two taps, like Delete log in the log sheet: the first arms it for 4 s.
  useEffect(() => {
    if (!confirmRemove) return;
    const timer = window.setTimeout(() => setConfirmRemove(false), 4000);
    return () => window.clearTimeout(timer);
  }, [confirmRemove]);

  async function onRemoveMovies() {
    if (!confirmRemove) {
      setConfirmRemove(true);
      return;
    }
    setConfirmRemove(false);
    setRemoving(true);
    setRemoveMessage(null);
    try {
      const res = await fetch("/api/import/movies/remove", { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        removed?: MovieCounts;
        remaining?: MovieCounts;
      };
      const count = (c?: MovieCounts) => (c ? c.logs + c.shelfItems + c.watchlistItems : 0);
      const removed = count(data.removed);
      const left = count(data.remaining);
      if (res.ok) setRemoveMessage(`Removed ${moviesLabel(removed)}.`);
      else if (data.removed && (removed > 0 || left > 0))
        setRemoveMessage(
          `Removed ${moviesLabel(removed)}; ${fmt(left)} left. ${data.error ?? ""}`.trim(),
        );
      else setRemoveMessage(data.error ?? `Couldn't remove movies (HTTP ${res.status}).`);
      if (removed > 0) router.refresh();
    } catch {
      setRemoveMessage("Couldn't remove movies. Check your connection and try again.");
    } finally {
      setRemoving(false);
      void loadMovieCounts();
    }
  }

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

  const queued = status?.phase === "queued";
  const running =
    status?.phase === "importing" || status?.phase === "parsing" || queued;
  const done = status?.phase === "done";

  return (
    <section className="rounded-lg border border-gray-800 bg-[#141414] p-5">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-gray-500">
        Import from Trakt
      </h2>
      <p className="mt-3 text-sm text-gray-400">
        Upload your Trakt data export (the <code>.zip</code> you download from
        Trakt&nbsp;→ Settings&nbsp;→ Data). Your watch history and watchlist are
        written to your own PDS.
      </p>
      <p className="mt-2 text-sm text-gray-500">
        Large libraries take a while — the import keeps running in the background
        and is safe to re-upload. Already-imported history is skipped, so nothing
        is duplicated.
      </p>

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <label className="cursor-pointer rounded-full border border-gray-700 px-4 py-2 text-sm font-medium text-gray-300 transition-colors hover:border-gray-500 hover:text-white">
          <input
            type="file"
            accept=".zip,application/zip"
            className="hidden"
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              setError(null);
            }}
          />
          {file ? "Choose a different file" : "Choose export .zip"}
        </label>
        {file && (
          <span className="min-w-0 truncate text-sm text-gray-400">
            {file.name}
          </span>
        )}
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button
          onClick={onImport}
          disabled={!file || uploading || running}
          className="rounded-full bg-white px-5 py-2 text-sm font-semibold text-black transition-colors hover:bg-gray-200 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {uploading
            ? "Reading export…"
            : queued
              ? "Queued…"
              : running
                ? "Importing…"
                : "Import history"}
        </button>
        {sampleEnabled && (
          <button
            onClick={onLoadSample}
            disabled={uploading || running}
            className="rounded-full border border-gray-700 px-5 py-2 text-sm font-medium text-gray-300 transition-colors hover:border-gray-500 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
          >
            Load sample export
          </button>
        )}
      </div>

      {!!status?.summary?.moviesSkipped?.plays && (
        <p className="mt-3 text-sm text-gray-500">
          {fmt(status.summary.moviesSkipped.plays)} movie{" "}
          {status.summary.moviesSkipped.plays === 1 ? "play" : "plays"} skipped.
        </p>
      )}

      {!running &&
        movieCounts &&
        movieCounts.logs + movieCounts.shelfItems + movieCounts.watchlistItems > 0 && (
          <button
            type="button"
            onClick={onRemoveMovies}
            disabled={removing}
            className={`mt-2 -ml-3 flex min-h-[44px] items-center px-3 text-sm text-gray-400 transition-colors hover:text-gray-200 disabled:opacity-50 ${
              confirmRemove ? "!text-red-300" : ""
            }`}
          >
            {removing
              ? "Removing movies…"
              : confirmRemove
                ? "Tap again to remove"
                : `Remove ${moviesLabel(
                    movieCounts.logs + movieCounts.shelfItems + movieCounts.watchlistItems,
                  )}`}
          </button>
        )}
      {removeMessage && <p className="mt-1 text-sm text-gray-400">{removeMessage}</p>}

      {error && (
        <p className="mt-4 rounded-md border border-red-900/60 bg-red-950/40 px-3 py-2 text-sm text-red-300">
          {error}
        </p>
      )}

      {status?.phase === "interrupted" && status.interrupted && (
        <p className="mt-5 rounded-md border border-gray-800 bg-[#0f0f0f] p-4 text-sm text-gray-300">
          Import stopped at {fmt(status.interrupted.written)} of{" "}
          {fmt(status.interrupted.total)} when tvlog restarted. Upload the same
          file again to continue; nothing is duplicated.
        </p>
      )}

      {status?.summary && (
        <div className="mt-5 rounded-md border border-gray-800 bg-[#0f0f0f] p-4 text-sm">
          <p className="text-gray-300">
            Found <strong>{fmt(status.summary.eventsFound)}</strong> watch events
            across <strong>{fmt(status.summary.shows ?? status.summary.works)}</strong> shows ·{" "}
            <strong>{fmt(status.summary.alreadyPresent)}</strong> already imported
            · <strong>{fmt(status.summary.toImport)}</strong> to import
            {status.summary.watchlistToImport > 0 && (
              <>
                {" "}
                · <strong>{fmt(status.summary.watchlistToImport)}</strong>{" "}
                watchlist
              </>
            )}
            .
          </p>
          {status.summary.estimate && (
            <p className="mt-2 text-gray-400">{status.summary.estimate}</p>
          )}

          {queued && (
            <p className="mt-4 text-gray-400">
              Queued. Another import is running; yours starts when it
              finishes
              {typeof status.queuePosition === "number" &&
              status.queuePosition > 0
                ? ` (${fmt(status.queuePosition)} ahead of yours)`
                : ""}
              . You can leave this page.
            </p>
          )}

          {running && !queued && status.progress && (
            <div className="mt-4">
              <div className="h-2 w-full overflow-hidden rounded-full bg-gray-800">
                <div
                  className="h-full rounded-full bg-white transition-all"
                  style={{
                    width: `${Math.round(progressFraction(status.progress) * 100)}%`,
                  }}
                />
              </div>
              <p className="mt-2 text-gray-400">{phaseLabel(status.progress)}</p>
            </div>
          )}

          {done && status.result && (
            <div className="mt-4">
              <div className="h-2 w-full overflow-hidden rounded-full bg-gray-800">
                <div className="h-full w-full rounded-full bg-emerald-500" />
              </div>
              <p className="mt-2 font-medium text-emerald-400">
                Import complete — {fmt(status.result.watchesWritten)} watches
                {status.result.watchlistWritten > 0 &&
                  ` and ${fmt(status.result.watchlistWritten)} watchlist items`}{" "}
                added.
              </p>
              <p className="mt-1 text-gray-500">
                Safe to re-upload the same export any time — already-imported
                history is skipped.
              </p>
              <Link
                href="/"
                className="mt-3 inline-block text-sm text-gray-300 underline-offset-2 hover:underline"
              >
                Back to home
              </Link>
            </div>
          )}

          {status.phase === "error" && (
            <p className="mt-3 text-sm text-red-300">
              Import stopped: {status.error ?? "unknown error"}. Re-upload the
              same export to resume — nothing already written is duplicated.
            </p>
          )}
        </div>
      )}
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
    <div className="mt-8 space-y-6">
      <AccountSection
        handle={handle}
        did={did}
        publicDiary={publicDiary}
        notes={notes}
        notesMessage={notesMessage}
      />
      {spacesCapable !== false && <SpacesSection />}
      <ImportSection sampleEnabled={sampleImportEnabled} />
    </div>
  );
}
