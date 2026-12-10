import Link from "next/link";
import { Poster } from "@/components/ProfileRows";
import type { CustomList } from "@/lib/lists";
import { listHref } from "@/lib/routes";
import { HomeLabel } from "@/components/ListVisibility";

// How far each poster behind the front one sits up and to the right.
const STEP = 6;

/**
 * A custom list as a small stack of its newest posters (front = newest, up
 * to two more peeking out behind, dimmer), its name and its count under it.
 * An empty list is a bare frame. The whole tile links to the list.
 */
export function ListStack({
  posters,
  sizes = "96px",
  priority = false,
}: {
  posters: (string | null)[];
  sizes?: string;
  priority?: boolean;
}) {
  const [front, ...behind] = posters;
  const back = behind.slice(0, 2);
  const inset = STEP * 2;
  return (
    <div className="relative" style={{ paddingTop: inset, paddingRight: inset }}>
      {back
        .map((url, i) => ({ url, depth: i + 1 }))
        .reverse()
        .map(({ url, depth }) => (
          <div
            key={depth}
            aria-hidden
            className="absolute overflow-hidden rounded-md ring-1 ring-black"
            style={{
              top: inset - depth * STEP,
              right: inset - depth * STEP,
              width: `calc(100% - ${inset}px)`,
              opacity: depth === 1 ? 0.8 : 0.5,
            }}
          >
            <Poster url={url} sizes={sizes} />
          </div>
        ))}
      <div className="relative rounded-md ring-1 ring-black">
        {posters.length > 0 ? (
          <Poster url={front ?? null} sizes={sizes} priority={priority} />
        ) : (
          <div className="aspect-[2/3] w-full rounded-md bg-[#141414]" />
        )}
      </div>
    </div>
  );
}

export function countLabel(n: number): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? "show" : "shows"}`;
}

export default function ListTile({
  list,
  sizes,
  priority,
  linked = true,
  href,
}: {
  list: CustomList;
  sizes?: string;
  priority?: boolean;
  linked?: boolean;
  // Where the tile opens (default: your own list page); someone else's
  // list opens their read-only page.
  href?: string;
}) {
  const body = (
    <>
      <ListStack posters={list.posters} sizes={sizes} priority={priority} />
      <p className="mt-2 truncate text-sm leading-5" title={list.name}>
        {list.name}
      </p>
      <p className="truncate text-xs leading-4 text-gray-500">
        {countLabel(list.count)}
        <HomeLabel home={list.home} />
      </p>
    </>
  );
  if (!linked) return <div>{body}</div>;
  return (
    <Link href={href ?? listHref(list.rkey)} prefetch={false} className="block">
      {body}
    </Link>
  );
}
