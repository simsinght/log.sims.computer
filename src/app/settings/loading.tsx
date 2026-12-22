import { Page, PageTitle } from "@/components/ui/Page";
import NavHold from "@/components/NavHold";

export default function Loading() {
  return (
    <Page>
      <NavHold />
      <div className="container mx-auto max-w-2xl px-4 pb-12 pt-8">
        <PageTitle>Settings</PageTitle>
        <div className="mt-8 animate-pulse space-y-6">
          {Array.from({ length: 2 }).map((_, i) => (
            <div
              key={i}
              className="rounded-lg border border-gray-800 bg-surface p-5"
            >
              <div className="h-3 w-32 rounded bg-raised" />
              <div className="mt-5 h-3.5 w-3/4 rounded bg-raised" />
              <div className="mt-3 h-3.5 w-1/2 rounded bg-raised" />
              <div className="mt-6 h-9 w-36 rounded-full bg-raised" />
            </div>
          ))}
        </div>
      </div>
    </Page>
  );
}
