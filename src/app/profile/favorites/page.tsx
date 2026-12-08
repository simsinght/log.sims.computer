import { requireAgent } from "@/lib/requireAuth";
import { favorites } from "@/lib/appview/readers";
import { errFields } from "@/lib/atproto/spaces";
import type { Favorite } from "@/lib/favorites";
import { FavoritesGrid } from "@/components/ProfileRows";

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
    <div className="flex-1 bg-[#0a0a0a] text-[#ededed]">
      <div className="container mx-auto max-w-3xl px-4 pb-12 pt-8">
        <h1 className="text-3xl font-bold tracking-tight">Favorites</h1>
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
    </div>
  );
}
