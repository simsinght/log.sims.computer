import { RowSkeleton, sectionHeading } from "@/components/ProfileRows";
import { ProfileHeaderSkeleton, profilePageClass } from "@/components/ProfileHeader";

// Someone else's profile: the header and the recent row (the own profile's
// skeleton, one level up, would draw a Watchlist row they don't have).
export default function Loading() {
  return (
    <div className="flex-1 bg-[#0a0a0a] text-[#ededed]">
      <div className={profilePageClass}>
        <ProfileHeaderSkeleton />
        <section className="mt-6 sm:mt-8">
          <h2 className={`mb-3 ${sectionHeading}`}>Recently watched</h2>
          <RowSkeleton kind="recent" />
        </section>
      </div>
    </div>
  );
}
