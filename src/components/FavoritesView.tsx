"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { Favorite, FavoriteKind } from "@/lib/favorites";
import { favoriteLink } from "@/components/favoriteItem";
import { FavoritesGrid } from "@/components/ProfileRows";
import { ReorderList, type ReorderItem } from "@/components/ReorderList";
import { sectionHeading } from "@/components/ui/headings";
import { PageTitle } from "@/components/ui/Page";
import { showToast } from "@/components/Toaster";
import { apiFetch, apiError } from "@/lib/client/apiFetch";

export interface FavoritesSectionData {
  kind: FavoriteKind;
  items: Favorite[];
  total: number;
  // "Show more" (the next page of this section), when there is more.
  moreHref: string | null;
}

const HEADINGS: Record<FavoriteKind, string> = { show: "Shows", season: "Seasons", episode: "Episodes" };

// House style (ListView): plain text controls at least 44px tall.
const buttonBase = "inline-flex min-h-11 items-center text-sm transition-colors disabled:opacity-50";

function toItem(f: Favorite): ReorderItem {
  const { title, caption } = favoriteLink(f);
  return { key: f.rkey, title, caption, posterUrl: f.posterUrl };
}

/**
 * The favorites page (own and other people's): Shows, Seasons, Episodes,
 * each only when it has any, each in its owner's order with its own "Show
 * more". On the own page, "Edit" (as on a list page) turns each section into
 * a ReorderList: drag or "Move to top" within the section (each kind has
 * its own order), remove with the X; "Done" goes back to the grids.
 */
export function FavoritesView({
  sections,
  subtitle,
  editable,
  emptyText,
}: {
  sections: FavoritesSectionData[];
  subtitle?: React.ReactNode;
  editable: boolean;
  emptyText: string;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const shown = sections.filter((s) => s.items.length > 0);

  async function remove(item: ReorderItem): Promise<boolean> {
    const f = sections.flatMap((s) => s.items).find((x) => x.rkey === item.key);
    if (!f) return false;
    const params = new URLSearchParams({ tmdbId: String(f.tmdbId) });
    if (f.season !== null) params.set("season", String(f.season));
    if (f.episode !== null) params.set("episode", String(f.episode));
    try {
      const res = await apiFetch(`/api/favorite?${params}`, { method: "DELETE" });
      if (!res.ok) throw await apiError(res, "Couldn't remove the favorite");
      router.refresh();
      return true;
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Couldn't remove the favorite", "warning");
      return false;
    }
  }

  function done() {
    setEditing(false);
    // The grids come back in the new order.
    router.refresh();
  }

  return (
    <>
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <PageTitle>Favorites</PageTitle>
          {subtitle}
        </div>
        {editable && shown.length > 0 &&
          (editing ? (
            <button key="done" type="button" onClick={done} className={`${buttonBase} -mr-1 shrink-0 px-1 font-semibold text-white`}>
              Done
            </button>
          ) : (
            <button
              key="edit"
              type="button"
              onClick={() => setEditing(true)}
              className={`${buttonBase} -mr-1 shrink-0 px-1 text-gray-400 hover:text-white`}
            >
              Edit
            </button>
          ))}
      </div>
      {shown.length === 0 ? (
        <p className="mt-6 text-sm text-gray-500">{emptyText}</p>
      ) : (
        shown.map((s) => (
          <section key={s.kind} aria-labelledby={`fav-${s.kind}`} className="mt-8 first-of-type:mt-6">
            <h2 id={`fav-${s.kind}`} className={`mb-3 ${sectionHeading}`}>
              {HEADINGS[s.kind]}
            </h2>
            {editing ? (
              <ReorderList
                items={s.items.map(toItem)}
                positioned={s.items.filter((f) => f.position !== null).length}
                endpoint="/api/favorite/order"
                label={HEADINGS[s.kind]}
                onRemove={remove}
                removeLabel="Remove from favorites:"
              />
            ) : (
              <FavoritesGrid favorites={s.items} />
            )}
            {s.moreHref && (
              <Link
                href={s.moreHref}
                scroll={false}
                prefetch={false}
                className={`${buttonBase} mt-2 text-gray-400 hover:text-white`}
              >
                Show more
              </Link>
            )}
          </section>
        ))
      )}
    </>
  );
}
