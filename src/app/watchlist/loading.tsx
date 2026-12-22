import { Page, PageTitle } from "@/components/ui/Page";
import NavHold from "@/components/NavHold";

export default function Loading() {
  return (
    <Page>
      <NavHold />
      <div className="container mx-auto max-w-6xl px-4 pb-12 pt-8">
        <div className="mb-8">
          <PageTitle>Watchlist</PageTitle>
          <p className="mt-1 text-gray-400">Shows to watch next.</p>
        </div>

        <div className="grid animate-pulse grid-cols-3 gap-4 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6">
          {Array.from({ length: 12 }).map((_, i) => (
            <div
              key={i}
              className="aspect-[2/3] w-full rounded-md bg-surface"
            />
          ))}
        </div>
      </div>
    </Page>
  );
}
