import { notFound } from "next/navigation";
import { debugRoutesEnabled } from "@/lib/debugRoutes";
import { Page } from "@/components/ui/Page";
import SegmentedFixture from "./SegmentedFixture";

export const dynamic = "force-dynamic";

// A fixture for the segmented control's taps and drags (buttons and links,
// both sizes): only where debug routes are on (src/lib/debugRoutes.ts); 404
// otherwise. Checks: scripts/segmented-drag-check.ts.
export default async function SegmentedControlFixture({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  if (!debugRoutesEnabled()) notFound();
  const { tab } = await searchParams;
  return (
    <Page>
      <div className="container mx-auto max-w-3xl px-4 pb-16 pt-8">
        <SegmentedFixture tab={tab === "following" || tab === "you" ? tab : "all"} />
        {/* Room to scroll, for the vertical-move check. */}
        <div className="h-[200vh]" />
      </div>
    </Page>
  );
}
