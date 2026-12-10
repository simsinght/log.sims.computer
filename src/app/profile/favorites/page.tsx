import { requireAgent } from "@/lib/requireAuth";
import { favoriteSections } from "@/lib/appview/readers";
import { errFields } from "@/lib/errors";
import { expandParam, favoriteLimits, kindParam, kindsOf } from "@/lib/favoritesPaging";
import { favoritesPageData, type FavoritesPageData } from "@/lib/favoritesPage";
import { FavoritesView } from "@/components/FavoritesView";
import { Page } from "@/components/ui/Page";

export const dynamic = "force-dynamic";

// Every favorite (the profile's Favorites "See all"): one kind at a time
// (the title's switch, ?kind=). Shows in the user's order ("Edit"
// reorders); seasons and episodes grouped by show (src/lib/favoritesPage.ts).
export default async function OwnFavoritesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const agent = await requireAgent();
  const sp = await searchParams;
  const limits = favoriteLimits(sp);
  let data: FavoritesPageData = { totals: { show: 0, season: 0, episode: 0 }, shows: [], groups: {} };
  let failed = false;
  try {
    // Seasons and episodes whole: they are grouped (and paged by group) here.
    const got = await favoriteSections(agent, { show: limits.show, season: Infinity, episode: Infinity });
    const totals = { show: got.show.total, season: got.season.total, episode: got.episode.total };
    data = await favoritesPageData(got, kindsOf(totals, kindParam(sp)).shown, limits, expandParam(sp));
  } catch (err) {
    failed = true;
    console.error("[profile/favorites] read failed", { did: agent.did, ...errFields(err) });
  }
  return (
    <Page>
      <div className="container mx-auto max-w-3xl px-4 pb-12 pt-0 sm:pt-8">
        <FavoritesView
          data={data}
          initialKind={kindParam(sp)}
          limits={limits}
          editable
          emptyText={failed ? "Couldn't load your favorites. Try again in a moment." : "No favorites yet."}
        />
      </div>
    </Page>
  );
}
