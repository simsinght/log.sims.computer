import Image from "next/image";
import { PosterRowSection, POSTER_ROW_SECTION_GAP } from "@/components/PosterRow";
import { friendsWhat } from "@/lib/friends/feed";
import Link from "next/link";
import { episodeHref, profileHref, showHref } from "@/lib/routes";
import { initials } from "@/lib/format";

/** What the row needs per item (src/lib/friends/server.ts FriendsRowItem). */
export interface FriendsRowEntry {
  tmdbId: number;
  season: number;
  episode: number;
  episodes: number;
  createdMs: number;
  name: string;
  /** The author's DID and handle: their name links to their profile. */
  did: string;
  handle: string | null;
  avatar: string | null;
  title: string;
  stillUrl: string | null;
  backdropUrl: string | null;
  posterUrl: string | null;
}

export function Avatar({ url, name }: { url: string | null; name: string }) {
  return (
    <span className="relative inline-flex h-4 w-4 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#2a2a2a] text-[8px] font-semibold leading-none text-gray-300">
      {url ? (
        <Image src={url} alt="" fill sizes="16px" loading="lazy" className="object-cover" />
      ) : (
        <span aria-hidden>{initials(name).slice(0, 1)}</span>
      )}
    </span>
  );
}

/**
 * The home's Following row: recent logs by people the viewer follows on
 * tvlog (src/lib/friends; not "Friends", which on tvlog means mutual
 * follows), the compact Discover row's sibling (PosterRow,
 * shape="still": items are episodes, so 16:9 art): the episode's still (the
 * show's backdrop or poster when there is none; a run shows its newest
 * episode's), then two single lines — who (avatar + name) and what ("S1E4
 * Severance", "3 eps Severance"). No time: it would crowd the name. One
 * episode opens that episode; a run opens the show; the name opens the
 * author's profile (/profile/<handle>). Nothing to show: no section at all.
 */
export default function FriendsRow({
  items,
  first = false,
}: {
  items: FriendsRowEntry[];
  // The top of the page (no Discover row above it): no top gap.
  first?: boolean;
}) {
  return (
    <PosterRowSection
      id="following"
      heading="Following"
      shape="still"
      eager={3}
      className={first ? "" : POSTER_ROW_SECTION_GAP}
      data-following
      items={items.map((it, i) => {
        const what = friendsWhat(it);
        return {
          key: `${it.tmdbId}-${it.createdMs}-${i}`,
          href: it.episodes > 1 ? showHref(it.tmdbId) : episodeHref(it.tmdbId, it.season, it.episode),
          posterUrl: it.posterUrl,
          stillUrl: it.stillUrl,
          backdropUrl: it.backdropUrl,
          label: `${it.name}: ${it.title}, ${what}`,
          byline: (
            <Link
              href={profileHref(it.handle ?? it.did)}
              prefetch={false}
              className="flex h-4 items-center gap-1 text-xs leading-4 text-gray-400 hover:text-gray-200"
            >
              <Avatar url={it.avatar} name={it.name} />
              <span className="min-w-0 truncate">{it.name}</span>
            </Link>
          ),
          caption: (
            <p className="h-4 truncate text-xs leading-4 text-gray-200">
              <span className="text-gray-500">{what}</span> {it.title}
            </p>
          ),
        };
      })}
    />
  );
}
