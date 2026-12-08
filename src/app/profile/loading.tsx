import { RowSkeleton, sectionHeading } from "@/components/ProfileRows";
import {
  ProfileHeaderSkeleton,
  profilePageClass,
} from "@/components/ProfileHeader";

export default function Loading() {
  return (
    <div className="flex-1 bg-[#0a0a0a] text-[#ededed]">
      <div className={profilePageClass}>
        <ProfileHeaderSkeleton />
        <section className="mt-6 sm:mt-8">
          <h2 className={`mb-3 ${sectionHeading}`}>Recently watched</h2>
          <RowSkeleton kind="recent" />
        </section>
        <section className="mt-8">
          <h2 className={`mb-3 ${sectionHeading}`}>Lists</h2>
          <RowSkeleton kind="watchlist" />
        </section>
        <section className="mt-8">
          <h2 className={`mb-3 ${sectionHeading}`}>Watchlist</h2>
          <RowSkeleton kind="watchlist" />
        </section>
      </div>
    </div>
  );
}
