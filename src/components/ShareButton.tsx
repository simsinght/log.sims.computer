"use client";

import { showToast } from "@/components/Toaster";
import { ShareIcon } from "@/components/ui/icons/ShareIcon";

/**
 * The plain Share icon (a line "box with an arrow out of it", gray, no
 * frame): the episode, season and show pages' title blocks and the profile
 * header. Opens the system share sheet with this page's link (Web Share API),
 * or copies the link where there is no share sheet. The links are tvlog's own
 * URLs, which are behind sign-in: a recipient signs in and sees the page with
 * their own watch state.
 *
 * The glyph is 22px; `className` supplies the padding that makes it a 44px
 * tap target (pulled back in with negative margins by the caller).
 */
export default function ShareButton({
  title,
  path,
  text,
  label = "Share",
  className = "",
  onImage = false,
}: {
  title: string;
  path: string;
  // The share sheet's message; the title when absent.
  text?: string;
  label?: string;
  className?: string;
  // Over artwork (the episode page's hero): a white glyph on the home cards'
  // glass circle (.glass-on-image), legible over any still.
  onImage?: boolean;
}) {
  const share = async () => {
    const url = new URL(path, window.location.origin).href;
    if (typeof navigator.share === "function") {
      try {
        await navigator.share({ title, text: text ?? title, url });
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
  };

  return (
    <button
      type="button"
      aria-label={label}
      onClick={share}
      className={`${
        onImage
          ? "glass-on-image flex h-11 w-11 items-center justify-center rounded-full text-white press-grow"
          : "text-gray-500 transition-colors hover:text-gray-300 active:text-gray-200"
      } ${className}`}
    >
      <ShareIcon size={22} className="block" />
    </button>
  );
}
