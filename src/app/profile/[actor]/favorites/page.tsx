import Link from "next/link";
import { redirect } from "next/navigation";
import { requireAgent } from "@/lib/requireAuth";
import { parseActor, resolveActor, type Actor } from "@/lib/social/actor";
import { personFavoriteSections } from "@/lib/social/person";
import { memberDisplayName } from "@/lib/displayNameServer";
import { profileHref } from "@/lib/routes";
import { SLOW_DOWN_MESSAGE } from "@/lib/tiers/messages";
import { FAVORITE_KINDS } from "@/lib/favorites";
import { favoriteLimits, moreHref } from "@/lib/favoritesPaging";
import { FavoritesView } from "@/components/FavoritesView";
import { Page } from "@/components/ui/Page";

export const dynamic = "force-dynamic";

// Someone else's favorites (their profile's Favorites row "See all"):
// Shows, Seasons, Episodes in their order (src/lib/social/person.ts
// personFavoriteSections), paged per section. Read-only.
export default async function PersonFavoritesPage({
  params,
  searchParams,
}: {
  params: Promise<{ actor: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const agent = await requireAgent();
  const input = parseActor((await params).actor);
  let actor: Actor | null = null;
  try {
    actor = input ? await resolveActor(input) : null;
  } catch {
    actor = null;
  }
  if (actor?.did === agent.did) redirect("/profile/favorites");
  const limits = favoriteLimits(await searchParams);
  const r = actor ? await personFavoriteSections(actor.did, limits) : null;
  const name = actor ? (memberDisplayName(actor.did) ?? actor.displayName ?? actor.handle ?? actor.did) : null;
  const base = actor ? `${profileHref(actor.handle ?? actor.did)}/favorites` : "";
  const subtitle =
    actor && name ? (
      <p className="mt-1 truncate text-sm text-gray-400">
        <Link href={profileHref(actor.handle ?? actor.did)} prefetch={false} className="hover:text-gray-200">
          {name}
        </Link>
      </p>
    ) : null;
  const sections = r?.ok
    ? FAVORITE_KINDS.map((k) => ({
        kind: k,
        items: r.sections[k].items,
        total: r.sections[k].total,
        moreHref: r.sections[k].total > r.sections[k].items.length ? moreHref(base, limits, k) : null,
      }))
    : [];
  return (
    <Page>
      <div className="container mx-auto max-w-3xl px-4 pb-12 pt-8">
        <FavoritesView
          sections={sections}
          subtitle={subtitle}
          editable={false}
          emptyText={
            !actor
              ? "Account not found."
              : !r?.ok
                ? r?.reason === "slow-down"
                  ? SLOW_DOWN_MESSAGE
                  : "Couldn't load this profile. Try again in a moment."
                : "No favorites yet."
          }
        />
      </div>
    </Page>
  );
}
