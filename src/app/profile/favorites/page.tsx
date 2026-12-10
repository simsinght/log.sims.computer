import { requireAgent } from "@/lib/requireAuth";
import { favoriteSections } from "@/lib/appview/readers";
import { errFields } from "@/lib/errors";
import { FAVORITE_KINDS } from "@/lib/favorites";
import { favoriteLimits, kindParam } from "@/lib/favoritesPaging";
import { FavoritesView, type FavoritesSectionData } from "@/components/FavoritesView";
import { Page } from "@/components/ui/Page";

export const dynamic = "force-dynamic";

// Every favorite (the profile's Favorites "See all"): one kind at a time
// (the title's switch, ?kind=), each in the user's order, paged per kind;
// "Edit" reorders.
export default async function OwnFavoritesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const agent = await requireAgent();
  const sp = await searchParams;
  const limits = favoriteLimits(sp);
  let sections: FavoritesSectionData[] = [];
  let failed = false;
  try {
    const got = await favoriteSections(agent, limits);
    sections = FAVORITE_KINDS.map((k) => ({
      kind: k,
      items: got[k].items,
      total: got[k].total,
    }));
  } catch (err) {
    failed = true;
    console.error("[profile/favorites] read failed", { did: agent.did, ...errFields(err) });
  }
  return (
    <Page>
      <div className="container mx-auto max-w-3xl px-4 pb-12 pt-0 sm:pt-8">
        <FavoritesView
          sections={sections}
          initialKind={kindParam(sp)}
          limits={limits}
          editable
          emptyText={failed ? "Couldn't load your favorites. Try again in a moment." : "No favorites yet."}
        />
      </div>
    </Page>
  );
}
