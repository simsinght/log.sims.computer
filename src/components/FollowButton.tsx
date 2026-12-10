"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { apiFetch, readJson } from "@/lib/client/apiFetch";

// After "Sign in again": which profile's Follow to finish once back here.
// Session storage, never the URL (a link must not be able to make anyone
// follow anyone).
const PENDING_KEY = "tvlog.pendingFollow";

// The one Follow control in the app: a tiny outlined, letter-spaced chip.
// FOLLOW in the neutral outline; FOLLOWING in green (`following`). Also used
// by Find friends' "Follow all" (followChipClass).
export const followChipClass =
  "inline-flex items-center rounded-[4px] border bg-transparent px-[7px] py-[3px] text-[11px] font-semibold uppercase leading-[13px] tracking-[0.08em] transition-colors disabled:opacity-50";
const chipOff = "border-gray-600 text-gray-200 hover:border-gray-400 hover:text-white";
const chipOn = "border-following text-following hover:opacity-80";

/**
 * Follow / Following: the tiny chip (followChipClass) on profiles, beside
 * Share, and in every people list. FOLLOW (neutral; "Follows you" under it
 * on a profile when they follow you), FOLLOWING (green), FRIENDS (green: you
 * follow each other, as friends-only notes and lists mean it). Optimistic, rolled back on failure.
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
  header = false,
  onFollow,
}: {
  subject: string;
  viewer: string;
  initialFollowing: boolean;
  followsYou: boolean;
  // The person's name, for the button's accessible label.
  name: string;
  align?: "center" | "start" | "end";
  // A people-list row (the row itself says "Follows you"). Same chip.
  compact?: boolean;
  // Someone's profile header, beside Share: "Follows you" quietly under the
  // chip, and the sign-in / error line under the header (#follow-note,
  // ProfileHeader's sibling).
  header?: boolean;
  // After a follow (not an unfollow) went through.
  onFollow?: () => void;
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
      if (follow) onFollow?.();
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
  // Three states, drawn uppercase: FOLLOW, FOLLOWING (green), FRIENDS (green:
  // you follow each other, as friends-only notes and lists mean it). "Follows
  // you" shows only under FOLLOW.
  const mutual = following && followsYou;
  const label = mutual ? "Friends" : following ? "Following" : "Follow";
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
  const chip = (
    <button
      type="button"
      onClick={() => void send(!following)}
      disabled={busy}
      aria-pressed={following}
      aria-label={following ? `Unfollow ${name}` : `Follow ${name}`}
      title={mutual ? "You follow each other" : undefined}
      className={`${followChipClass} ${following ? chipOn : chipOff}`}
      data-follow-control
    >
      {label}
    </button>
  );
  if (header) {
    // Beside Share; "Follows you" quietly under the chip (out of flow, so the
    // chip stays centred on the Share icon); messages under the header.
    return (
      <>
        <span className="relative inline-flex">
          {chip}
          {followsYou && !following && (
            <span className="absolute left-0 top-full mt-1 whitespace-nowrap text-[11px] leading-[13px] text-gray-500">
              Follows you
            </span>
          )}
        </span>
        {(needsSignIn || error) && (note ? createPortal(messages, note) : null)}
      </>
    );
  }
  return (
    <div
      className={`flex flex-col gap-2 ${align === "center" ? "items-center" : align === "end" ? "items-end text-right" : "items-start"}`}
    >
      {chip}
      {messages}
    </div>
  );
}
