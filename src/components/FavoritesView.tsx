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
import type { FavoriteGroupData, FavoritesPageData } from "@/lib/favoritesPage";
import EpisodeArt from "@/components/EpisodeArt";
import { Poster, THUMB_POSTER_BOX } from "@/components/ui/Poster";
import { episodeHref, seasonHref, showHref } from "@/lib/routes";

// /history's switch labels, in its order.
const LABELS: Record<FavoriteKind, string> = { episode: "Episodes", season: "Seasons", show: "Shows" };

// House style (ListView): plain text controls at least 44px tall.
const buttonBase = "inline-flex min-h-11 items-center text-sm transition-colors disabled:opacity-50";

function toItem(f: Favorite): ReorderItem {
  const { title, caption } = favoriteLink(f);
  return { key: f.rkey, title, caption, posterUrl: f.posterUrl };
}

const quiet = "text-gray-400 hover:text-white";

/** A show's group (Seasons / Episodes views): the show as a quiet heading, its rows, "Show all N". */
function Group({ g, kind, allHref }: { g: FavoriteGroupData; kind: "season" | "episode"; allHref: string }) {
  const title = g.title ?? "Untitled";
  return (
    <section className="mt-6 first:mt-0">
      <h2 className="truncate text-sm font-semibold text-gray-300">
        <Link href={showHref(g.tmdbId)} prefetch={false} className="hover:text-white">
          {title}
        </Link>
      </h2>
      <ul className="mt-1">
        {g.rows.map(({ favorite: f, name, stillUrl }) =>
          kind === "episode" ? (
            <li key={f.rkey}>
              <Link
                href={episodeHref(f.tmdbId, f.season ?? 0, f.episode ?? 0)}
                prefetch={false}
                className="flex min-h-14 items-center gap-3 py-2"
              >
                <div className="w-24 shrink-0">
                  <EpisodeArt stillUrl={stillUrl ?? null} backdropUrl={null} posterUrl={f.posterUrl} sizes="96px" className="rounded" />
                </div>
                <p className="min-w-0 flex-1 truncate text-sm">
                  {`S${f.season}E${f.episode}`}
                  {name ? <span className="text-gray-400">{` · ${name}`}</span> : null}
                </p>
              </Link>
            </li>
          ) : (
            <li key={f.rkey}>
              <Link href={seasonHref(f.tmdbId, f.season ?? 0)} prefetch={false} className="flex min-h-14 items-center gap-3 py-2">
                <Poster url={f.posterUrl} box={THUMB_POSTER_BOX} sizes="40px" fallback={null} />
                <p className="min-w-0 flex-1 truncate text-sm">{f.season === 0 ? "Specials" : `Season ${f.season}`}</p>
              </Link>
            </li>
          ),
        )}
      </ul>
      {g.total > g.rows.length && (
        <Link href={allHref} scroll={false} prefetch={false} className={`${buttonBase} ${quiet}`}>
          Show all {g.total}
        </Link>
      )}
    </section>
  );
}

/**
 * The favorites page (own and other people's): ONE kind at a time, picked
 * with /history's title switch (TitleSwitch) among the kinds that have
 * favorites (no switch when there is only one kind), kept in `?kind=`.
 * Shows: a poster grid in the owner's order; on the own page "Edit" turns
 * it into a ReorderList (drag, "Move to top", remove). Seasons and
 * Episodes: grouped by show (newest group first; seasons with their
 * posters, episodes with their stills), paged by groups; no manual order
 * and no Edit there (the heart on the season / episode page removes one).
 */
export function FavoritesView({
  data,
  initialKind,
  limits,
  subtitle,
  editable,
  emptyText,
}: {
  data: FavoritesPageData;
  initialKind: FavoriteKind | null;
  limits: Record<FavoriteKind, number>;
  subtitle?: React.ReactNode;
  editable: boolean;
  emptyText: string;
}) {
  const router = useRouter();
  const { offered, shown: fallback } = kindsOf(data.totals, initialKind);
  const [picked, setPicked] = useState<FavoriteKind>(fallback);
  const kind = offered.includes(picked) ? picked : fallback;
  const [editing, setEditing] = useState(false);
  const items = kind === "show" ? data.shows : [];
  const grouped = kind === "show" ? null : data.groups[kind];

  function pick(k: FavoriteKind) {
    setPicked(k);
    setEditing(false);
    // The server renders each kind's rows (grouping, stills): navigate, in
    // place (no new history entry), so back and refresh keep the kind.
    router.replace(`${window.location.pathname}?${favoritesQuery(k, limits)}`, { scroll: false });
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
  const more =
    kind === "show"
      ? data.totals.show > data.shows.length
      : grouped !== undefined && grouped !== null && grouped.totalGroups > grouped.groups.length;
  const empty = kind === "show" ? items.length === 0 : !grouped || grouped.groups.length === 0;

  return (
    <>
      <TitleSwitch title="Favorites" options={options} value={kind} onChange={pick} ariaLabel="Show favorite" />
      {/* Under the title: whose (someone else's page) and Edit; the
          switch's labels hang down at the right on phones, so these stay left. */}
      <div className="flex min-h-11 items-center gap-4 pr-28 sm:pr-0">
        {subtitle}
        {editable &&
          kind === "show" &&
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
        {empty ? (
          <p className="text-sm text-gray-500">{data.totals[kind] > 0 ? "" : emptyText}</p>
        ) : grouped ? (
          grouped.groups.map((g) => (
            <Group
              key={g.tmdbId}
              g={g}
              kind={kind as "season" | "episode"}
              allHref={`?${favoritesQuery(kind, limits, null, g.tmdbId)}`}
            />
          ))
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
            className={`${buttonBase} mt-2 ${quiet}`}
          >
            Show more
          </Link>
        )}
      </div>
    </>
  );
}
