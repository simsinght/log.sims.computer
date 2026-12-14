import { notFound } from "next/navigation";
import { debugRoutesEnabled } from "@/lib/debugRoutes";
import WatchedByLine from "@/components/WatchedByLine";
import type { Watcher } from "@/lib/notesHere";
import { Page } from "@/components/ui/Page";

export const dynamic = "force-dynamic";

// A fixture for the "Watched by" stack (more watchers than the test accounts
// can make): only where debug routes are on (src/lib/debugRoutes.ts); 404
// otherwise. Fixture people, no real accounts or records.
const NAMES = ["Avery", "Blake", "Casey", "Drew", "Emery", "Finley", "Gray", "Harper"];
const people = (n: number): Watcher[] =>
  NAMES.slice(0, n).map((name, i) => ({
    did: `did:plc:fixture${i}`,
    name,
    handle: null,
    avatar: null,
    lastAt: new Date(Date.UTC(2026, 11, 12 - i)).toISOString(),
    noteRkey: null,
  }));

export default function WatchedByFixture() {
  if (!debugRoutesEnabled()) notFound();
  return (
    <Page>
      <div className="container mx-auto max-w-3xl px-4 pb-16 pt-8">
        {[1, 3, 5, 8].map((n) => (
          <div key={n} className="mt-4">
            <p className="text-xs text-gray-600">{n} watching (fixture)</p>
            <WatchedByLine people={people(n)} total={n} what="Fixture show" />
          </div>
        ))}
      </div>
    </Page>
  );
}
