import { Suspense } from "react";
import { cachedWikipediaUrl, resolveWikipediaUrl } from "@/lib/showLinksServer";
import { isEnWikipediaArticleUrl } from "@/lib/showLinks";

// The quiet text-link look of Search's "other scopes" line.
const LINK =
  "inline-flex min-h-11 items-center rounded text-gray-400 underline decoration-gray-700 underline-offset-4 outline-none hover:text-gray-200 focus-visible:ring-2 focus-visible:ring-white/70";

function Row({ wikipedia }: { wikipedia: string | null }) {
  // Re-checked at the last step: only ever an en.wikipedia.org article.
  if (!isEnWikipediaArticleUrl(wikipedia)) return null;
  return (
    <p className="-mb-2.5 mt-1.5 text-sm text-gray-500" data-show-links>
      {/* Leaves tvlog: a new tab (in the installed iOS app, the in-app
          Safari sheet), keeping the system link menu (globals.css). */}
      <a href={wikipedia} target="_blank" rel="noopener noreferrer" className={LINK}>
        Wikipedia
      </a>
    </p>
  );
}

async function Resolved({ wikidataId }: { wikidataId: string }) {
  return <Row wikipedia={await resolveWikipediaUrl(wikidataId)} />;
}

/**
 * The show's English Wikipedia article, under its synopsis; nothing when it
 * has none. When the cache knows the answer the link is in the first HTML;
 * otherwise (first view of the show in 30 days) the page renders without it
 * and it streams in behind a Suspense boundary once the one Wikidata lookup
 * answers (≤ 3 s; never delays the page). `mayLookUp` false (not signed in)
 * renders only what is cached.
 */
export default function ShowReferenceLinks({
  wikidataId,
  mayLookUp,
}: {
  wikidataId: string | null;
  mayLookUp: boolean;
}) {
  if (!wikidataId) return null;
  const cached = cachedWikipediaUrl(wikidataId);
  if (cached !== undefined || !mayLookUp) return <Row wikipedia={cached ?? null} />;
  return (
    <Suspense fallback={null}>
      <Resolved wikidataId={wikidataId} />
    </Suspense>
  );
}
