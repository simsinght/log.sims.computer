import Link from "next/link";
import { redirect } from "next/navigation";
import { requireAgent } from "@/lib/requireAuth";
import { parseActor, resolveActor, type Actor } from "@/lib/social/actor";
import { personFavoriteSections } from "@/lib/social/person";
import { memberDisplayName } from "@/lib/displayNameServer";
import { profileHref } from "@/lib/routes";
import { SLOW_DOWN_MESSAGE } from "@/lib/tiers/messages";
import { expandParam, favoriteLimits, kindParam, kindsOf } from "@/lib/favoritesPaging";
import { favoritesPageData, type FavoritesPageData } from "@/lib/favoritesPage";
import { FavoritesView } from "@/components/FavoritesView";
import { Page } from "@/components/ui/Page";
import { handleAsName } from "@/lib/displayName";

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
  const sp = await searchParams;
  const limits = favoriteLimits(sp);
  const r = actor
    ? await personFavoriteSections(actor.did, { show: limits.show, season: Infinity, episode: Infinity })
    : null;
  const name = actor ? (memberDisplayName(actor.did) ?? actor.displayName ?? handleAsName(actor.handle) ?? actor.did) : null;
  const subtitle =
    actor && name ? (
      <p className="min-w-0 truncate text-sm text-gray-400">
        <Link href={profileHref(actor.handle ?? actor.did)} prefetch={false} className="hover:text-gray-200">
          {name}
        </Link>
      </p>
    ) : null;
  let data: FavoritesPageData = { totals: { show: 0, season: 0, episode: 0 }, shows: [], groups: {} };
  if (r?.ok) {
    const totals = { show: r.sections.show.total, season: r.sections.season.total, episode: r.sections.episode.total };
    data = await favoritesPageData(r.sections, kindsOf(totals, kindParam(sp)).shown, limits, expandParam(sp));
  }
  return (
    <Page>
      <div className="container mx-auto max-w-3xl px-4 pb-12 pt-0 sm:pt-8">
        <FavoritesView
          data={data}
          initialKind={kindParam(sp)}
          limits={limits}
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
