import Link from "next/link";
import { redirect } from "next/navigation";
import { requireAgent } from "@/lib/requireAuth";
import { parseActor, resolveActor, type Actor } from "@/lib/social/actor";
import { personData } from "@/lib/social/person";
import { memberDisplayName } from "@/lib/displayNameServer";
import { profileHref } from "@/lib/routes";
import { SLOW_DOWN_MESSAGE } from "@/lib/tiers/messages";
import { FavoritesGrid } from "@/components/ProfileRows";

export const dynamic = "force-dynamic";

// Someone else's favorites (their profile's Favorites row "See all"),
// newest first, from the same read as their profile (src/lib/social/person.ts).
export default async function PersonFavoritesPage({ params }: { params: Promise<{ actor: string }> }) {
  const agent = await requireAgent();
  const input = parseActor((await params).actor);
  let actor: Actor | null = null;
  try {
    actor = input ? await resolveActor(input) : null;
  } catch {
    actor = null;
  }
  if (actor?.did === agent.did) redirect("/profile/favorites");
  const r = actor ? await personData(actor.did) : null;
  const name = actor ? (memberDisplayName(actor.did) ?? actor.displayName ?? actor.handle ?? actor.did) : null;
  return (
    <div className="flex-1 bg-[#0a0a0a] text-[#ededed]">
      <div className="container mx-auto max-w-3xl px-4 pb-12 pt-8">
        <h1 className="text-3xl font-bold tracking-tight">Favorites</h1>
        {actor && name && (
          <p className="mt-1 truncate text-sm text-gray-400">
            <Link href={profileHref(actor.handle ?? actor.did)} prefetch={false} className="hover:text-gray-200">
              {name}
            </Link>
          </p>
        )}
        <div className="mt-6">
          {!actor ? (
            <p className="text-sm text-gray-500">Account not found.</p>
          ) : !r?.ok ? (
            <p className="text-sm text-gray-500">
              {r?.reason === "slow-down" ? SLOW_DOWN_MESSAGE : "Couldn't load this profile. Try again in a moment."}
            </p>
          ) : r.data.favorites.length > 0 ? (
            <FavoritesGrid favorites={r.data.favorites} />
          ) : (
            <p className="text-sm text-gray-500">No favorites yet.</p>
          )}
        </div>
      </div>
    </div>
  );
}
