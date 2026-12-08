"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { showToast } from "@/components/Toaster";
import type { FavoriteSubject } from "@/lib/favorites";

// The heart: an outline when not a favorite, filled (muted rose) when it is.
// No box, no label; the same quiet weight as the episode page's Share icon.
export function HeartIcon({
  filled,
  className = "",
  size,
}: {
  filled: boolean;
  className?: string;
  // Pixel width/height; omit to size with className.
  size?: number;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth={filled ? 1.2 : 1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path d="M12 20.25c-.3 0-.6-.1-.84-.3C7.3 16.83 2.75 13.1 2.75 8.9 2.75 6.02 5 3.75 7.8 3.75c1.7 0 3.2.83 4.2 2.15 1-1.32 2.5-2.15 4.2-2.15 2.8 0 5.05 2.27 5.05 5.15 0 4.2-4.55 7.93-8.41 11.05-.24.2-.54.3-.84.3Z" />
    </svg>
  );
}

export const HEART_ON = "text-rose-400";

/**
 * The favorite toggle for a show, a season or an episode. Optimistic: the
 * heart flips on tap, PUT/DELETE /api/favorite runs, and a failure flips it
 * back and says why in the app's toast. Taps while a request is in flight
 * are ignored. A 44px tap target, pulled back in with negative margins so the
 * icon takes only its own size in the layout (`className` can override).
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

  async function toggle() {
    if (busy.current) return;
    busy.current = true;
    const next = !on;
    setOn(next);
    try {
      const params = new URLSearchParams({ tmdbId: String(subject.tmdbId) });
      if (subject.season !== null) params.set("season", String(subject.season));
      if (subject.episode !== null) params.set("episode", String(subject.episode));
      const res = next
        ? await fetch("/api/favorite", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...subject, title }),
          })
        : await fetch(`/api/favorite?${params}`, { method: "DELETE" });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? "");
      }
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

  return (
    <button
      type="button"
      onClick={toggle}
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
