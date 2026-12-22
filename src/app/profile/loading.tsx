import { RowSkeleton } from "@/components/ProfileRows";
import {
  ProfileHeaderSkeleton,
  profilePageClass,
} from "@/components/ProfileHeader";
import { Page } from "@/components/ui/Page";
import { sectionHeading } from "@/components/ui/headings";
import NavHold from "@/components/NavHold";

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
        <section className="mt-8">
          <h2 className={`mb-3 ${sectionHeading}`}>Watchlist</h2>
          <RowSkeleton kind="watchlist" />
        </section>
        <section className="mt-8">
          <h2 className={`mb-3 ${sectionHeading}`}>Lists</h2>
          <RowSkeleton kind="watchlist" />
        </section>
      </div>
    </Page>
  );
}
