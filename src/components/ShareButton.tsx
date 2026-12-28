"use client";

import { showToast } from "@/components/Toaster";
import { ShareIcon } from "@/components/ui/icons/ShareIcon";
import { sharePayload } from "@/lib/sharePayload";

/**
 * The plain Share icon (a line "box with an arrow out of it", gray, no
 * frame): the episode, season and show pages' title blocks and the profile
 * header. Opens the system share sheet with this page's link (Web Share API;
 * the link alone, see sharePayload), or copies the bare link where there is
 * no share sheet. The links are tvlog's own
 * URLs, which are behind sign-in: a recipient signs in and sees the page with
 * their own watch state.
 *
 * The glyph is 22px; `className` supplies the padding that makes it a 44px
 * tap target (pulled back in with negative margins by the caller).
 */
export default function ShareButton({
  title,
  path,
  label = "Share",
  className = "",
}: {
  title: string;
  path: string;
  label?: string;
  className?: string;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={() => void shareLink(title, path)}
      className={`text-gray-500 transition-colors hover:text-gray-300 active:text-gray-200 ${className}`}
    >
      <ShareIcon size={22} className="block" />
    </button>
  );
}

/**
 * Share a tvlog page: the system share sheet with its link, or a copied link
 * where there is none (ShareButton above; the show page's "..." sheet). Call
 * it straight from a tap (the share sheet needs the user's gesture).
 */
export async function shareLink(title: string, path: string): Promise<void> {
  const url = new URL(path, window.location.origin).href;
  if (typeof navigator.share === "function") {
    try {
      await navigator.share(sharePayload(title, url));
    } catch (err) {
      // Dismissing the sheet rejects with AbortError: nothing to report.
      if ((err as Error)?.name !== "AbortError") {
        showToast("Couldn't open the share sheet", "warning");
      }
    }
    return;
  }
  try {
    await navigator.clipboard.writeText(url);
    showToast("Link copied");
  } catch {
    showToast("Couldn't copy the link", "warning");
  }
}
