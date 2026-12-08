"use client";

import { useEffect, useId, useRef, useState } from "react";

// The sign-in field with account suggestions. As a handle is typed, Bluesky's
// public, unauthenticated actor typeahead (CORS-open, so the browser calls it
// directly and no tvlog server is involved) suggests matching accounts; picking
// one hands its handle to onPick, which signs in with it. DIDs, URLs and
// anything under 2 characters get no suggestions, and every failure is silent:
// the field works exactly like a plain input without them.

const TYPEAHEAD_URL =
  "https://public.api.bsky.app/xrpc/app.bsky.actor.searchActorsTypeahead";
const DEBOUNCE_MS = 170;
const LIMIT = 5;

export interface Suggestion {
  did: string;
  handle: string;
  displayName?: string;
  avatar?: string;
}

/** The query to search for, or null when the value shouldn't get suggestions. */
export function typeaheadQuery(value: string): string | null {
  const q = value.trim().replace(/^@+/, "");
  if (q.length < 2) return null;
  if (/^did:/i.test(q) || /^[a-z][a-z0-9+.-]*:\/\//i.test(q)) return null;
  if (q.includes("/") || /\s/.test(q)) return null;
  return q;
}

// cdn.bsky.app serves a small variant of the same avatar blob.
function thumbnail(url: string | undefined): string | undefined {
  return url?.replace("/img/avatar/plain/", "/img/avatar_thumbnail/plain/");
}

function useSuggestions(value: string): Suggestion[] {
  const [results, setResults] = useState<{ q: string; list: Suggestion[] }>({
    q: "",
    list: [],
  });
  const q = typeaheadQuery(value);
  useEffect(() => {
    if (!q) return;
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(
          `${TYPEAHEAD_URL}?q=${encodeURIComponent(q)}&limit=${LIMIT}`,
          { signal: ctrl.signal, credentials: "omit", referrerPolicy: "no-referrer" }
        );
        if (!res.ok) return;
        const body = (await res.json()) as { actors?: Suggestion[] };
        const list = (body.actors ?? [])
          .filter((a) => a.handle && a.handle !== "handle.invalid")
          .slice(0, LIMIT)
          .map(({ did, handle, displayName, avatar }) => ({
            did,
            handle,
            displayName: displayName?.trim() || undefined,
            avatar: thumbnail(avatar),
          }));
        setResults({ q, list });
      } catch {
        // Aborted or offline: no suggestions.
      }
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [q]);
  // Only the answer for what is typed now; a stale list never shows.
  return q && results.q === q ? results.list : [];
}

// Warm the server's identity + OAuth-metadata caches for an account the user
// is likely to pick, so the sign-in after the tap skips those lookups
// (/api/auth/prewarm: did:plc only, no state, rate-limited). Fire and forget,
// once per account per page.
const prewarmed = new Set<string>();
function prewarm(did: string) {
  if (prewarmed.has(did) || !/^did:plc:[a-z2-7]{24}$/.test(did)) return;
  prewarmed.add(did);
  fetch(`/api/auth/prewarm?did=${encodeURIComponent(did)}`, {
    credentials: "omit",
  }).catch(() => {});
}

export function SuggestionAvatar({
  s,
  size = 36,
}: {
  s: Suggestion;
  size?: 36 | 44;
}) {
  const box = size === 44 ? "h-11 w-11" : "h-9 w-9";
  if (s.avatar) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- a small third-party avatar; no optimizer round trip
      <img
        src={s.avatar}
        alt=""
        width={size}
        height={size}
        referrerPolicy="no-referrer"
        className={`${box} shrink-0 rounded-full bg-gray-800 object-cover`}
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className={`${box} flex shrink-0 items-center justify-center rounded-full bg-[#1c1c1c] text-sm font-semibold uppercase text-gray-400`}
    >
      {(s.displayName || s.handle).charAt(0)}
    </span>
  );
}

