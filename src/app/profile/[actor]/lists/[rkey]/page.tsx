import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { requireAgent } from "@/lib/requireAuth";
import { parseActor, resolveActor, type Actor } from "@/lib/social/actor";
import { personList } from "@/lib/social/person";
import { memberDisplayName } from "@/lib/displayNameServer";
import { listHref, profileHref } from "@/lib/routes";
import { SLOW_DOWN_MESSAGE } from "@/lib/tiers/messages";
import { isListRkey } from "@/lib/atproto/lists";
import { getSession } from "@/lib/session";
import { friendsRouteFor } from "@/lib/friendsNotes/access";
import { friendsListFor } from "@/lib/friendsLists";
import { ListView } from "@/components/ListViews";
import type { CustomListDetail } from "@/lib/lists";
import { Page } from "@/components/ui/Page";
import { handleAsName } from "@/lib/displayName";

export const dynamic = "force-dynamic";

// Someone else's list, read-only: a public one (src/lib/social/person.ts
// personList), or, for their tvlog mutual, a Friends one read from their
// friends space with the viewer's own credential (src/lib/friendsLists.ts,
// mutuality checked again now). Anything else is "not found": a Private
// list, a Friends list for anyone who isn't a mutual, and a list that
// isn't there look the same.
export default async function PersonListPage({ params }: { params: Promise<{ actor: string; rkey: string }> }) {
  const agent = await requireAgent();
  const { actor: raw, rkey } = await params;
  if (!isListRkey(rkey)) notFound();
  const input = parseActor(raw);
  let actor: Actor | null = null;
  try {
    actor = input ? await resolveActor(input) : null;
  } catch {
    actor = null;
  }
  if (!actor) notFound();
  if (actor.did === agent.did) redirect(listHref(rkey));

  const pub = await personList(actor.did, rkey);
  let list: CustomListDetail | null = pub.ok ? pub.list : null;
  if (!list) {
    const access = (await friendsRouteFor(agent, await getSession()))?.access;
    list = await friendsListFor({ agent, viewer: agent.did, author: actor.did, rkey, access, budgetMs: 4000 });
  }
  if (!list && !pub.ok) {
    return (
      <Page>
        <div className="container mx-auto max-w-3xl px-4 pb-12 pt-8">
          <p className="text-sm text-gray-500">
            {pub.reason === "slow-down" ? SLOW_DOWN_MESSAGE : "Couldn't load this list. Try again in a moment."}
          </p>
        </div>
      </Page>
    );
  }
  if (!list) notFound();
  const name = memberDisplayName(actor.did) ?? actor.displayName ?? handleAsName(actor.handle) ?? actor.did;

  return (
    <Page>
      <div className="container mx-auto max-w-3xl px-4 pb-12 pt-8">
        <p className="mb-2 truncate text-sm text-gray-400">
          <Link href={profileHref(actor.handle ?? actor.did)} prefetch={false} className="hover:text-gray-200">
            {name}
          </Link>
        </p>
        <ListView key={list.rkey} list={list} readOnly />
      </div>
    </Page>
  );
}
