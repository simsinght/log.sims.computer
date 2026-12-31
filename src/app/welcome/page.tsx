import { requireAgent } from "@/lib/requireAuth";
import { getSession } from "@/lib/session";
import WelcomeScreen from "@/components/WelcomeScreen";
import { Page } from "@/components/ui/Page";
import { notePopfeedActivity } from "@/lib/sources/read";

export const dynamic = "force-dynamic";

// An account's first sign-in here (src/lib/welcome.ts): one screen, the
// people they follow on Bluesky who are already on tvlog. Reached once,
// through /api/welcome/start; the list itself can only be read in the
// window that opened (anyone else lands on home).
export default async function WelcomePage() {
  const agent = await requireAgent();
  const session = await getSession();
  // The account's first Popfeed read starts here, in the background (never
  // awaited, as on any signed-in request): it has usually landed by the
  // time this screen is left for the home.
  notePopfeedActivity(agent, agent.did);
  return (
    <Page>
      <div className="container mx-auto max-w-2xl px-4 pt-8">
        <WelcomeScreen viewer={session.handle ?? agent.did} />
      </div>
    </Page>
  );
}
