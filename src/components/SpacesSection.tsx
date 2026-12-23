"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { sectionHeading } from "@/components/ui/headings";
import { apiFetch, readJson } from "@/lib/client/apiFetch";

interface SpaceMember {
  did: string;
  handle: string | null;
}

interface AppSpace {
  kind: "diary" | "watchlist";
  uri: string;
  ownerDid: string;
  multiWriter: boolean;
  members: SpaceMember[];
}

interface SpacesResponse {
  capable: boolean;
  // Set when the PDS supports spaces but the current token lacks the space
  // scope — the user needs to sign out and back in through the spaces client.
  needsReauth?: boolean;
  spaces: AppSpace[];
}

const SPACE_META: Record<AppSpace["kind"], { title: string; blurb: string }> = {
  diary: {
    title: "Diary",
    blurb: "People you add can read it.",
  },
  watchlist: {
    title: "Shared watchlist",
    blurb: "Everyone you add can add to it.",
  },
};

// Same plain controls as the rest of Settings.
const headingClass = sectionHeading;
const textButtonClass =
  "inline-flex min-h-11 items-center text-sm text-gray-400 transition-colors hover:text-white disabled:opacity-50";
const errorClass = "text-sm text-red-300";

function memberLabel(m: SpaceMember): string {
  return m.handle ? `@${m.handle}` : m.did;
}

