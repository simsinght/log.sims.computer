"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { CheckIcon } from "@/components/ui/icons/CheckIcon";
import { PlusIcon } from "@/components/ui/icons/PlusIcon";
import { apiFetch, readJson } from "@/lib/client/apiFetch";

// After "Sign in again": which profile's Follow to finish once back here.
// Session storage, never the URL (a link must not be able to make anyone
// follow anyone).
const PENDING_KEY = "tvlog.pendingFollow";

const outlined =
  "inline-flex items-center gap-1.5 rounded-full border border-gray-700 px-4 py-1.5 text-sm font-semibold text-gray-200 transition-colors hover:border-gray-500 hover:text-white disabled:opacity-50";
const filled =
  "inline-flex items-center gap-1.5 rounded-full bg-white px-4 py-1.5 text-sm font-semibold text-black transition-colors hover:bg-gray-200 disabled:opacity-50";
// In a people list: the same two looks, a size down.
const small = (cls: string) => cls.replace("px-4 py-1.5 text-sm", "px-3 py-1 text-xs");

/**
 * Follow / Following on someone's profile (styled like the show page's
 * Watchlist button), with a quiet "Follows you" when they follow the viewer;
 * Two states (a mutual follow is Following plus "Follows you"; mutuals are
 * what friends-only notes and lists use). Optimistic, rolled back on failure.
 *
 * A session signed in before follows existed can't write them: the API
 * answers 403 { reauth: true } (and nothing global appears). Then, right
 * here: "Sign in again to follow." with a Sign in link that goes through
 * authorization for this same account and back to this page, where the
 * follow is finished once (session storage).
 */
export default function FollowButton({
  subject,
  viewer,
  initialFollowing,
  followsYou,
  name,
  align = "center",
  compact = false,
  header = false,
}: {
  subject: string;
  viewer: string;
  initialFollowing: boolean;
  followsYou: boolean;
  // The person's name, for the button's accessible label.
  name: string;
  align?: "center" | "start" | "end";
  // A people-list row: smaller, and the row itself says "Follows you".
  compact?: boolean;
  // Someone's profile header, beside Share: a small text button, no icon;
  // "Follows you" is on the counts line, and the sign-in / error line goes
  // under the header (#follow-note, ProfileHeader's sibling).
  header?: boolean;
}) {
  const router = useRouter();
  const [following, setFollowing] = useState(initialFollowing);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsSignIn, setNeedsSignIn] = useState(false);
  const resumed = useRef(false);
  const [note, setNote] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (header) setNote(document.getElementById("follow-note"));
  }, [header]);

  async function send(follow: boolean, afterSignIn = false) {
    setBusy(true);
    setError(null);
    setFollowing(follow);
    try {
      const res = await apiFetch(
        follow ? "/api/follow" : `/api/follow?did=${encodeURIComponent(subject)}`,
        follow ? { method: "PUT", json: { did: subject } } : { method: "DELETE" },
      );
      const body = await readJson(res);
      if (res.status === 403 && body.reauth) {
        setFollowing(!follow);
        // Straight back from signing in and still refused: don't loop.
        if (afterSignIn) setError("Couldn't follow yet. Try again later.");
        else setNeedsSignIn(true);
        return;
      }
      if (!res.ok) throw new Error(body.error ?? (follow ? "Couldn't follow" : "Couldn't unfollow"));
      setNeedsSignIn(false);
      router.refresh();
    } catch (err) {
      setFollowing(!follow);
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  // Back from "Sign in again" for this person: finish the follow, once.
  useEffect(() => {
    if (resumed.current) return;
    resumed.current = true;
    let pending: string | null = null;
    try {
      pending = window.sessionStorage.getItem(PENDING_KEY);
      if (pending === subject) window.sessionStorage.removeItem(PENDING_KEY);
    } catch {
      // storage unavailable: nothing to finish
    }
    if (pending === subject && !initialFollowing) void send(true, true);
    // Once per mount, by design.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function signIn() {
    try {
      window.sessionStorage.setItem(PENDING_KEY, subject);
    } catch {
      // the follow then just isn't finished automatically
    }
    const next = window.location.pathname + window.location.search;
    window.location.href = `/api/auth/login?handle=${encodeURIComponent(viewer)}&next=${encodeURIComponent(next)}`;
  }

  // Two states; a mutual follow shows as Following plus the quiet "Follows you".
  const label = following ? "Following" : "Follow";
  const messages = (
    <>
      {needsSignIn && (
        <p className="text-xs text-gray-400">
          Sign in again to follow.{" "}
          <button type="button" onClick={signIn} className="font-semibold text-gray-200 underline-offset-2 hover:underline">
            Sign in
          </button>
        </p>
      )}
      {error && <p className="text-xs text-red-300">{error}</p>}
    </>
  );
  if (header) {
    return (
      <>
        <button
          type="button"
          onClick={() => void send(!following)}
          disabled={busy}
          aria-pressed={following}
          aria-label={following ? `Unfollow ${name}` : `Follow ${name}`}
          className={`-mx-1 px-1 py-1 text-sm font-semibold transition-colors disabled:opacity-50 ${following ? "text-gray-400 hover:text-gray-200" : "text-white hover:text-gray-300"}`}
          data-follow-control
        >
          {label}
        </button>
        {(needsSignIn || error) && (note ? createPortal(messages, note) : null)}
      </>
    );
  }
  return (
    <div
      className={`flex flex-col gap-2 ${align === "center" ? "items-center" : align === "end" ? "items-end text-right" : "items-start"}`}
    >
      <div className="flex items-center gap-4">
        <button
          type="button"
          onClick={() => void send(!following)}
          disabled={busy}
          aria-pressed={following}
          aria-label={following ? `Unfollow ${name}` : `Follow ${name}`}
          className={compact ? small(following ? filled : outlined) : following ? filled : outlined}
        >
          {following ? (
          <CheckIcon strokeWidth={2.2} className="h-3.5 w-3.5" />
        ) : (
          <PlusIcon className="h-3.5 w-3.5" />
        )}
          {label}
        </button>
        {followsYou && !following && !compact && <span className="text-sm text-gray-400">Follows you</span>}
      </div>
      {messages}
    </div>
  );
}
