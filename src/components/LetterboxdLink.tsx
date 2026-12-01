import { Suspense } from "react";
import { letterboxdFallbackUrl, letterboxdFilmUrl } from "@/lib/letterboxd";

// Icon only: Letterboxd's three overlapping dots, no tile or label.
function Anchor({ href }: { href: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label="Open on Letterboxd"
      title="Letterboxd"
      className="mt-1 inline-flex h-11 items-center pr-3 transition-opacity active:opacity-60"
    >
      <svg viewBox="0 0 40 14" aria-hidden="true" className="w-10">
        <circle cx="9" cy="7" r="7" fill="#ff8000" />
        <circle cx="31" cy="7" r="7" fill="#40bcf4" />
        <circle cx="20" cy="7" r="7" fill="#00e054" />
        <g fill="#000" opacity="0.4">
          <path d="M14.5 2.67A7 7 0 0 1 14.5 11.33A7 7 0 0 1 14.5 2.67Z" />
          <path d="M25.5 2.67A7 7 0 0 1 25.5 11.33A7 7 0 0 1 25.5 2.67Z" />
        </g>
      </svg>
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
