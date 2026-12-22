import { Suspense } from "react";
import { cachedWikipediaUrl, resolveWikipediaUrl } from "@/lib/showLinksServer";
import { imdbTitleUrl, isEnWikipediaArticleUrl } from "@/lib/showLinks";

// The quiet text-link look of Search's "other scopes" line.
const LINK =
  "inline-flex min-h-11 items-center rounded text-gray-400 underline decoration-gray-700 underline-offset-4 outline-none hover:text-gray-200 focus-visible:ring-2 focus-visible:ring-white/70";

function Row({ wikipedia, imdb }: { wikipedia: string | null; imdb: string | null }) {
  const links = [
    // Re-checked at the last step: only ever an en.wikipedia.org article.
    ...(isEnWikipediaArticleUrl(wikipedia) ? [{ label: "Wikipedia", href: wikipedia }] : []),
    ...(imdb ? [{ label: "IMDb", href: imdb }] : []),
  ];
  if (!links.length) return null;
  return (
    <p className="-mb-2.5 mt-1.5 text-sm text-gray-500" data-show-links>
      {links.map((l, i) => (
        <span key={l.label}>
          {i > 0 && <span aria-hidden="true"> · </span>}
          {/* Leaves tvlog: a new tab (in the installed iOS app, the in-app
              Safari sheet), keeping the system link menu (globals.css). */}
          <a href={l.href} target="_blank" rel="noopener noreferrer" className={LINK}>
            {l.label}
          </a>
        </span>
      ))}
    </p>
  );
}

async function Resolved({ wikidataId, imdb }: { wikidataId: string; imdb: string | null }) {
  return <Row wikipedia={await resolveWikipediaUrl(wikidataId)} imdb={imdb} />;
}

/**
 * Wikipedia and IMDb for a show, under its synopsis. IMDb comes straight from
 * the show detail's external_ids. Wikipedia: when the cache knows the answer
 * the link is in the first HTML; otherwise (first view of the show in 30 days)
 * the page renders without it and it streams in behind a Suspense boundary
 * once the one Wikidata lookup answers (≤ 3 s; never delays the page).
 * `mayLookUp` false (not signed in) renders only what is cached.
 */
export default function ShowReferenceLinks({
  wikidataId,
  imdbId,
  mayLookUp,
}: {
  wikidataId: string | null;
  imdbId: string | null;
  mayLookUp: boolean;
}) {
  const imdb = imdbTitleUrl(imdbId);
  if (!wikidataId) return <Row wikipedia={null} imdb={imdb} />;
  const cached = cachedWikipediaUrl(wikidataId);
  if (cached !== undefined || !mayLookUp) return <Row wikipedia={cached ?? null} imdb={imdb} />;
  return (
    <Suspense fallback={<Row wikipedia={null} imdb={imdb} />}>
      <Resolved wikidataId={wikidataId} imdb={imdb} />
    </Suspense>
  );
}
