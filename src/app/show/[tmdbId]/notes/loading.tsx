import { Page } from "@/components/ui/Page";
import NavHold from "@/components/NavHold";

/** All notes while it loads: the title, the tabs, a few rows. */
export default function Loading() {
  return (
    <Page pulse>
      <NavHold />
      <div aria-hidden className="container mx-auto max-w-3xl px-4 pt-8">
        <div className="h-4 w-1/3 rounded bg-raised" />
        <div className="mt-3 h-7 w-24 rounded bg-raised" />
        <div className="mt-5 h-4 w-28 rounded bg-raised" />
        {[0, 1, 2].map((i) => (
          <div key={i} className="mt-6">
            <div className="h-3 w-40 rounded bg-raised" />
            <div className="mt-2 h-4 w-full rounded bg-raised" />
            <div className="mt-2 h-4 w-3/4 rounded bg-raised" />
          </div>
        ))}
      </div>
    </Page>
  );
}
