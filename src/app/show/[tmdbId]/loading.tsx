import { Page } from "@/components/ui/Page";
import NavHold from "@/components/NavHold";
import { SHOW_HERO_BOX, SHOW_HERO_POSTER_BOX, SHOW_HERO_PULL, SHOW_HERO_TEXT_DROP } from "@/components/showHero";

export default function Loading() {
  return (
    <Page pulse>
      <NavHold />
      {/* The default header (page.tsx's "hero" layout, src/components/showHero.ts). */}
      <div className={`${SHOW_HERO_BOX} bg-surface`} />

      <div className="container mx-auto max-w-3xl px-4 pb-16">
        <div className={`relative ${SHOW_HERO_PULL}`}>
          <div className="flex items-start gap-4">
            <div className={SHOW_HERO_POSTER_BOX.replace("bg-gray-800", "bg-raised")} />
            <div className={`min-w-0 flex-1 ${SHOW_HERO_TEXT_DROP}`}>
              <div className="h-7 w-3/4 rounded bg-raised" />
              <div className="mt-3 h-4 w-32 rounded bg-raised" />
              <div className="mt-5 h-6 w-28 rounded bg-raised" />
            </div>
          </div>

          <div className="mt-4 space-y-2">
            <div className="h-4 w-full rounded bg-surface" />
            <div className="h-4 w-11/12 rounded bg-surface" />
            <div className="h-4 w-2/3 rounded bg-surface" />
          </div>
        </div>

        <div className="mt-8">
          <div className="mb-3 h-3 w-20 rounded bg-raised" />
          <div className="-mx-4 flex gap-2 overflow-hidden pl-4">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="w-[112px] shrink-0">
                <div className="aspect-[2/3] w-full rounded-md bg-raised" />
                <div className="mt-2 h-3.5 w-16 rounded bg-raised" />
                <div className="mt-1.5 h-3 w-20 rounded bg-surface" />
              </div>
            ))}
          </div>
        </div>
      </div>
    </Page>
  );
}
