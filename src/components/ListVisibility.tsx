"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

// Who can see a custom list (src/lib/listHomes.ts): the same three words as
// the note editors' picker (NoteVisibility), and the quiet label lists carry
// where "Private" / "Friends" mark notes.

export type ListHome = "public" | "friends" | "private";
export type HomeAccess = "ok" | "reauth" | "unavailable";
export type Homes = Record<"friends" | "private", HomeAccess>;

export const NO_HOMES: Homes = { friends: "unavailable", private: "unavailable" };

const LABELS: Record<ListHome, string> = { public: "Public", friends: "Friends", private: "Private" };

/** " · Friends" / " · Private" after a count; nothing for a public list. */
export function HomeLabel({ home }: { home?: ListHome }) {
  if (!home || home === "public") return null;
  return (
    <>
      <span className="text-gray-600"> · </span>
      <span className="text-gray-600">{LABELS[home]}</span>
    </>
  );
}

/** The homes on offer from this sign-in, plus the list's current one. */
export function homeOptions(homes: Homes, current?: ListHome): ListHome[] {
  const out: ListHome[] = ["public"];
  if (homes.friends !== "unavailable" || current === "friends") out.push("friends");
  if (homes.private !== "unavailable" || current === "private") out.push("private");
  return out;
}

/**
 * "Public  Friends  Private" (the chosen word bright and bold), each a 44px
 * target. Shows nothing when Public is the only choice.
 */
export function ListVisibilityPicker({
  value,
  onChange,
  homes,
  current,
  disabled,
  className = "",
}: {
  value: ListHome;
  onChange: (v: ListHome) => void;
  homes: Homes;
  current?: ListHome;
  disabled?: boolean;
  className?: string;
}) {
  const options = homeOptions(homes, current ?? value);
  if (options.length < 2) return null;
  return (
    <div role="radiogroup" aria-label="Who can see this list" className={`flex shrink-0 items-center ${className}`}>
      {options.map((v) => (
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
 * Sends the browser through the sign-in that grants Friends / Private lists
 * (/api/auth/upgrade, for=lists), coming back to this page. A real form
 * post, so the browser follows it to the consent screen.
 */
export function startListsGrant(): void {
  const form = document.createElement("form");
  form.method = "POST";
  form.action = "/api/auth/upgrade";
  for (const [k, v] of [
    ["for", "lists"],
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

/** Under the picker when the chosen home needs a new sign-in first: one line and the sign-in. */
export function ListGrantLine({ value, homes }: { value: ListHome; homes: Homes }) {
  if (value === "public" || homes[value] !== "reauth") return null;
  return (
    <p className="flex items-center justify-between gap-3 text-xs text-gray-500">
      <span>{value === "friends" ? "Friends" : "Private"} lists need a new sign-in.</span>
      <button
        type="button"
        onClick={startListsGrant}
        className="-mr-2 min-h-11 shrink-0 px-2 text-sm font-medium text-gray-300 transition-colors hover:text-white"
      >
        Sign in
      </button>
    </p>
  );
}

interface MoveReply {
  home?: ListHome;
  state?: "idle" | "running" | "done" | "failed";
  progress?: { phase: string; done: number; total: number } | null;
  error?: string | null;
  reauth?: "lists";
}

function progressLine(p: MoveReply["progress"]): string {
  if (!p || p.total <= 1) return "Moving…";
  if (p.phase === "undoing") return "Putting it back…";
  return `Moving ${Math.min(p.done, p.total).toLocaleString("en-US")} of ${p.total.toLocaleString("en-US")}`;
}

/**
 * A list page's "Who can see this" row (while editing): picking another
 * home moves the list there (POST /api/lists/<rkey>/visibility), with a
 * progress line for a big list. A home this sign-in can't use offers the
 * sign-in instead, and the list stays where it is.
 */
export function ListVisibilityRow({
  rkey,
  home: initial,
  homes,
  onMoved,
}: {
  rkey: string;
  home: ListHome;
  homes: Homes;
  onMoved?: (home: ListHome) => void;
}) {
  const router = useRouter();
  const [home, setHome] = useState<ListHome>(initial);
  const [chosen, setChosen] = useState<ListHome>(initial);
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [needsGrant, setNeedsGrant] = useState(false);
  const live = useRef(true);
  useEffect(
    () => () => {
      live.current = false;
    },
    [],
  );

  async function poll(): Promise<MoveReply> {
    for (;;) {
      await new Promise((r) => setTimeout(r, 1000));
      if (!live.current) return {};
      const res = await fetch(`/api/lists/${rkey}/visibility`, { cache: "no-store" });
      const body = (await res.json().catch(() => ({}))) as MoveReply;
      if (body.state !== "running") return body;
      setLine(progressLine(body.progress));
    }
  }

  async function choose(next: ListHome) {
    if (busy || next === home) {
      setChosen(next);
      return;
    }
    setChosen(next);
    setError(null);
    setNeedsGrant(false);
    if (next !== "public" && homes[next] === "reauth") {
      setNeedsGrant(true);
      return;
    }
    setBusy(true);
    setLine("Moving…");
    try {
      const res = await fetch(`/api/lists/${rkey}/visibility`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ visibility: next }),
      });
      let body = (await res.json().catch(() => ({}))) as MoveReply;
      if (!res.ok) {
        if (body.reauth === "lists") setNeedsGrant(true);
        throw new Error(body.error ?? "Couldn't change who can see this list.");
      }
      if (body.state === "running") {
        setLine(progressLine(body.progress));
        body = await poll();
        if (body.state === "done") body.home = next;
      }
      if (body.state === "failed") throw new Error(body.error ?? "Couldn't move the list, so it stays where it was.");
      const now = body.home ?? next;
      setHome(now);
      setChosen(now);
      onMoved?.(now);
      router.refresh();
    } catch (err) {
      setChosen(home);
      setError(err instanceof Error ? err.message : "Couldn't change who can see this list.");
    } finally {
      setBusy(false);
      setLine(null);
    }
  }

  const options = homeOptions(homes, home);
  if (options.length < 2) return null;
  return (
    <div className="mt-2">
      <div className="-my-1 flex items-center justify-between gap-4">
        <span id={`vis-${rkey}`} className="text-sm text-gray-400">
          Who can see this
        </span>
        <ListVisibilityPicker
          value={chosen}
          current={home}
          onChange={(v) => void choose(v)}
          homes={homes}
          disabled={busy}
          className="-mr-2"
        />
      </div>
      {line && (
        <p role="status" className="text-xs text-gray-500">
          {line}
        </p>
      )}
      {needsGrant && <ListGrantLine value={chosen} homes={{ ...homes, [chosen]: "reauth" } as Homes} />}
      {error && !needsGrant && <p className="text-xs text-red-300">{error}</p>}
    </div>
  );
}
