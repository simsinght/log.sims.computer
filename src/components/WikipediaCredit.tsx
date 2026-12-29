import { CC_BY_SA_URL, creditArticleUrl, type BioCredit } from "@/lib/bioCredit";
import { quietLink } from "@/components/ui/text";

/**
 * The credit for text taken from Wikipedia (a TMDB biography, see
 * lib/bioCredit): "From Wikipedia · CC BY-SA" in muted caption text under
 * the text and its more / less, the article and the licence as quiet links
 * (the look of the show page's Wikipedia link). Shown whether the text is
 * clamped or not: the credit is owed either way. `fallbackTitle` is the
 * article to link when the credit names none (the person's name).
 */
export default function WikipediaCredit({
  credit,
  fallbackTitle,
  className = "",
}: {
  credit: BioCredit;
  fallbackTitle?: string;
  className?: string;
}) {
  return (
    <p className={`-mb-2.5 text-sm text-gray-500 ${className}`}>
      {/* Leave tvlog: a new tab (in the installed iOS app, the in-app
          Safari sheet), like the show page's Wikipedia link. */}
      From{" "}
      <a
        href={creditArticleUrl(credit, fallbackTitle)}
        target="_blank"
        rel="noopener noreferrer"
        className={quietLink}
      >
        Wikipedia
      </a>
      <span aria-hidden> · </span>
      <a
        href={CC_BY_SA_URL}
        target="_blank"
        rel="noopener noreferrer license"
        className={quietLink}
      >
        CC BY-SA
      </a>
    </p>
  );
}
