"use client";

import { useEffect, useMemo, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { PosterRowSection, POSTER_ROW_SECTION_GAP, type PosterRowItem } from "@/components/PosterRow";
import { CloseIcon } from "@/components/ui/icons/CloseIcon";
import { SeeAll } from "@/components/ProfileRows";
import { BINGE_DRAWN, activityAnchor, cardBinge, cardWhat } from "@/lib/friends/feed";
import { apiFetch } from "@/lib/client/apiFetch";
import { profileHref } from "@/lib/routes";
import { initials } from "@/lib/format";
import type { Suggestion } from "@/lib/friends/core";
import type { HomeRowItem } from "@/lib/friends/server";
import ActivityGlyphs from "@/components/ActivityGlyphs";
import BingeBadge from "@/components/BingeBadge";
import { HeartIcon } from "@/components/ui/icons/HeartIcon";
import { BookmarkIcon } from "@/components/ui/icons/BookmarkIcon";
import EpisodeArt from "@/components/EpisodeArt";
import { POSTER_ROW_STILL_SIZES } from "@/components/PosterRow";
import { SE_FACE, TileTitle } from "@/components/NextUpTile";
import { shownEpisodeTitle } from "@/lib/episodeTitle";
import { ACTIVITY_LOGO } from "@/lib/logoSize";
import { useActivityHold, type ActivityHoldSubject } from "@/components/ActivityMenu";
import { holdTouchGuard } from "@/components/HoldMenu";
import type { ShowLogo } from "@/lib/showLogo";

/**
 * What the row needs per item (src/lib/friends/server.ts HomeRowItem), and
 * the show's title logo when the server already knew it (src/app/page.tsx,
 * showLogo.ts peekShowLogo).
 */
export type FriendsRowEntry = HomeRowItem & { logo?: ShowLogo };


/**
 * A card's picture in the "logo" look: the still, the show hero's gradient
 * at its foot, the title logo (or the show's name, bold) on it, as Next up's
 * tiles (NextUpTile, TileTitle).
 */
function LogoStill({
  tmdbId,
  title,
  logo,
  stillUrl,
  backdropUrl,
  posterUrl,
  priority,
}: {
  tmdbId: number;
  title: string;
  logo?: ShowLogo;
  stillUrl: string | null;
  backdropUrl: string | null;
  posterUrl: string | null;
  priority: boolean;
}) {
  return (
    <span className="relative block overflow-hidden rounded-md">
      <EpisodeArt stillUrl={stillUrl} backdropUrl={backdropUrl} posterUrl={posterUrl} sizes={POSTER_ROW_STILL_SIZES} priority={priority} />
      <span
        aria-hidden
        className="pointer-events-none absolute inset-x-0 bottom-0 h-3/4 bg-gradient-to-t from-background via-background/40 to-transparent"
      />
      <span className="absolute inset-x-0 bottom-0 px-2 pb-1.5">
        <TileTitle title={title} logo={logo} tmdbId={tmdbId} sizing={ACTIVITY_LOGO} height={18} textClass="text-sm font-semibold leading-tight text-white" lines={2} />
      </span>
    </span>
  );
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

// A suggested person's tile: narrow, so several fit before the first card.
const TILE_WIDTH = "w-[88px]";

/**
 * Every card's second line. A single episode's: its title alone, at the
 * card's left edge, cut with an ellipsis at the card's width, in Next up's
 * episode-title colour. Every other card (and a missing or stand-in title):
 * the same 18px left empty, so the strip is always one height and nothing
 * moves when a single episode arrives.
 */
function episodeTitleLine(title: string | null | undefined, episode: number | null) {
  const shown = shownEpisodeTitle(title, episode);
  if (!shown) return <span aria-hidden className="mt-0.5 block h-4" />;
  return (
    <span data-episode-title className="mt-0.5 block truncate text-xs leading-4 text-gray-300">
      {shown}
    </span>
  );
}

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
 * one episode opens that episode, a run the show. Favorites and public
 * Watchlist adds are cards too: the heart or the bookmark, then the part
 * ("S2E4", "Season 2", nothing for a show) or the count ("3 favorites",
 * "3 shows").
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
  known = [],
}: {
  // Shows the viewer has logged or shelved (the hold menu offers "Add to
  // watchlist" for the others).
  known?: number[];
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

  const knownSet = useMemo(() => new Set(known), [known]);
  const hold = useActivityHold(knownSet);
  // The page stays put under a finger dragging from a held card to a row of the menu (HoldMenu).
  const hasCards = items.length > 0;
  useEffect(() => {
    if (!hasCards) return;
    const row = document.querySelector<HTMLElement>("[data-activity]");
    return row ? (holdTouchGuard(row) ?? undefined) : undefined;
  }, [hasCards]);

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

  /**
   * A card's one line under the picture: the person (avatar and name, to
   * their profile), then what they did (to the entry on /activity) and the
   * glyphs, right after it. The name takes all the room the rest doesn't
   * need and is the only thing that gives way (down to about 2.5rem, then
   * an ellipsis) when the line is full; "4 eps" / "Season 2" / "S2E4" and
   * the glyphs never truncate. One 16px line whatever the name holds (emoji
   * included: fixed and clipped). A single episode's title is a second
   * line (episodeTitleLine), never on this one.
   */
  const line = (
    it: { did: string; handle: string | null; avatar: string | null; name: string },
    what: React.ReactNode,
  ) => (
    <div className="flex h-4 min-w-0 items-center gap-1.5 overflow-hidden text-xs leading-4">
      <Link
        href={profileHref(it.handle ?? it.did)}
        prefetch={false}
        className="flex min-w-[2.5rem] shrink-[100] items-center gap-1 text-gray-400 hover:text-gray-200"
      >
        <Avatar url={it.avatar} name={it.name} />
        <span className="block min-w-0 truncate leading-4">{it.name}</span>
      </Link>
      {what}
    </div>
  );

  // Every card opens its entry on /activity (the person and the episode are
  // easy to reach there); the small name keeps linking to the profile.
  const cards: PosterRowItem[] = items.map((it, i) => {
    if (it.kind !== "log") {
      // A favorite (heart) or a public Watchlist add (bookmark, as on
      // /activity): the same card, several collapsed ones counted.
      const fav = it.kind === "favorite";
      const several = fav ? `${it.count} favorites` : `${it.count} shows`;
      const sj = it.subject;
      const label =
        it.count > 1
          ? several
          : sj.episode !== null
            ? `S${sj.season}E${sj.episode} ${sj.title}`
            : sj.season !== null
              ? `Season ${sj.season} ${sj.title}`
              : sj.title;
      const subject: ActivityHoldSubject = {
        key: `${fav ? "fav" : "wl"}-${it.key}-${i}`,
        tmdbId: sj.tmdbId,
        title: sj.title,
        season: sj.season,
        episode: sj.episode,
        person: { name: it.name, actor: it.handle ?? it.did },
      };
      // The show's name is on the picture: the line says which part, and
      // nothing at all for the show itself (the heart / bookmark says it).
      const part =
        it.count > 1 ? (
          <span className="shrink-0 text-gray-400">{several}</span>
        ) : sj.episode !== null ? (
          <span className={`shrink-0 text-gray-200 ${SE_FACE}`}>{`S${sj.season}E${sj.episode}`}</span>
        ) : sj.season !== null ? (
          <span className="shrink-0 text-gray-400">{`Season ${sj.season}`}</span>
        ) : null;
      return {
        key: subject.key,
        href: `/activity#${activityAnchor(it.key)}`,
        posterUrl: sj.posterUrl,
        stillUrl: sj.stillUrl,
        backdropUrl: sj.backdropUrl,
        label: fav ? `${it.name} favorited ${label}` : `${it.name} added ${label} to watchlist`,
        byline: line(
          it,
          <Link href={`/activity#${activityAnchor(it.key)}`} prefetch={false} tabIndex={-1} aria-hidden className="flex min-w-0 items-center gap-1">
            {fav ? <HeartIcon filled className="h-3 w-3 shrink-0 text-gray-500" /> : <BookmarkIcon filled className="h-3 w-3 shrink-0 text-gray-500" />}
            {part}
          </Link>,
        ),
        caption: episodeTitleLine(sj.episode !== null && it.count === 1 ? sj.episodeTitle : null, sj.episode),
        linkProps: hold.linkProps(subject),
        overlay: hold.menuButton(subject, sj.title),
        art: <LogoStill tmdbId={sj.tmdbId} title={sj.title} logo={it.logo} stillUrl={sj.stillUrl} backdropUrl={sj.backdropUrl} posterUrl={sj.posterUrl} priority={i < 3} />,
      };
    }
    // What they did: "5 eps", "Season 2", "S2E4"; nothing for a binged
    // show completion, where the binge word says it (cardWhat).
    const what = cardWhat(it);
    // A binge (unitBingeLevel): History's drawn binge word after the name (cardBinge).
    const binge = cardBinge(it);
    const subject: ActivityHoldSubject = {
      key: `${it.tmdbId}-${it.createdMs}-${i}`,
      tmdbId: it.tmdbId,
      title: it.title,
      season: it.season,
      episode: it.episodes > 1 ? null : it.episode,
      person: { name: it.name, actor: it.handle ?? it.did },
    };
    const entryHref = `/activity#${activityAnchor(it.key)}`;
    // "S2E4" in Next up's S#E# face (its title is the second line);
    // otherwise the quiet "3 eps" / "Season 2".
    const whatEl =
      what === null ? null : it.episodes === 1 && !it.runLabel ? (
        <span data-what className={`shrink-0 text-gray-200 ${SE_FACE}`}>{what}</span>
      ) : (
        <span data-what className="shrink-0 text-gray-400">{what}</span>
      );
    const glyphs = (
      <span className="flex shrink-0 items-center">
        <ActivityGlyphs flags={it.flags} />
      </span>
    );
    const hasGlyphs = it.flags.note || it.flags.rewatch || it.flags.heart;
    const toEntry = (children: React.ReactNode, className = "flex min-w-0 items-center gap-1.5") => (
      <Link href={entryHref} prefetch={false} tabIndex={-1} aria-hidden className={className}>
        {children}
      </Link>
    );
    const base = {
      key: subject.key,
      href: entryHref,
      posterUrl: it.posterUrl,
      stillUrl: it.stillUrl,
      backdropUrl: it.backdropUrl,
      label: `${it.name}: ${it.title}, ${binge ? "binged" : ""}${binge && what ? " " : ""}${what ?? ""}`,
      linkProps: hold.linkProps(subject),
      overlay: hold.menuButton(subject, it.title),
      art: <LogoStill tmdbId={it.tmdbId} title={it.title} logo={it.logo} stillUrl={it.stillUrl} backdropUrl={it.backdropUrl} posterUrl={it.posterUrl} priority={i < 3} />,
    };
    if (binge === 0) {
      return {
        ...base,
        byline: line(it, toEntry(<>{whatEl}{glyphs}</>)),
        // With the logo the show's name is on the picture: a single episode
        // gives its title instead, on a second line of its own.
        caption: episodeTitleLine(it.episodes === 1 && !it.runLabel ? it.episodeTitle : null, it.episode),
      };
    }
    /*
     * A binge: "Mo binged Season 2" on one line when it all fits; otherwise
     * "Season 2" (and the glyphs) wraps to the second line, under the name.
     * Pure CSS, the same on the server: a wrapping flex box of two items,
     * the person with the word (never wrapped apart, the word never cut;
     * the name gives way only when that item is alone on its line), then
     * the detail. The box is padded past the avatar (pl-5) and the first
     * item pulled back by as much (-ml-5), so a wrapped detail starts under
     * the name while the line-break sums are those of the plain line. Two
     * lines tall always (16 + 2 + 16 = the line and the 18px second line
     * every other card has), so the strip never changes height. Clipped
     * across only, so the drawing rises onto the picture, above it.
     */
    return {
      ...base,
      byline: (
        <div
          data-binge-line
          className="relative z-10 flex h-[34px] min-w-0 flex-wrap content-start items-center gap-x-1.5 gap-y-0.5 overflow-x-clip overflow-y-visible pl-5 text-xs leading-4"
        >
          <div className="-ml-5 flex h-4 min-w-0 max-w-[calc(100%+1.25rem)] items-center gap-1.5">
            <Link
              href={profileHref(it.handle ?? it.did)}
              prefetch={false}
              className="flex min-w-[2.5rem] shrink-[100] items-center gap-1 text-gray-400 hover:text-gray-200"
            >
              <Avatar url={it.avatar} name={it.name} />
              <span className="block min-w-0 truncate leading-4">{it.name}</span>
            </Link>
            {toEntry(
              <span data-binge-word className="shrink-0 whitespace-nowrap text-gray-500">
                {bingeDrawn ? <BingeBadge level={binge} /> : "binged"}
              </span>,
              "flex shrink-0 items-center",
            )}
          </div>
          {/* The glyphs' box only when there are glyphs: an empty one would
              still take a gap and wrap a detail that fits. */}
          {(whatEl || hasGlyphs) && toEntry(<>{whatEl}{hasGlyphs && glyphs}</>, "flex h-4 shrink-0 items-center gap-1.5")}
        </div>
      ),
    };
  });

  return (
    <>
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
    {hold.menu}
    </>
  );
}
