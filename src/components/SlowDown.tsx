import { SLOW_DOWN_MESSAGE } from "@/lib/tiers/messages";
import { Page } from "@/components/ui/Page";

/**
 * A page in place of a show/season/episode/movie/person page when a guest has
 * used up their TMDB lookups for the minute (src/lib/tiers). Calm, in the
 * empty-state style; a reload a minute later just works.
 */
export default function SlowDown() {
  return (
    <Page>
      <div className="container mx-auto max-w-3xl px-4 pb-16 pt-8">
        <div className="rounded-lg border-2 border-dashed border-gray-800 p-10 text-center">
          <p className="text-gray-400">{SLOW_DOWN_MESSAGE}</p>
        </div>
      </div>
    </Page>
  );
}
