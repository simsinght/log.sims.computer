"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { Favorite, FavoriteKind } from "@/lib/favorites";
import { favoriteLink } from "@/components/favoriteItem";
import { FavoritesGrid } from "@/components/ProfileRows";
import { ReorderList, type ReorderItem } from "@/components/ReorderList";
import TitleSwitch, { type SwitchOption } from "@/components/TitleSwitch";
import { showToast } from "@/components/Toaster";
import { apiFetch, apiError } from "@/lib/client/apiFetch";
import { favoritesQuery, kindsOf } from "@/lib/favoritesPaging";

export interface FavoritesSectionData {
  kind: FavoriteKind;
  items: Favorite[];
  total: number;
}

// /history's switch labels, in its order.
const LABELS: Record<FavoriteKind, string> = { episode: "Episodes", season: "Seasons", show: "Shows" };

// House style (ListView): plain text controls at least 44px tall.
const buttonBase = "inline-flex min-h-11 items-center text-sm transition-colors disabled:opacity-50";

function toItem(f: Favorite): ReorderItem {
  const { title, caption } = favoriteLink(f);
  return { key: f.rkey, title, caption, posterUrl: f.posterUrl };
}

/**
 * The favorites page (own and other people's): ONE kind at a time, picked
 * with /history's title switch (TitleSwitch) among the kinds that have
 * favorites (no switch when there is only one kind), kept in `?kind=`.
 * Each kind in its owner's order with its own "Show more" (`?shows=` /
 * `?seasons=` / `?episodes=`). On the own page, "Edit" turns the shown kind
 * into a ReorderList (drag, "Move to top", remove); "Done" goes back to the
 * grid. Switching kinds leaves Edit.
 */
export function FavoritesView({
  sections,
  initialKind,
  limits,
  subtitle,
  editable,
  emptyText,
}: {
  sections: FavoritesSectionData[];
  initialKind: FavoriteKind | null;
  limits: Record<FavoriteKind, number>;
  subtitle?: React.ReactNode;
  editable: boolean;
  emptyText: string;
}) {
  const router = useRouter();
  const totals = { show: 0, season: 0, episode: 0 } as Record<FavoriteKind, number>;
  for (const s of sections) totals[s.kind] = s.total;
  const { offered, shown: fallback } = kindsOf(totals, initialKind);
  const [picked, setPicked] = useState<FavoriteKind>(fallback);
  const kind = offered.includes(picked) ? picked : fallback;
  const [editing, setEditing] = useState(false);
  const section = sections.find((s) => s.kind === kind);
  const items = section?.items ?? [];

  function pick(k: FavoriteKind) {
    setPicked(k);
    setEditing(false);
    // Back and refresh keep the kind (no navigation, no new history entry).
    try {
      window.history.replaceState(window.history.state, "", `${window.location.pathname}?${favoritesQuery(k, limits)}`);
    } catch {}
  }

  // A fresh server render at this kind's URL (router.refresh would bring
  // back the URL the router last navigated to, losing a switch made since).
  function reload() {
    router.replace(`${window.location.pathname}?${favoritesQuery(kind, limits)}`, { scroll: false });
  }

  async function remove(item: ReorderItem): Promise<boolean> {
    const f = items.find((x) => x.rkey === item.key);
    if (!f) return false;
    const params = new URLSearchParams({ tmdbId: String(f.tmdbId) });
    if (f.season !== null) params.set("season", String(f.season));
    if (f.episode !== null) params.set("episode", String(f.episode));
    try {
      const res = await apiFetch(`/api/favorite?${params}`, { method: "DELETE" });
      if (!res.ok) throw await apiError(res, "Couldn't remove the favorite");
      reload();
      return true;
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Couldn't remove the favorite", "warning");
      return false;
    }
  }

  const options: SwitchOption<FavoriteKind>[] = offered.map((k) => ({ v: k, label: LABELS[k] }));
  const more = section !== undefined && section.total > section.items.length;

  return (
    <>
      <TitleSwitch title="Favorites" options={options} value={kind} onChange={pick} ariaLabel="Show favorite" />
      {/* Under the title: whose (someone else's page) and Edit; the
          switch's labels hang down at the right on phones, so these stay left. */}
      <div className="flex min-h-11 items-center gap-4 pr-28 sm:pr-0">
        {subtitle}
        {editable &&
          items.length > 0 &&
          (editing ? (
            <button
              key="done"
              type="button"
              onClick={() => {
                setEditing(false);
                // The grid comes back in the new order.
                reload();
              }}
              className={`${buttonBase} -ml-1 px-1 font-semibold text-white`}
            >
              Done
            </button>
          ) : (
            <button
              key="edit"
              type="button"
              onClick={() => setEditing(true)}
              className={`${buttonBase} -ml-1 px-1 text-gray-400 hover:text-white`}
            >
              Edit
            </button>
          ))}
      </div>
      <div className="mt-4">
        {items.length === 0 ? (
          <p className="text-sm text-gray-500">{emptyText}</p>
        ) : editing ? (
          <ReorderList
            key={kind}
            items={items.map(toItem)}
            positioned={items.filter((f) => f.position !== null).length}
            endpoint="/api/favorite/order"
            label={LABELS[kind]}
            onRemove={remove}
            removeLabel="Remove from favorites:"
          />
        ) : (
          <FavoritesGrid favorites={items} />
        )}
        {more && (
          <Link
            href={`?${favoritesQuery(kind, limits, kind)}`}
            scroll={false}
            prefetch={false}
            className={`${buttonBase} mt-2 text-gray-400 hover:text-white`}
          >
            Show more
          </Link>
        )}
      </div>
    </>
  );
}
