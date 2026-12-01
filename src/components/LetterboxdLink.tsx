import { Suspense } from "react";
import { letterboxdFallbackUrl, letterboxdFilmUrl } from "@/lib/letterboxd";

function Anchor({ href }: { href: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="-mx-3 mt-1 inline-flex min-h-11 items-center gap-1.5 px-3 text-sm text-gray-300 transition-opacity hover:text-white active:opacity-70"
    >
      {/* Letterboxd's three dots */}
      <svg viewBox="0 0 30 12" aria-hidden="true" className="h-2.5 w-auto">
        <circle cx="6" cy="6" r="6" fill="#ff8000" />
        <circle cx="15" cy="6" r="6" fill="#00e054" />
        <circle cx="24" cy="6" r="6" fill="#40bcf4" />
      </svg>
      Letterboxd
      <span aria-hidden="true" className="text-gray-500">
        ↗
      </span>
    </a>
  );
}

async function Resolved({ tmdbId }: { tmdbId: number }) {
  return <Anchor href={await letterboxdFilmUrl(tmdbId)} />;
}

// Opens the movie on Letterboxd. The link renders at once with the redirecting
// URL and swaps to the film's own URL (which opens the app) when it resolves.
export default function LetterboxdLink({ tmdbId }: { tmdbId: number }) {
  return (
    <Suspense fallback={<Anchor href={letterboxdFallbackUrl(tmdbId)} />}>
      <Resolved tmdbId={tmdbId} />
    </Suspense>
  );
}
