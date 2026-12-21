import { RowSkeleton } from "@/components/ProfileRows";
import { ProfileHeaderSkeleton, profilePageClass } from "@/components/ProfileHeader";
import { Page } from "@/components/ui/Page";
import { sectionHeading } from "@/components/ui/headings";
import NavHold from "@/components/NavHold";

// Someone else's profile: the header and the recent row (the own profile's
// skeleton, one level up, would draw a Watchlist row they don't have).
export default function Loading() {
  return (
    <Page>
      <NavHold />
      <div className={profilePageClass}>
        <ProfileHeaderSkeleton />
        <section className="mt-6 sm:mt-8">
          <h2 className={`mb-3 ${sectionHeading}`}>Recently watched</h2>
          <RowSkeleton kind="recent" />
        </section>
      </div>
    </Page>
  );
}