export default function HandleTypeahead({
  value,
  onChange,
  onPick,
  pending,
  search = false,
}: {
  value: string;
  onChange: (value: string) => void;
  onPick: (account: Suggestion) => void;
  // A typed sign-in is under way: the field stays (its value is submitted)
  // but is read-only and dimmed, with no list.
  pending?: boolean;
  // Looking someone up (Find friends), not signing in: its own label and
  // placeholder, no "username" autofill, and no sign-in prewarm.
  search?: boolean;
}) {
  const listId = useId();
  const suggestions = useSuggestions(value);
  const [focused, setFocused] = useState(false);
  // Escape hides the list until the text changes.
  const [dismissedFor, setDismissedFor] = useState<string | null>(null);
  const [active, setActive] = useState(-1);
  const open =
    focused && !pending && suggestions.length > 0 && dismissedFor !== value;
  const current = open && active < suggestions.length ? active : -1;
  const inputRef = useRef<HTMLInputElement>(null);

  // Prewarm the top suggestion once the list has settled, and whichever row
  // is highlighted.
  const top = open ? suggestions[0]?.did : undefined;
  useEffect(() => {
    if (!top || search) return;
    const timer = setTimeout(() => prewarm(top), 400);
    return () => clearTimeout(timer);
  }, [top, search]);
  const highlighted = current >= 0 ? suggestions[current]?.did : undefined;
  useEffect(() => {
    if (highlighted && !search) prewarm(highlighted);
  }, [highlighted, search]);

  function pick(s: Suggestion) {
    // Let the keyboard go so the pending state shows in full.
    inputRef.current?.blur();
    onPick(s);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (!open) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => (i + 1) % suggestions.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => (i <= 0 ? suggestions.length - 1 : i - 1));
    } else if (e.key === "Enter" && current >= 0) {
      e.preventDefault();
      pick(suggestions[current]);
    } else if (e.key === "Escape") {
      setDismissedFor(value);
      setActive(-1);
    }
  }

  return (
    <div className="relative">
      <input
        ref={inputRef}
        id={search ? "find-handle" : "oauth-handle"}
        name="handle"
        type="text"
        inputMode="email"
        enterKeyHint="go"
        autoComplete={search ? "off" : "username"}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        required
        role="combobox"
        aria-label={search ? "Find someone by handle" : "Your handle"}
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={current >= 0 ? `${listId}-${current}` : undefined}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setActive(-1);
        }}
        onKeyDown={onKeyDown}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        readOnly={pending}
        placeholder={search ? "Search by handle" : "you.bsky.social"}
        className="w-full rounded-xl read-only:opacity-60 border border-gray-800 bg-[#141414] px-4 py-3.5 text-base text-[#ededed] placeholder-gray-600 outline-none transition-colors focus:border-gray-600"
      />
      <ul
        id={listId}
        role="listbox"
        aria-label="Accounts"
        hidden={!open}
        className="absolute inset-x-0 top-full z-20 mt-1 bg-[#0a0a0a] pb-2"
      >
        {suggestions.map((s, i) => (
          <li
            key={s.did}
            id={`${listId}-${i}`}
            role="option"
            aria-selected={i === current}
            // Keep focus in the field through the tap (no blur closing the
            // list before the click lands); highlight the row at once.
            onPointerDown={(e) => {
              e.preventDefault();
              setActive(i);
            }}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => pick(s)}
            onMouseEnter={() => setActive(i)}
            className={`flex min-h-[52px] cursor-pointer select-none items-center gap-3 rounded-lg px-2 py-1.5 active:bg-white/[0.12] ${
              i === current ? "bg-white/[0.08]" : ""
            }`}
          >
            <SuggestionAvatar s={s} />
            <span className="min-w-0 flex-1 leading-tight">
              {s.displayName && (
                <span className="block truncate text-[15px] text-gray-100">
                  {s.displayName}
                </span>
              )}
              <span className="block truncate text-sm text-gray-500">
                {s.handle}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
