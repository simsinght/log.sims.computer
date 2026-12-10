import { requireAgent } from "@/lib/requireAuth";
import { customLists } from "@/lib/appview/readers";
import type { CustomList } from "@/lib/lists";
import ListTile from "@/components/ListTile";
import { NewList } from "@/components/ListViews";
import { getSession } from "@/lib/session";
import { listHomeAccess } from "@/lib/ownLists";

export const dynamic = "force-dynamic";

/** The account's custom lists, as poster-stack tiles, with "New list". */
export default async function ListsPage() {
  const agent = await requireAgent();
  let lists: CustomList[] = [];
  const homesP = getSession().then((session) => listHomeAccess(agent, session));
  try {
    lists = await customLists(agent);
  } catch {
    lists = [];
  }
  const homes = await homesP;

  return (
    <div className="flex-1 bg-[#0a0a0a] text-[#ededed]">
      <div className="container mx-auto max-w-3xl px-4 pb-12 pt-8">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-x-4">
          <h1 className="text-3xl font-bold tracking-tight">Lists</h1>
          <NewList homes={homes} />
        </div>
        {lists.length === 0 ? (
          <p className="text-sm text-gray-500">No lists yet. Make one here, or from any show page.</p>
        ) : (
          <ul className="grid grid-cols-3 gap-x-4 gap-y-6 sm:grid-cols-4">
            {lists.map((list, i) => (
              <li key={list.rkey}>
                <ListTile list={list} sizes="(max-width: 640px) 30vw, 160px" priority={i < 6} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
