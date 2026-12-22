import { Page, PageTitle } from "@/components/ui/Page";
import NavHold from "@/components/NavHold";

export default function Loading() {
  return (
    <Page>
      <NavHold />
      <div className="container mx-auto max-w-2xl px-4 pb-12 pt-8">
        <PageTitle>Find friends</PageTitle>
        <ul aria-hidden className="mt-6 animate-pulse">
          {Array.from({ length: 4 }).map((_, i) => (
            <li key={i} className="flex min-h-14 items-center gap-3 py-1.5">
              <div className="h-10 w-10 rounded-full bg-raised" />
              <div className="flex-1">
                <div className="h-3.5 w-32 rounded bg-raised" />
                <div className="mt-2 h-3 w-24 rounded bg-raised" />
              </div>
            </li>
          ))}
        </ul>
      </div>
    </Page>
  );
}
