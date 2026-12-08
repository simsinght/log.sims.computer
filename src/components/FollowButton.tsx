"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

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
 * both ways it reads "Friends". Optimistic, rolled back on failure.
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
}) {
  const router = useRouter();
  const [following, setFollowing] = useState(initialFollowing);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsSignIn, setNeedsSignIn] = useState(false);
  const resumed = useRef(false);

  async function send(follow: boolean, afterSignIn = false) {
    setBusy(true);
    setError(null);
    setFollowing(follow);
    try {
      const res = await fetch(
        follow ? "/api/follow" : `/api/follow?did=${encodeURIComponent(subject)}`,
        follow
          ? { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ did: subject }) }
          : { method: "DELETE" },
      );
      const body = (await res.json().catch(() => ({}))) as { error?: string; reauth?: boolean };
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

  const label = following ? (followsYou ? "Friends" : "Following") : "Follow";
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
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="h-3.5 w-3.5"
            aria-hidden="true"
          >
            {following ? <path d="M20 6 9 17l-5-5" /> : <path d="M12 5v14M5 12h14" />}
          </svg>
          {label}
        </button>
        {followsYou && !following && !compact && <span className="text-sm text-gray-400">Follows you</span>}
      </div>
      {needsSignIn && (
        <p className="text-xs text-gray-400">
          Sign in again to follow.{" "}
          <button type="button" onClick={signIn} className="font-semibold text-gray-200 underline-offset-2 hover:underline">
            Sign in
          </button>
        </p>
      )}
      {error && <p className="text-xs text-red-300">{error}</p>}
    </div>
  );
}
