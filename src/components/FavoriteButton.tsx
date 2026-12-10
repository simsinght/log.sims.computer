"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { showToast } from "@/components/Toaster";
import type { FavoriteSubject } from "@/lib/favorites";
import { HeartIcon } from "@/components/ui/icons";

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
