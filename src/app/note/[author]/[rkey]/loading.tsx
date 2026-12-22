import { Page } from "@/components/ui/Page";
import NavHold from "@/components/NavHold";

/** The note page while it loads: the show line, the author, a few lines of text. */
export default function Loading() {
  return (
    <Page pulse>
      <NavHold />
      <div aria-hidden className="container mx-auto max-w-2xl px-4 pt-6 sm:pt-8">
        <div className="h-6 w-1/2 rounded bg-raised" />
        <div className="mt-2 h-4 w-16 rounded bg-raised" />
        <div className="mt-6 flex items-center gap-2">
          <div className="h-7 w-7 rounded-full bg-raised" />
          <div className="h-4 w-28 rounded bg-raised" />
        </div>
        <div className="mt-3 h-4 w-full rounded bg-raised" />
        <div className="mt-2 h-4 w-4/5 rounded bg-raised" />
      </div>
    </Page>
  );
}
