import { requireAgent } from "@/lib/requireAuth";
import { notificationsFor } from "@/lib/notifications/server";
import NotificationsList from "@/components/NotificationsList";
import { Page, PageTitle } from "@/components/ui/Page";

export const dynamic = "force-dynamic";

// The bell's page (src/lib/notifications): who followed you, who liked your
// notes, newest first. Opening it marks them seen (the bell's dot goes).
export default async function NotificationsPage() {
  const agent = await requireAgent();
  const first = await notificationsFor(agent.did, null);
  return (
    <Page>
      <div className="container mx-auto max-w-2xl px-4 pb-36 pt-8 sm:pb-12">
        <PageTitle>Notifications</PageTitle>
        <div className="mt-6">
          <NotificationsList initial={first.items} initialCursor={first.next} viewer={agent.did} />
        </div>
      </div>
    </Page>
  );
}
