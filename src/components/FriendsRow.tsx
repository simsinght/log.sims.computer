import Image from "next/image";
import Link from "next/link";
import EpisodeArt from "@/components/EpisodeArt";
import { RowEnd, rowClass, sectionHeading } from "@/components/ProfileRows";
import { friendsWhat } from "@/lib/friends/feed";
import { episodeHref, showHref } from "@/lib/routes";
import { initials } from "@/lib/format";

/** What the row needs per item (src/lib/friends/server.ts FriendsRowItem). */
export interface FriendsRowEntry {
  tmdbId: number;
  season: number;
  episode: number;
  episodes: number;
  createdMs: number;
  name: string;
  avatar: string | null;
  title: string;
  stillUrl: string | null;
  backdropUrl: string | null;
  posterUrl: string | null;
}

// Items are episodes, so 16:9 art (like the Next up cards) rather than a
// poster: ~2.5 visible on a 402pt phone, and shorter than the Discover row.
const CARD_WIDTH = "w-[146px]";

function Avatar({ url, name }: { url: string | null; name: string }) {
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
 * The home's Friends row: recent logs by people the viewer follows on
 * Bluesky (src/lib/friends), compact like the Discover row: the episode's
 * 16:9 still (show backdrop or poster when there is none), then two single
 * lines — who (avatar + name), and what ("S1E4 Severance", "3 eps
 * Severance"; a run shows its newest episode's still). No time: it would
 * crowd the name.
 * One episode opens that episode; a run of episodes opens the show. Nothing
 * to show: no section at all.
 */
export default function FriendsRow({
  items,
  first = false,
}: {
  items: FriendsRowEntry[];
  // The top of the page (no Discover row above it): no top margin.
  first?: boolean;
}) {
  if (items.length === 0) return null;
  return (
    <section aria-labelledby="friends-heading" data-friends className={first ? undefined : "mt-6"}>
      <h2 id="friends-heading" className={`mb-3 ${sectionHeading}`}>
        Friends
      </h2>
      <ul
        tabIndex={0}
        aria-labelledby="friends-heading"
        className={`${rowClass} focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/40`}
      >
        {items.map((it, i) => {
          const what = friendsWhat(it);
          const href =
            it.episodes > 1 ? showHref(it.tmdbId) : episodeHref(it.tmdbId, it.season, it.episode);
          return (
            <li key={`${it.tmdbId}-${it.createdMs}-${i}`} className={`${CARD_WIDTH} shrink-0 snap-start`}>
              <Link
                href={href}
                prefetch={false}
                aria-label={`${it.name}: ${it.title}, ${what}`}
                className="block"
              >
                <EpisodeArt
                  stillUrl={it.stillUrl}
                  backdropUrl={it.backdropUrl}
                  posterUrl={it.posterUrl}
                  sizes="146px"
                  className="rounded-md"
                />
                <p className="mt-1.5 flex h-4 items-center gap-1 text-xs leading-4 text-gray-400">
                  <Avatar url={it.avatar} name={it.name} />
                  <span className="min-w-0 truncate">{it.name}</span>
                </p>
                <p className="mt-0.5 h-4 truncate text-xs leading-4 text-gray-200">
                  <span className="text-gray-500">{what}</span> {it.title}
                </p>
              </Link>
            </li>
          );
        })}
        <RowEnd />
      </ul>
    </section>
  );
}
