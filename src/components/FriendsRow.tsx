"use client";

import { useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { PosterRowSection, POSTER_ROW_SECTION_GAP, type PosterRowItem } from "@/components/PosterRow";
import { CloseIcon } from "@/components/ui/icons/CloseIcon";
import { SeeAll } from "@/components/ProfileRows";
import { BINGE_DRAWN, activityAnchor, friendsWhat } from "@/lib/friends/feed";
import { apiFetch } from "@/lib/client/apiFetch";
import { profileHref } from "@/lib/routes";
import { initials } from "@/lib/format";
import type { Suggestion } from "@/lib/friends/core";
import type { HomeRowItem } from "@/lib/friends/server";
import ActivityGlyphs from "@/components/ActivityGlyphs";
import BingeBadge from "@/components/BingeBadge";
import type { BingeLevel } from "@/lib/showStats";
import { HeartIcon } from "@/components/ui/icons/HeartIcon";

/** What the row needs per item (src/lib/friends/server.ts HomeRowItem). */
export type FriendsRowEntry = HomeRowItem;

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

// A suggested person's tile: narrow, so several fit before the first card.
const TILE_WIDTH = "w-[88px]";

/** The tile's quiet line: why they are here. */
function captionFor(p: Suggestion): string {
  return p.followsYou ? "Follows you" : p.justJoined ? "Just joined" : "On tvlog";
}

/**
 * The home's one social row, "Activity" (src/lib/friends). First, small
 * round tiles announcing people on tvlog the viewer doesn't follow yet (who
 * follow them on tvlog, and, only if they said yes, their Bluesky follows):
 * the avatar, the name and a quiet "Just joined" / "On tvlog" / "Follows
 * you"; the whole tile opens their profile (where the Follow control is), a
 * small x hides it; never their activity. A tile is a one-shot announcement:
 * opened or hidden, it is gone for good, and it expires 7 days after it was first shown (Find
 * friends still lists everyone). Then recent logs by people the viewer
 * follows on tvlog (not Bluesky): the episode's still (backdrop or poster
 * when there is none; a run shows its newest episode's, or another of its
 * episodes' when the card beside it already shows that picture:
 * friends/feed.ts spreadImages), the author (avatar
 * + name, to their profile) and what ("S1E4 Severance", "3 eps Severance");
 * one episode opens that episode, a run the show.
 *
 * One heading, "Activity", whatever the row holds (new people and what the
 * people you follow are watching). Nothing to show: no
 * section at all.
 */
export default function FriendsRow({
  items,
  people = [],
  first = false,
  bingeDrawn = BINGE_DRAWN,
}: {
  // History's drawn binge word (BingeBadge), else the plain word.
  bingeDrawn?: boolean;
  items: FriendsRowEntry[];
  people?: Suggestion[];
  // The top of the page (no Discover row above it): no top gap.
  first?: boolean;
}) {
  // Opening a tile is pressing it: that tile never shows again (server-side;
  // keepalive so the navigation doesn't cancel the request).
  function pressed(did: string) {
    void apiFetch("/api/suggestions/dismiss", { method: "POST", json: { did }, keepalive: true }).catch(() => {});
  }

  const [hidden, setHidden] = useState<Set<string>>(new Set());
  function hide(did: string) {
    setHidden((s) => new Set(s).add(did));
    pressed(did);
  }

  const tiles: PosterRowItem[] = people.filter((p) => !hidden.has(p.did)).map((p) => ({
    key: `person-${p.did}`,
    href: profileHref(p.handle ?? p.did),
    posterUrl: null,
    label: `${p.name}, ${captionFor(p)}`,
    width: TILE_WIDTH,
    onOpen: () => pressed(p.did),
    // Hide without opening: a 20px x on the circle's top-right edge, in a
    // 32px target that sits mostly outside the circle (the avatar stays the link).
    overlay: (
      <button
        type="button"
        onClick={() => hide(p.did)}
        aria-label={`Hide ${p.name}`}
        className="absolute left-[58px] top-0 z-10 flex h-8 w-8 items-center justify-center"
      >
        <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[#2a2a2a] text-gray-300 ring-2 ring-background">
          <CloseIcon className="h-3 w-3" strokeWidth={2.5} />
        </span>
      </button>
    ),
    // A circle, centred in the stills' 82px image band so the row holds.
    art: (
      <span className="flex h-[82px] items-center justify-center">
        <span className="relative flex h-[68px] w-[68px] items-center justify-center overflow-hidden rounded-full bg-raised text-xl font-semibold text-gray-500">
          {p.avatar ? (
            <Image src={p.avatar} alt="" fill sizes="68px" loading="lazy" className="object-cover" />
          ) : (
            <span aria-hidden>{initials(p.name).slice(0, 1)}</span>
          )}
        </span>
      </span>
    ),
    caption: (
      <span className="block text-center">
        <span className="block h-4 truncate text-xs leading-4 text-gray-400">{p.name}</span>
        <span className="block h-4 truncate text-xs leading-4 text-gray-500">{captionFor(p)}</span>
      </span>
    ),
  }));

  const byline = (it: { did: string; handle: string | null; avatar: string | null; name: string }, aboveFire = false) => (
    <Link
      href={profileHref(it.handle ?? it.did)}
      prefetch={false}
      // A binge drawing on the caption below may rise into this line: the name stays on top.
      className={`flex h-4 items-center gap-1 text-xs leading-4 text-gray-400 hover:text-gray-200 ${aboveFire ? "relative z-10" : ""}`}
    >
      <Avatar url={it.avatar} name={it.name} />
      <span className="min-w-0 truncate">{it.name}</span>
    </Link>
  );

  // Every card opens its entry on /activity (the person and the episode are
  // easy to reach there); the small name keeps linking to the profile.
  const cards: PosterRowItem[] = items.map((it, i) => {
    if (it.kind === "favorite") {
      const sj = it.subject;
      const label =
        it.count > 1
          ? `${it.count} favorites`
          : sj.episode !== null
            ? `S${sj.season}E${sj.episode} ${sj.title}`
            : sj.season !== null
              ? `Season ${sj.season} ${sj.title}`
              : sj.title;
      return {
        key: `fav-${it.key}-${i}`,
        href: `/activity#${activityAnchor(it.key)}`,
        posterUrl: sj.posterUrl,
        stillUrl: sj.stillUrl,
        backdropUrl: sj.backdropUrl,
        label: `${it.name} favorited ${label}`,
        byline: byline(it),
        caption: (
          <p className="flex h-4 items-center gap-1 text-xs leading-4 text-gray-200">
            <HeartIcon filled className="h-3 w-3 shrink-0 text-gray-500" />
            <span className="min-w-0 truncate">{label}</span>
          </p>
        ),
      };
    }
    const what = friendsWhat(it);
    // A binge (unitBingeLevel) leads the caption as History's binge word,
    // drawn (BingeBadge, outside its line box, so outside the truncating
    // span), unless the card already says what it finished.
    const binge = !it.runLabel && (it.binge ?? 0) > 0 ? (it.binge as BingeLevel) : 0;
    return {
      key: `${it.tmdbId}-${it.createdMs}-${i}`,
      href: `/activity#${activityAnchor(it.key)}`,
      posterUrl: it.posterUrl,
      stillUrl: it.stillUrl,
      backdropUrl: it.backdropUrl,
      label: `${it.name}: ${it.title}, ${binge ? "binged " : ""}${what}`,
      byline: byline(it, binge > 0 && bingeDrawn),
      caption: (
        <p className="flex h-4 items-center gap-1.5 text-xs leading-4 text-gray-200">
          {binge > 0 && (
            <span className="shrink-0 whitespace-nowrap text-gray-500">{bingeDrawn ? <BingeBadge level={binge} /> : "binged"}</span>
          )}
          <span className="min-w-0 truncate">
            <span className="text-gray-500">{what}</span> {it.title}
          </span>
          <ActivityGlyphs flags={it.flags} />
        </p>
      ),
    };
  });

  return (
    <PosterRowSection
      id="activity"
      heading="Activity"
      action={items.length > 0 ? <SeeAll href="/activity" /> : undefined}
      shape="still"
      eager={3}
      className={first ? "" : POSTER_ROW_SECTION_GAP}
      data-activity
      items={[...tiles, ...cards]}
    />
  );
}
