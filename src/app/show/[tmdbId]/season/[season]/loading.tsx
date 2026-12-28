import { Page } from "@/components/ui/Page";
import NavHold from "@/components/NavHold";
import { SHOW_HERO_BOX, SHOW_HERO_POSTER_BOX, SHOW_HERO_PULL, SHOW_HERO_TEXT_DROP } from "@/components/showHero";

export default function Loading() {
  return (
    <Page pulse>
      <NavHold />
      {/* The default header (page.tsx's "hero", src/components/showHero.ts). */}
      <div className={`${SHOW_HERO_BOX} bg-surface`} />

      <div className="container mx-auto max-w-3xl px-4 pb-16">
        <div className={`relative ${SHOW_HERO_PULL}`}>
          <div className="flex items-start gap-4">
            <div className={SHOW_HERO_POSTER_BOX.replace("bg-gray-800", "bg-raised")} />
            <div className={`min-w-0 flex-1 ${SHOW_HERO_TEXT_DROP}`}>
              <div className="h-4 w-24 rounded bg-raised" />
              <div className="mt-2.5 h-7 w-32 rounded bg-raised" />
              <div className="mt-2.5 h-4 w-32 rounded bg-surface" />
            </div>
          </div>

          <div className="mt-4 space-y-2">
            <div className="h-3 w-full rounded bg-surface" />
            <div className="h-3 w-11/12 rounded bg-surface" />
            <div className="h-3 w-2/3 rounded bg-surface" />
          </div>
        </div>

        <div className="mt-6 divide-y divide-gray-800/70">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="flex items-center gap-3 py-2.5">
              <div className="aspect-video w-24 shrink-0 rounded bg-raised sm:w-28" />
              <div className="min-w-0 flex-1">
                <div className="h-4 w-3/4 rounded bg-raised" />
                <div className="mt-2 h-3 w-20 rounded bg-surface" />
              </div>
              <div className="h-5 w-5 shrink-0 rounded bg-raised" />
            </div>
          ))}
        </div>
      </div>
    </Page>
  );
}
