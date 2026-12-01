export default function Loading() {
  return (
    <div className="flex-1 animate-pulse bg-[#0a0a0a] text-[#ededed]">
      <div className="hero-under-header h-48 w-full bg-[#141414] sm:h-64" />

      <div className="container mx-auto max-w-3xl px-4 pb-16">
        <div className="relative -mt-7">
          <div className="flex gap-4">
            <div className="aspect-[2/3] w-24 shrink-0 rounded-md bg-[#1c1c1c] sm:w-32" />
            <div className="min-w-0 flex-1 pt-2">
              <div className="h-7 w-2/3 rounded bg-[#1c1c1c]" />
              <div className="mt-3 h-4 w-28 rounded bg-[#1c1c1c]" />
              <div className="mt-2 h-3.5 w-36 rounded bg-[#141414]" />
            </div>
          </div>

          <div className="mt-4 space-y-2">
            <div className="h-3 w-full rounded bg-[#141414]" />
            <div className="h-3 w-11/12 rounded bg-[#141414]" />
            <div className="h-3 w-2/3 rounded bg-[#141414]" />
          </div>
        </div>

        <div className="mt-8 h-[54px] rounded-full bg-[#141414]" />
        <div className="-mx-4 mt-3 flex gap-3 overflow-hidden pl-4">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="w-24 shrink-0">
              <div className="aspect-[2/3] w-full rounded-md bg-[#1c1c1c]" />
              <div className="mt-2 h-3.5 w-3/4 rounded bg-[#1c1c1c]" />
              <div className="mt-1.5 h-3 w-1/2 rounded bg-[#141414]" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
