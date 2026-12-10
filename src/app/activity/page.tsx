import Link from "next/link";
import { requireAgent } from "@/lib/requireAuth";
import { activityFor } from "@/lib/friends/server";
import { activityFriendNotes } from "@/lib/activityNotes";
import { hasUnreadNotifications, notificationsFor } from "@/lib/notifications/server";
import ActivityFeed from "@/components/ActivityFeed";
import NotificationsList from "@/components/NotificationsList";
import { Page, PageTitle } from "@/components/ui/Page";

export const dynamic = "force-dynamic";

// Two views under one title, switched by a quiet "Following · You":
//  - Following (the home row's "See all"): what the people you follow on
//    tvlog have logged, newest first: the network log index, collapsed like
//    the row, 30 at a time. Bounded by what the index keeps: the last 30
//    days, ≤ 30 logs per account. The home's circles are not here.
//  - You (?view=you): your notifications (src/lib/notifications): who
//    followed you, who liked your notes. Opening it marks them seen.
export default async function ActivityPage({ searchParams }: { searchParams: Promise<{ view?: string | string[] }> }) {
  const agent = await requireAgent();
  const you = (await searchParams).view === "you";
  const unread = !you && hasUnreadNotifications(agent.did);

  return (
    <Page>
      <div className="container mx-auto max-w-2xl px-4 pb-36 pt-8 sm:pb-12">
        <PageTitle>Activity</PageTitle>
        <ViewSwitch you={you} unread={unread} />
        <div className="mt-5">{you ? <You viewer={agent.did} /> : <Following agent={agent} />}</div>
      </div>
    </Page>
  );
}

/** "Following · You": two quiet words, the current one bright; a small dot on You while something is new. */
function ViewSwitch({ you, unread }: { you: boolean; unread: boolean }) {
  const item = (on: boolean) =>
    `-my-2 flex min-h-11 items-center px-1 text-sm transition-colors ${on ? "font-medium text-gray-100" : "text-gray-500 hover:text-gray-300"}`;
  return (
    <nav aria-label="Activity views" className="-ml-1 mt-2 flex items-center gap-1.5">
      <Link href="/activity" prefetch={false} replace aria-current={you ? undefined : "page"} className={item(!you)}>
        Following
      </Link>
      <span aria-hidden className="text-sm text-gray-700">
        ·
      </span>
      <Link href="/activity?view=you" prefetch={false} replace aria-current={you ? "page" : undefined} className={item(you)}>
        You
        {unread && <span aria-label=", new" className="ml-1.5 inline-block h-1.5 w-1.5 rounded-full bg-rose-400" data-unread-dot />}
      </Link>
    </nav>
  );
}

async function Following({ agent }: { agent: Awaited<ReturnType<typeof requireAgent>> }) {
  const first = await activityFor(agent.did, null, { friendNotes: await activityFriendNotes(agent) });
  if (first.items.length === 0) {
    return (
      <p className="text-sm text-gray-500">
        Nothing from people you follow in the last 30 days.{" "}
        <Link href="/settings/friends" className="text-gray-300 hover:text-white">
          Find friends
        </Link>
      </p>
    );
  }
  return <ActivityFeed initial={first.items} initialCursor={first.next} viewer={agent.did} />;
}

async function You({ viewer }: { viewer: string }) {
  const first = await notificationsFor(viewer, null);
  return <NotificationsList initial={first.items} initialCursor={first.next} viewer={viewer} />;
}
