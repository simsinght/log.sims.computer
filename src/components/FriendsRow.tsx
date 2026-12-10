"use client";

import { useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { PosterRowSection, POSTER_ROW_SECTION_GAP, type PosterRowItem } from "@/components/PosterRow";
import { CloseIcon } from "@/components/ui/icons/CloseIcon";
import { friendsWhat } from "@/lib/friends/feed";
import { apiFetch } from "@/lib/client/apiFetch";
import { episodeHref, profileHref, showHref } from "@/lib/routes";
import { initials } from "@/lib/format";
import type { Suggestion } from "@/lib/friends/core";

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

// A suggested person's tile: a square as tall as the 16:9 stills (82px), so
// the row's baseline holds.
const SQUARE_WIDTH = "w-[82px]";

const toggle = (set: Set<string>, did: string, on: boolean) => {
  const next = new Set(set);
  if (on) next.add(did);
  else next.delete(did);
  return next;
};

/**
 * The home's one social row, "Following" (src/lib/friends). First,
 * suggested people (on tvlog, not followed yet: who follow the viewer on
 * tvlog, and, only if they said yes, their Bluesky follows): square tiles of
 * their avatar, the name under it (to their profile) and a Follow text
 * action, a small x; never their activity. A square is a one-shot nudge:
 * pressed in any way (opened, Follow, x) it is gone for good, and it expires
 * 7 days after it was first shown (Find friends still lists everyone). Then recent logs by people the viewer follows on tvlog (not
 * Bluesky): the episode's still (backdrop or poster when there is none; a
 * run shows its newest episode's), the author (avatar + name, to their
 * profile) and what ("S1E4 Severance", "3 eps Severance"); one episode opens
 * that episode, a run the show.
 *
 * One heading, "Following", whatever the row holds. Nothing to show: no
 * section at all. Following someone refreshes the
 * page: their tile goes, their activity joins the row once caught up.
 */
export default function FriendsRow({
  items,
  people = [],
  first = false,
}: {
  items: FriendsRowEntry[];
  people?: Suggestion[];
  // The top of the page (no Discover row above it): no top gap.
  first?: boolean;
}) {
  const router = useRouter();
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [followed, setFollowed] = useState<Set<string>>(new Set());

  // Pressed in any way (opened, followed, hidden): that square never shows
  // again (server-side; keepalive so an opening navigation doesn't cancel it).
  function pressed(did: string) {
    void apiFetch("/api/suggestions/dismiss", { method: "POST", json: { did }, keepalive: true }).catch(() => {});
  }

  async function follow(did: string) {
    pressed(did);
    setFollowed((s) => toggle(s, did, true));
    try {
      const res = await apiFetch("/api/follow", { method: "PUT", json: { did } });
      if (!res.ok) throw new Error();
      router.refresh();
    } catch {
      setFollowed((s) => toggle(s, did, false));
    }
  }

  async function dismiss(did: string) {
    setHidden((s) => toggle(s, did, true));
    try {
      const res = await apiFetch("/api/suggestions/dismiss", { method: "POST", json: { did } });
      if (!res.ok) throw new Error();
    } catch {
      setHidden((s) => toggle(s, did, false));
    }
  }

  const squares: PosterRowItem[] = people
    .filter((p) => !hidden.has(p.did))
    .map((p) => {
      const profile = profileHref(p.handle ?? p.did);
      const isFollowed = followed.has(p.did);
      return {
        key: `person-${p.did}`,
        href: profile,
        posterUrl: null,
        label: p.name,
        width: SQUARE_WIDTH,
        onOpen: () => pressed(p.did),
        art: (
          <span className="relative flex aspect-square w-full items-center justify-center overflow-hidden rounded-md bg-raised text-2xl font-semibold text-gray-500">
            {p.avatar ? (
              <Image src={p.avatar} alt="" fill sizes="82px" loading="lazy" className="object-cover" />
            ) : (
              <span aria-hidden>{initials(p.name).slice(0, 1)}</span>
            )}
          </span>
        ),
        overlay: (
          <button
            type="button"
            onClick={() => void dismiss(p.did)}
            aria-label={`Hide ${p.name}`}
            className="flex h-8 w-8 items-center justify-center"
          >
            <span className="flex h-5 w-5 items-center justify-center rounded-full bg-black/60 text-gray-300">
              <CloseIcon className="h-3 w-3" strokeWidth={2.5} />
            </span>
          </button>
        ),
        under: (
          <>
            <Link
              href={profile}
              prefetch={false}
              tabIndex={-1}
              aria-hidden
              onClick={() => pressed(p.did)}
              className="block h-4 truncate text-xs leading-4 text-gray-400 hover:text-gray-200"
            >
              {p.name}
            </Link>
            <button
              type="button"
              onClick={() => void follow(p.did)}
              disabled={isFollowed}
              aria-label={isFollowed ? `Following ${p.name}` : `Follow ${p.name}`}
              className={`block h-4 text-xs font-semibold leading-4 ${isFollowed ? "text-gray-500" : "text-white hover:text-gray-300"}`}
            >
              {isFollowed ? "Following" : "Follow"}
            </button>
          </>
        ),
      };
    });

  const cards: PosterRowItem[] = items.map((it, i) => {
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
  });

  return (
    <PosterRowSection
      id="following"
      heading="Following"
      shape="still"
      eager={3}
      className={first ? "" : POSTER_ROW_SECTION_GAP}
      data-following
      items={[...squares, ...cards]}
    />
  );
}
