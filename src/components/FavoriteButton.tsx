"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { showToast } from "@/components/Toaster";
import { favoriteRkey, type FavoriteSubject } from "@/lib/favorites";
import { HeartIcon } from "@/components/ui/icons/HeartIcon";
import { apiFetch, readJson } from "@/lib/client/apiFetch";

// After "Sign in again" (a session from before seasons and episodes had
// their own collections): which favorite to finish once back. Session
// storage, never the URL (a link must not be able to favorite anything).
const PENDING_KEY = "tvlog.pendingFavorite";

// The heart (ui/icons HeartIcon): an outline when not a favorite, filled
// (muted rose, HEART_ON) when it is. No box, no label; the same quiet weight
// as the episode page's Share icon.
export const HEART_ON = "text-rose-400";

/**
 * The favorite toggle for a show, a season or an episode. Optimistic: the
 * heart flips on tap, PUT/DELETE /api/favorite runs, and a failure flips it
 * back and says why in the app's toast. Taps while a request is in flight
 * are ignored. A 44px tap target, pulled back in with negative margins so the
 * icon takes only its own size in the layout (`className` can override).
 *
 * A season or episode on a session granted before they had their own
 * collections: the API answers 403 { reauth } (nothing global appears); the
 * toast offers "Sign in", which goes through authorization for this account
 * and back to this page, where the favorite is finished once.
 */
export default function FavoriteButton({
  subject,
  title,
  initial,
  name,
  size = 22,
  className = "-m-[11px] p-[11px]",
}: {
  subject: FavoriteSubject;
  // The show's title: a fallback for the record's display copy.
  title: string;
  initial: boolean;
  // What is being favorited, for the accessible label ("Breaking Bad S1E4").
  name: string;
  size?: number;
  className?: string;
}) {
  const router = useRouter();
  const [on, setOn] = useState(initial);
  const busy = useRef(false);
  const resumed = useRef(false);
  const key = favoriteRkey(subject);
  // The page's answer changed under it (another heart for the same thing,
  // e.g. the log sheet's, toggled it and the page refreshed): follow it,
  // unless this heart has its own request in flight.
  useEffect(() => {
    if (!busy.current) setOn(initial);
  }, [initial]);

  async function toggle(afterSignIn = false) {
    if (busy.current) return;
    busy.current = true;
    const next = afterSignIn ? true : !on;
    setOn(next);
    try {
      const params = new URLSearchParams({ tmdbId: String(subject.tmdbId) });
      if (subject.season !== null) params.set("season", String(subject.season));
      if (subject.episode !== null) params.set("episode", String(subject.episode));
      const res = next
        ? await apiFetch("/api/favorite", { method: "PUT", json: { ...subject, title } })
        : await apiFetch(`/api/favorite?${params}`, { method: "DELETE" });
      const body = await readJson<{ did: string }>(res);
      if (res.status === 403 && body.reauth && next) {
        setOn(false);
        if (afterSignIn || !body.did) throw new Error("Couldn't add the favorite yet. Try again later.");
        const did = body.did;
        showToast(body.error ?? "Sign in again to favorite this.", "warning", {
          label: "Sign in",
          run: () => {
            try {
              window.sessionStorage.setItem(PENDING_KEY, key);
            } catch {
              // the favorite then just isn't finished automatically
            }
            const back = window.location.pathname + window.location.search;
            window.location.href = `/api/auth/login?handle=${encodeURIComponent(did)}&next=${encodeURIComponent(back)}`;
          },
        });
        return;
      }
      // No message of its own: the toast below says which change failed.
      if (!res.ok) throw new Error(body.error ?? "");
      // Drop cached pages (the profile's Favorites row, a season's rows).
      router.refresh();
    } catch (err) {
      setOn(!next);
      const reason = err instanceof Error && err.message ? err.message : null;
      showToast(
        reason ?? (next ? "Couldn't add the favorite" : "Couldn't remove the favorite"),
        "warning",
      );
    } finally {
      busy.current = false;
    }
  }

  // Back from "Sign in again" for this favorite: finish it, once.
  useEffect(() => {
    if (resumed.current) return;
    resumed.current = true;
    let pending: string | null = null;
    try {
      pending = window.sessionStorage.getItem(PENDING_KEY);
      if (pending === key) window.sessionStorage.removeItem(PENDING_KEY);
    } catch {
      // storage unavailable: nothing to finish
    }
    if (pending === key && !initial) void toggle(true);
    // Once per mount, by design.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <button
      type="button"
      onClick={() => void toggle()}
      aria-pressed={on}
      aria-label={on ? `Remove ${name} from favorites` : `Add ${name} to favorites`}
      className={`shrink-0 transition-colors active:opacity-70 ${
        on ? HEART_ON : "text-gray-500 hover:text-gray-300"
      } ${className}`}
    >
      <HeartIcon filled={on} size={size} className="block" />
    </button>
  );
}
