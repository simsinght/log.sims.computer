export default function Loading() {
  return (
    <div className="flex-1 bg-[#0a0a0a] text-[#ededed]">
      <div className="container mx-auto max-w-2xl px-4 pb-12 pt-8">
        <h1 className="text-3xl font-bold tracking-tight">Find friends</h1>
        <ul aria-hidden className="mt-6 animate-pulse">
          {Array.from({ length: 4 }).map((_, i) => (
            <li key={i} className="flex min-h-14 items-center gap-3 py-1.5">
              <div className="h-10 w-10 rounded-full bg-[#1c1c1c]" />
              <div className="flex-1">
                <div className="h-3.5 w-32 rounded bg-[#1c1c1c]" />
                <div className="mt-2 h-3 w-24 rounded bg-[#1c1c1c]" />
              </div>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
