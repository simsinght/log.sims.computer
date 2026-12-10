import { requireAgent } from "@/lib/requireAuth";
import { favorites } from "@/lib/appview/readers";
import { errFields } from "@/lib/atproto/spaces";
import type { Favorite } from "@/lib/favorites";
import { FavoritesGrid } from "@/components/ProfileRows";
import { Page, PageTitle } from "@/components/ui/Page";

export const dynamic = "force-dynamic";

// Every favorite (the profile's Favorites row "See all"), newest first.
export default async function OwnFavoritesPage() {
  const agent = await requireAgent();
  let items: Favorite[] = [];
  let failed = false;
  try {
    items = await favorites(agent);
  } catch (err) {
    failed = true;
    console.error("[profile/favorites] read failed", { did: agent.did, ...errFields(err) });
  }
  return (
    <Page>
      <div className="container mx-auto max-w-3xl px-4 pb-12 pt-8">
        <PageTitle>Favorites</PageTitle>
        <div className="mt-6">
          {items.length > 0 ? (
            <FavoritesGrid favorites={items} />
          ) : (
            <p className="text-sm text-gray-500">
              {failed ? "Couldn't load your favorites. Try again in a moment." : "No favorites yet."}
            </p>
          )}
        </div>
      </div>
    </Page>
  );
}
