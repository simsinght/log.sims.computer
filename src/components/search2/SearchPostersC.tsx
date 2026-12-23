"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { PosterRowSection } from "@/components/PosterRow";
import { GRID_POSTER_BOX, Poster } from "@/components/ui/Poster";
import { BookmarkIcon } from "@/components/ui/icons/BookmarkIcon";
import { SmallCheckIcon } from "@/components/ui/icons/SmallCheckIcon";
import { TvIcon } from "@/components/ui/icons/TvIcon";
import { HoldMenu, holdMenuRow, holdTouchGuard, swallowNextClick } from "@/components/HoldMenu";
import SearchFrame from "@/components/search2/SearchFrame";
import { clearSearchHistory } from "@/components/search2/history";
import { NothingFound, PeopleLink, SearchError, SectionHead, TextAction, contextLine, type RowShow } from "@/components/search2/parts";
import { useSearchContext, useSearchModel, type SearchModel } from "@/components/search2/useSearchModel";
import { posterSrc, type OwnShow, type PersonHit } from "@/components/search2/types";
import { createHoldTracker, type HoldTracker } from "@/lib/discoverHold";
import { haptic } from "@/lib/client/haptic";
import { personHref, showHref } from "@/lib/routes";
import { matchesAllWords } from "@/lib/searchText";

/**
 * Direction C, "Posters, made useful": keeps today's poster grid (the look
 * people browse by) but fixes what makes it hard to pick from: two-line
 * titles, "2005 · US" under each, the viewer's state as a small glass badge
 * on the poster (as Next up's check), and press-and-hold for the watchlist
 * (Discover's hold menu). People are a row of faces above the grid when the
 * query reads as a name. Before typing: recently viewed, then this week's
 * trending shows.
 */
export default function SearchPostersC({ endpoint, contextUrl, onClose }: { endpoint: string; contextUrl: string; onClose: () => void }) {
  const context = useSearchContext(contextUrl);
  const m = useSearchModel({ endpoint, context });
  const { input, search, history, rows, mine } = m;
  const a = search.answer;
  const people = a?.people ?? [];
  const peopleFirst = people.length > 0 && matchesAllWords(people[0].name, input);
  const nothing = a && rows.length === 0 && people.length === 0 && a.didYouMean.length === 0;
  const [menu, setMenu] = useState<{ show: RowShow; anchor: HTMLElement } | null>(null);

  const grid = (shows: RowShow[], eager = 6) => (
    <ul className="grid grid-cols-3 gap-x-3 gap-y-4" data-search-grid>
      {shows.map((s, i) => (
        <PosterCell key={s.tmdbId} show={s} own={mine.get(s.tmdbId)} m={m} priority={i < eager} onHold={(anchor) => setMenu({ show: s, anchor })} />
      ))}
    </ul>
  );

  return (
    <SearchFrame value={input} onChange={m.setInput} onClose={onClose} scrollKey={search.folded} restoreReady={!search.folded || Boolean(a)}>
      {!search.folded ? (
        <>
          {history.viewed.length > 0 && (
            <section>
              <PosterRowSection
                id="c-viewed"
                heading="Viewed"
                action={<TextAction onClick={clearSearchHistory}>Clear</TextAction>}
                items={history.viewed.map((s) => ({
                  key: s.tmdbId,
                  href: showHref(s.tmdbId),
                  posterUrl: posterSrc(s.posterPath),
                  label: s.title,
                  onOpen: () => m.open(s),
                }))}
              />
            </section>
          )}
          {(context?.trending.length ?? 0) > 0 && (
            <section className={history.viewed.length ? "mt-5" : ""}>
              <SectionHead>Trending</SectionHead>
              {grid(context!.trending.slice(0, 12), 6)}
            </section>
          )}
        </>
      ) : (
        <>
          {peopleFirst && <PeopleStrip people={people} />}
          {rows.length > 0 && grid(rows)}
          {search.pending && !search.narrowed && <GridSkeleton count={Math.max(3, 9 - rows.length)} />}
          {search.error && <SearchError />}
          {a && a.didYouMean.length > 0 && (
            <section className="mt-2">
              <SectionHead>Did you mean</SectionHead>
              {grid(a.didYouMean)}
            </section>
          )}
          {nothing && <NothingFound query={input} />}
          {!peopleFirst && people.length > 0 && <div className="mt-5"><PeopleStrip people={people} /></div>}
          {a && !a.peopleSearched && <div className="mt-3"><PeopleLink query={input} onClick={search.loadPeople} /></div>}
        </>
      )}
      {menu && (
        <HoldMenu
          target={menu.anchor}
          label={menu.show.title}
          keyboard={false}
          onClose={() => setMenu(null)}
          lift={(box) => (
            <div
              aria-hidden
              className="pointer-events-none absolute overflow-hidden rounded-md shadow-2xl ring-1 ring-white/10 motion-safe:scale-[1.04] motion-safe:transition-transform"
              style={{ left: box.left, top: box.top, width: box.width, height: box.height }}
            >
              {menu.show.posterPath && <Image src={posterSrc(menu.show.posterPath, "w342")!} alt="" fill sizes="130px" className="object-cover" />}
            </div>
          )}
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              m.toggleWatchlist(menu.show);
              setMenu(null);
            }}
            className={`${holdMenuRow} text-gray-100`}
          >
            <BookmarkIcon filled={mine.get(menu.show.tmdbId)?.state === "watchlist"} className="h-[18px] w-[18px] text-gray-400" />
            {mine.get(menu.show.tmdbId)?.state === "watchlist" ? "On watchlist" : "Add to watchlist"}
          </button>
        </HoldMenu>
      )}
    </SearchFrame>
  );
}

