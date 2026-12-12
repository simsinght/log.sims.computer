import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { requireAgent } from "@/lib/requireAuth";
import { parseActor, resolveActor, type Actor } from "@/lib/social/actor";
import { personHistoryPage } from "@/lib/social/person";
import { memberDisplayName } from "@/lib/displayNameServer";
import { personHistoryHref, profileHref } from "@/lib/routes";
import { SLOW_DOWN_MESSAGE } from "@/lib/tiers/messages";
import { HistorySkeleton } from "@/components/HistoryList";
import PersonHistoryList, { PersonHistoryTitle } from "@/components/PersonHistoryList";
import { Page } from "@/components/ui/Page";

export const dynamic = "force-dynamic";

// Someone else's full public watch history (their profile's Recently
// watched "See all"): /history's Episodes rows, read-only, a page at a time
// (src/lib/social/person.ts personHistoryPage: the same sources and rule as
// the profile row; later pages from GET /api/profile/<actor>/history).
// Signed-in viewers only, as the profile (signed out: the sign-in page).
// Your own is /history.

function Quiet({ children }: { children: React.ReactNode }) {
  return <p className="pt-3 text-sm text-gray-500 sm:pt-0">{children}</p>;
}

async function FirstPage({ actor }: { actor: Actor }) {
  const r = await personHistoryPage(actor.did);
  if (!r.ok) {
    return <Quiet>{r.reason === "slow-down" ? SLOW_DOWN_MESSAGE : "Couldn't load this history. Try again in a moment."}</Quiet>;
  }
  return (
    <PersonHistoryList
      initial={r.page}
      endpoint={`/api${personHistoryHref(actor.did)}`}
      author={actor.did}
    />
  );
}

export default async function PersonHistoryPage({ params }: { params: Promise<{ actor: string }> }) {
  const agent = await requireAgent();
  const raw = (await params).actor;
  const input = parseActor(raw);
  let actor: Actor | null = null;
  let failed = false;
  if (input) {
    try {
      actor = await resolveActor(input);
    } catch {
      failed = true;
    }
  }
  if (actor?.did === agent.did) redirect("/history");
  const name = actor ? (memberDisplayName(actor.did) ?? actor.displayName ?? actor.handle ?? actor.did) : null;

  return (
    <Page>
      <div className="container mx-auto max-w-3xl px-4 pb-12 pt-0 sm:pt-8">
        <PersonHistoryTitle />
        {actor && name && (
          <div className="flex min-h-11 items-center pr-28 sm:pr-0">
            <p className="min-w-0 truncate text-sm text-gray-400">
              <Link href={profileHref(actor.handle ?? actor.did)} prefetch={false} className="hover:text-gray-200">
                {name}
              </Link>
            </p>
          </div>
        )}
        {actor ? (
          <Suspense fallback={<HistorySkeleton />}>
            <FirstPage actor={actor} />
          </Suspense>
        ) : (
          <Quiet>{failed ? "Couldn't look this account up. Try again in a moment." : "Account not found."}</Quiet>
        )}
      </div>
    </Page>
  );
}