function SpaceCard({
  space,
  onChanged,
}: {
  space: AppSpace;
  onChanged: () => void;
}) {
  const meta = SPACE_META[space.kind];
  const [identifier, setIdentifier] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingRemoval, setPendingRemoval] = useState<Set<string>>(new Set());

  async function post(bodyObj: Record<string, unknown>): Promise<boolean> {
    setError(null);
    const res = await apiFetch("/api/spaces", { method: "POST", json: bodyObj });
    if (!res.ok) {
      const data = await readJson(res);
      setError(data.error ?? "Something went wrong. Try again.");
      return false;
    }
    return true;
  }

  async function onAdd() {
    if (!identifier.trim() || busy) return;
    setBusy(true);
    const ok = await post({
      action: "addMember",
      space: space.uri,
      identifier: identifier.trim(),
    });
    setBusy(false);
    if (ok) {
      setIdentifier("");
      onChanged();
    }
  }

  async function onRemove(did: string) {
    setBusy(true);
    const ok = await post({ action: "removeMember", space: space.uri, did });
    setBusy(false);
    if (ok) {
      setPendingRemoval((prev) => new Set(prev).add(did));
      onChanged();
    }
  }

  return (
    <div>
      <h3 className="text-sm font-medium text-gray-200">{meta.title}</h3>
      <p className="text-sm text-gray-500">{meta.blurb}</p>

      {space.members.length > 0 && (
        <ul className="mt-1 divide-y divide-gray-900">
          {space.members.map((m) => {
            const removing = pendingRemoval.has(m.did);
            return (
              <li
                key={m.did}
                className="flex items-center justify-between gap-3 text-sm"
              >
                <span className="min-w-0 truncate">
                  <span className={m.handle ? "" : "font-mono text-xs text-gray-300"}>
                    {memberLabel(m)}
                  </span>
                  {removing && (
                    <span className="ml-2 text-xs text-gray-500">removing…</span>
                  )}
                </span>
                <button
                  onClick={() => onRemove(m.did)}
                  disabled={busy || removing}
                  className={`${textButtonClass} -mr-2 shrink-0 px-2`}
                >
                  Remove
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <div className="mt-2 flex items-center gap-2">
        <input
          value={identifier}
          onChange={(e) => setIdentifier(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void onAdd();
          }}
          placeholder="Handle or DID"
          aria-label={`Add to ${meta.title.toLowerCase()}`}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          className="min-h-11 min-w-0 flex-1 rounded-md bg-surface px-3 text-sm placeholder-gray-600 outline-none transition-colors focus:bg-raised"
        />
        <button
          onClick={() => void onAdd()}
          disabled={busy || !identifier.trim()}
          className={`${textButtonClass} -mr-2 shrink-0 px-2 text-gray-200`}
        >
          Add
        </button>
      </div>

      {error && <p className={`mt-1 ${errorClass}`}>{error}</p>}

      {pendingRemoval.size > 0 && (
        <p className="mt-1 text-sm text-gray-500">
          Removal can take up to 2 hours to apply fully.
        </p>
      )}
    </div>
  );
}

// Shared chrome so the heading is identical across the loading, error and
// ready states — absence of the section is reserved for accounts that are
// definitively not spaces-capable.
function SpacesShell({ children }: { children: React.ReactNode }) {
  return (
    <section className="py-6 first:pt-0">
      <h2 className={headingClass}>Spaces</h2>
      {children}
    </section>
  );
}

function SpacesSkeleton() {
  return (
    <SpacesShell>
      <div className="mt-3 animate-pulse space-y-3">
        <div className="h-3.5 w-3/4 rounded bg-raised" />
        <div className="h-3.5 w-1/2 rounded bg-raised" />
      </div>
    </SpacesShell>
  );
}

function SpacesError({
  message,
  onRetry,
  retrying,
}: {
  message: string | null;
  onRetry: () => void;
  retrying: boolean;
}) {
  return (
    <SpacesShell>
      <p className={`mt-3 ${errorClass}`}>
        {message ?? "Couldn't load your spaces."}
      </p>
      <button onClick={onRetry} disabled={retrying} className={textButtonClass}>
        {retrying ? "Retrying…" : "Retry"}
      </button>
    </SpacesShell>
  );
}

type LoadState =
  | { status: "loading" }
  | { status: "error"; message: string | null }
  | { status: "notCapable" }
  | { status: "needsReauth" }
  | { status: "ready"; spaces: AppSpace[] };

export default function SpacesSection() {
  const router = useRouter();
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [retrying, setRetrying] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [reauthError, setReauthError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/spaces");
      // A signed-out session (401) is the one failure that renders nothing:
      // there's no account to show spaces for and Retry can't recover it. Every
      // other non-OK response is a real error state, not absence.
      if (res.status === 401) {
        setState({ status: "notCapable" });
        return;
      }
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        setState({
          status: "error",
          message: typeof body?.error === "string" ? body.error : null,
        });
        return;
      }
      const body = (await res.json().catch(() => null)) as SpacesResponse | null;
      if (!body || typeof body.capable !== "boolean") {
        setState({ status: "error", message: null });
        return;
      }
      if (!body.capable) {
        setState({ status: "notCapable" });
        return;
      }
      // Capable but the token lacks the space scope: a distinct state from
      // error, checked before "ready" so the re-auth notice wins.
      if (body.needsReauth) {
        setState({ status: "needsReauth" });
        return;
      }
      setState({
        status: "ready",
        spaces: Array.isArray(body.spaces) ? body.spaces : [],
      });
    } catch {
      setState({ status: "error", message: null });
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // A space change can move where the watchlist is read from (resolveRouting),
  // so drop cached pages as well as reloading this section.
  const onChanged = useCallback(async () => {
    router.refresh();
    await load();
  }, [router, load]);

  async function onRetry() {
    setRetrying(true);
    await load();
    setRetrying(false);
  }

  async function onReauth() {
    setReauthError(null);
    try {
      const res = await fetch("/api/auth/logout", { method: "POST" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch {
      setReauthError("Couldn't sign out. Check your connection and try again.");
      return;
    }
    window.location.href = "/";
  }

  async function onCreateWatchlist() {
    setCreating(true);
    setCreateError(null);
    try {
      const res = await apiFetch("/api/spaces", { method: "POST", json: { action: "createWatchlist" } });
      if (!res.ok) {
        const body = await readJson(res);
        setCreateError(body.error ?? "Couldn't create the shared watchlist.");
        return;
      }
      await onChanged();
    } finally {
      setCreating(false);
    }
  }

  if (state.status === "loading") return <SpacesSkeleton />;
  // Only a clean, successful, explicitly not-capable response renders nothing.
  if (state.status === "notCapable") return null;
  // Capable PDS, but the signed-in token predates the spaces scope: prompt a
  // re-login rather than showing space controls that would all fail. This is a
  // distinct state from the generic error above it — needsReauth takes
  // precedence and renders an amber notice with a sign-out button, not Retry.
  if (state.status === "needsReauth") {
    return (
      <SpacesShell>
        <p className="mt-3 text-sm text-amber-200">
          Sign out and back in to use spaces.
        </p>
        <button onClick={() => void onReauth()} className={textButtonClass}>
          Sign out
        </button>
        {reauthError && <p className={errorClass}>{reauthError}</p>}
      </SpacesShell>
    );
  }
  if (state.status === "error") {
    return (
      <SpacesError
        message={state.message}
        onRetry={() => void onRetry()}
        retrying={retrying}
      />
    );
  }

  const hasWatchlist = state.spaces.some((s) => s.kind === "watchlist");

  return (
    <SpacesShell>
      <div className="mt-3 space-y-6">
        {state.spaces.map((space) => (
          <SpaceCard key={space.uri} space={space} onChanged={onChanged} />
        ))}
      </div>

      {!hasWatchlist && (
        <div className={state.spaces.length > 0 ? "mt-4" : "mt-1"}>
          <button
            onClick={() => void onCreateWatchlist()}
            disabled={creating}
            className={textButtonClass}
          >
            {creating ? "Creating…" : "Create shared watchlist"}
          </button>
        </div>
      )}

      {createError && <p className={errorClass}>{createError}</p>}
    </SpacesShell>
  );
}