function StateBadge({ own }: { own: OwnShow }) {
  const Icon = own.state === "watched" ? SmallCheckIcon : own.state === "watching" ? TvIcon : null;
  return (
    <span aria-label={own.state} className="glass-on-image absolute bottom-1.5 right-1.5 flex h-7 w-7 bg-black/40 items-center justify-center rounded-full text-white">
      {Icon ? <Icon className="h-4 w-4" strokeWidth={2} /> : <BookmarkIcon filled className="h-3.5 w-3.5" />}
    </span>
  );
}

function PosterCell({
  show,
  own,
  m,
  priority,
  onHold,
}: {
  show: RowShow;
  own: OwnShow | undefined;
  m: SearchModel;
  priority: boolean;
  onHold: (anchor: HTMLElement) => void;
}) {
  const ref = useRef<HTMLAnchorElement>(null);
  const tracker = useRef<HoldTracker | null>(null);
  const onHoldRef = useRef(onHold);
  useEffect(() => {
    onHoldRef.current = onHold;
  }, [onHold]);
  useEffect(() => {
    tracker.current = createHoldTracker(
      () => {
        haptic();
        if (ref.current) onHoldRef.current(ref.current);
      },
      { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) },
    );
    const undo = holdTouchGuard(ref.current);
    return () => {
      tracker.current?.cancel();
      if (undo) undo();
    };
  }, []);
  const line = contextLine(show);
  return (
    <li>
      <Link
        ref={ref}
        href={showHref(show.tmdbId)}
        prefetch={false}
        draggable={false}
        onClick={() => m.open(show)}
        onPointerDown={(e) => e.isPrimary && tracker.current?.down(e.clientX, e.clientY, e.pointerType, e.button)}
        onPointerMove={(e) => tracker.current?.move(e.clientX, e.clientY)}
        onPointerUp={() => {
          if (tracker.current?.up()) swallowNextClick();
        }}
        onPointerCancel={() => tracker.current?.cancel()}
        onContextMenu={(e) => {
          e.preventDefault();
          tracker.current?.cancel();
          swallowNextClick();
          if (ref.current) onHold(ref.current);
        }}
        className="block select-none rounded-md outline-none [-webkit-touch-callout:none] [-webkit-user-select:none] focus-visible:ring-2 focus-visible:ring-white/70"
      >
        <span className="relative block">
          <Poster url={posterSrc(show.posterPath, "w342")} alt={show.title} sizes="130px" box={GRID_POSTER_BOX} priority={priority} draggable={false} />
          {own && <StateBadge own={own} />}
        </span>
        <span className="mt-1.5 block text-[13px] leading-tight text-gray-100 [display:-webkit-box] [-webkit-box-orient:vertical] [-webkit-line-clamp:2] overflow-hidden">{show.title}</span>
        {line && <span className="mt-0.5 block truncate text-xs text-gray-500">{line}</span>}
      </Link>
    </li>
  );
}

function PeopleStrip({ people }: { people: PersonHit[] }) {
  return (
    <section className="mb-4">
      <SectionHead>People</SectionHead>
      <ul className="no-scrollbar -mx-4 flex gap-3 overflow-x-auto px-4">
        {people.slice(0, 8).map((p) => (
          <li key={p.tmdbId} className="w-[76px] shrink-0">
            <Link href={personHref(p.tmdbId)} prefetch={false} className="block text-center outline-none">
              <span className="relative mx-auto flex h-[68px] w-[68px] items-center justify-center overflow-hidden rounded-full bg-raised text-lg font-semibold text-gray-400">
                {p.profileUrl ? <Image src={p.profileUrl} alt="" fill sizes="68px" className="object-cover" /> : p.name.charAt(0)}
              </span>
              <span className="mt-1.5 block text-xs leading-tight text-gray-200 [display:-webkit-box] [-webkit-box-orient:vertical] [-webkit-line-clamp:2] overflow-hidden">{p.name}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

function GridSkeleton({ count }: { count: number }) {
  return (
    <ul aria-hidden="true" className="mt-4 grid grid-cols-3 gap-x-3 gap-y-4 first:mt-0">
      {Array.from({ length: count }, (_, i) => (
        <li key={i}>
          <span className="block aspect-[2/3] rounded-md bg-raised" />
          <span className="mt-2 block h-3 w-3/4 rounded bg-raised" />
          <span className="mt-1.5 block h-2.5 w-1/2 rounded bg-raised/70" />
        </li>
      ))}
    </ul>
  );
}
