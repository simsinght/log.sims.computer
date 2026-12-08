import { notFound } from "next/navigation";
import { requireAgent } from "@/lib/requireAuth";
import { customList } from "@/lib/appview/readers";
import { isListRkey } from "@/lib/atproto/lists";
import { ListView } from "@/components/ListViews";

export const dynamic = "force-dynamic";

/** One custom list: name, count, its shows; rename/remove/delete behind "Edit". */
export default async function ListPage({ params }: { params: Promise<{ rkey: string }> }) {
  const { rkey } = await params;
  if (!isListRkey(rkey)) notFound();
  const agent = await requireAgent();
  const list = await customList(agent, rkey);
  if (!list) notFound();

  return (
    <div className="flex-1 bg-[#0a0a0a] text-[#ededed]">
      <div className="container mx-auto max-w-3xl px-4 pb-12 pt-8">
        <ListView key={list.rkey} list={list} />
      </div>
    </div>
  );
}
