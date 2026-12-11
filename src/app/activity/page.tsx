import { createHash } from "node:crypto";
import Link from "next/link";
import { requireAgent } from "@/lib/requireAuth";
import { activityFor } from "@/lib/friends/server";
import { activityFriendNotes } from "@/lib/activityNotes";
import ActivityFeed from "@/components/ActivityFeed";
import { Page, PageTitle } from "@/components/ui/Page";

export const dynamic = "force-dynamic";

/** A short digest of the first page: its entries and their notes' text (never shown, never logged). */
function feedKey(items: Awaited<ReturnType<typeof activityFor>>["items"]): string {
  const h = createHash("sha256");
  for (const it of items) {
    h.update(it.key);
    if (it.kind === "log") for (const n of it.notes) h.update(`\u0000${n.rkey}\u0000${n.friends ? "f" : "p"}\u0000${n.text}`);
    h.update("\u0001");
  }
  return h.digest("base64url").slice(0, 16);
}

// What the people you follow on tvlog have logged, newest first (the home
// row's "See all"): the network log index, collapsed like the row, 30 at a
// time. Bounded by what the index keeps: the last 30 days, ≤ 30 logs per
// account. The home's "just joined" circles are not here (home-only).
export default async function ActivityPage() {
  const agent = await requireAgent();
  const first = await activityFor(agent.did, null, { friendNotes: await activityFriendNotes(agent) });

  return (
    <Page>
      <div className="container mx-auto max-w-2xl px-4 pb-36 pt-8 sm:pb-12">
        <PageTitle>Activity</PageTitle>
        <div className="mt-6">
          {first.items.length === 0 ? (
            <p className="text-sm text-gray-500">
              Nothing from people you follow in the last 30 days.{" "}
              <Link href="/settings/friends" className="text-gray-300 hover:text-white">
                Find friends
              </Link>
            </p>
          ) : (
            // Keyed on what the first page shows, so a refresh or a refetch on
            // going back (a note edited on its page) replaces the feed's
            // state instead of keeping the rows it started with.
            <ActivityFeed key={feedKey(first.items)} initial={first.items} initialCursor={first.next} />
          )}
        </div>
      </div>
    </Page>
  );
}
