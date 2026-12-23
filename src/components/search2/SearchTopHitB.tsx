"use client";

import Image from "next/image";
import Link from "next/link";
import { PosterRowSection } from "@/components/PosterRow";
import { HEADER_POSTER_BOX, Poster } from "@/components/ui/Poster";
import { BookmarkIcon } from "@/components/ui/icons/BookmarkIcon";
import { StarRow } from "@/components/Stars";
import SearchFrame from "@/components/search2/SearchFrame";
import { clearSearchHistory } from "@/components/search2/history";
import {
  NothingFound,
  PeopleLink,
  PersonRow,
  RecentQueryPills,
  SearchError,
  SectionHead,
  ShowRow,
  ShowRowSkeleton,
  StateMark,
  TextAction,
  contextLine,
  type RowShow,
} from "@/components/search2/parts";
import { useSearchContext, useSearchModel, type SearchModel } from "@/components/search2/useSearchModel";
import { posterSrc, type OwnShow, type PersonHit, type TopHit } from "@/components/search2/types";
import { personHref, showHref } from "@/lib/routes";
import { matchesAllWords } from "@/lib/searchText";

/**
 * Direction B, "Top hit": the likeliest show (or person) drawn big, like the
 * top of its own page: poster, title, "2022– · 4 seasons · Returning", the
 * viewer's state or a Watchlist button; then the rest as compact rows. Before
 * typing: what the viewer is watching, recent searches as pills, and shows
 * recently viewed.
 */
export default function SearchTopHitB({ endpoint, contextUrl, onClose }: { endpoint: string; contextUrl: string; onClose: () => void }) {
  const context = useSearchContext(contextUrl);
  const m = useSearchModel({ endpoint, context, top: true });
  const { input, search, history, rows, mine } = m;
  const a = search.answer;
  const people = a?.people ?? [];
  const personTop = people.length > 0 && matchesAllWords(people[0].name, input) && !rows.some((r) => matchesAllWords(r.title, input));
  const [first, ...rest] = rows;
  const watching = (context?.mine ?? []).filter((s) => s.state === "watching");
  const nothing = a && rows.length === 0 && people.length === 0 && a.didYouMean.length === 0;

  return (
    <SearchFrame value={input} onChange={m.setInput} onClose={onClose} scrollKey={search.folded} restoreReady={!search.folded || Boolean(a)}>
      {!search.folded ? (
        <>
          <PosterRowSection
            id="s-watching"
            heading="Watching"
            items={watching.map((s) => ({
              key: s.tmdbId,
              href: showHref(s.tmdbId),
              posterUrl: posterSrc(s.posterPath),
              label: s.title,
              onOpen: () => m.open(s),
            }))}
          />
          {history.queries.length > 0 && (
            <section className="mt-5">
              <SectionHead action={<TextAction onClick={clearSearchHistory}>Clear</TextAction>}>Recent</SectionHead>
              <RecentQueryPills queries={history.queries.slice(0, 8)} onPick={m.setInput} />
            </section>
          )}
          <PosterRowSection
            id="s-viewed"
            className="mt-5"
            heading="Viewed"
            items={history.viewed.map((s) => ({
              key: s.tmdbId,
              href: showHref(s.tmdbId),
              posterUrl: posterSrc(s.posterPath),
              label: s.title,
              onOpen: () => m.open(s),
            }))}
          />
        </>
      ) : (
        <>
          {personTop ? (
            <PersonTop person={people[0]} />
          ) : first ? (
            <ShowTop show={first} own={mine.get(first.tmdbId)} top={a?.top?.tmdbId === first.tmdbId ? a.top : null} m={m} />
          ) : search.pending ? (
            <TopSkeleton />
          ) : null}
          {(personTop ? rows : rest).length > 0 && (
            <ul className="mt-3">
              {(personTop ? rows : rest).map((s) => (
                <ShowRow key={s.tmdbId} show={s} size="s" own={mine.get(s.tmdbId)} onOpen={m.open} onToggleWatchlist={m.toggleWatchlist} />
              ))}
            </ul>
          )}
          {search.pending && !search.narrowed && <div className="mt-3"><ShowRowSkeleton size="s" count={5} /></div>}
          {search.error && <SearchError />}
          {a && a.didYouMean.length > 0 && (
            <section className="mt-2">
              <SectionHead>Did you mean</SectionHead>
              <ul>
                {a.didYouMean.map((s) => (
                  <ShowRow key={s.tmdbId} show={s} size="s" own={mine.get(s.tmdbId)} onOpen={m.open} onToggleWatchlist={m.toggleWatchlist} />
                ))}
              </ul>
            </section>
          )}
          {nothing && <NothingFound query={input} />}
          {people.length > (personTop ? 1 : 0) && (
            <section className="mt-4">
              <SectionHead>People</SectionHead>
              <ul>
                {people.slice(personTop ? 1 : 0, 4).map((p) => (
                  <PersonRow key={p.tmdbId} person={p} compact />
                ))}
              </ul>
            </section>
          )}
          {a && !a.peopleSearched && <div className="mt-2"><PeopleLink query={input} onClick={search.loadPeople} /></div>}
        </>
      )}
    </SearchFrame>
  );
}

function ShowTop({ show, own, top, m }: { show: RowShow; own: OwnShow | undefined; top: TopHit | null; m: SearchModel }) {
  // With the show's detail: "2022– · US" over "4 seasons · Returning".
  const where = contextLine({ ...show, year: null });
  const facts = top ? [top.span, where].filter(Boolean).join(" · ") : contextLine(show);
  const more = top
    ? [top.seasons ? `${top.seasons} season${top.seasons === 1 ? "" : "s"}` : null, top.status].filter(Boolean).join(" · ")
    : "";
  const onList = own?.state === "watchlist";
  return (
    <div className="flex items-start gap-4 pb-2">
      <Link href={showHref(show.tmdbId)} prefetch={false} onClick={() => m.open(show)} className="shrink-0 outline-none focus-visible:ring-2 focus-visible:ring-white/70">
        <Poster url={posterSrc(show.posterPath, "w342")} sizes="96px" box={HEADER_POSTER_BOX} priority fallback={null} />
      </Link>
      <div className="min-w-0 flex-1 pt-1">
        <Link href={showHref(show.tmdbId)} prefetch={false} onClick={() => m.open(show)} className="block outline-none">
          <h2 className="text-xl font-semibold leading-tight tracking-tight text-gray-100">{show.title}</h2>
          {facts && <p className="mt-1 text-sm text-gray-400">{facts}</p>}
          {more && <p className="mt-0.5 text-sm text-gray-500">{more}</p>}
          {show.originalTitle && <p className="mt-0.5 truncate text-sm text-gray-600">{show.originalTitle}</p>}
        </Link>
        <div className="mt-3 flex items-center gap-3">
          {own && own.state !== "watchlist" ? (
            <>
              <StateMark own={own} className="text-sm" />
              {own.rating ? <StarRow value={own.rating} size={13} gap={1} /> : null}
            </>
          ) : (
            <button
              type="button"
              onClick={() => m.toggleWatchlist(show)}
              className={
                onList
                  ? "inline-flex items-center gap-1.5 rounded-full bg-white px-4 py-1.5 text-sm font-semibold text-black"
                  : "inline-flex items-center gap-1.5 rounded-full border border-gray-700 px-4 py-1.5 text-sm font-semibold text-gray-200"
              }
            >
              <BookmarkIcon filled={onList} className="h-3.5 w-3.5" />
              {onList ? "On Watchlist" : "Watchlist"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function PersonTop({ person }: { person: PersonHit }) {
  const line = person.knownForTv.length ? person.knownForTv.join(", ") : person.department;
  return (
    <Link href={personHref(person.tmdbId)} prefetch={false} className="flex items-center gap-4 pb-2 outline-none">
      <span className="relative flex h-24 w-24 shrink-0 items-center justify-center overflow-hidden rounded-full bg-raised text-2xl font-semibold text-gray-400">
        {person.profileUrl ? <Image src={person.profileUrl} alt="" fill sizes="96px" className="object-cover" /> : person.name.charAt(0)}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-xl font-semibold leading-tight tracking-tight text-gray-100">{person.name}</span>
        {line && <span className="mt-1 block text-sm text-gray-400">{line}</span>}
      </span>
    </Link>
  );
}

function TopSkeleton() {
  return (
    <div aria-hidden="true" className="flex items-start gap-4 pb-2">
      <span className="aspect-[2/3] w-24 shrink-0 rounded-md bg-raised" />
      <span className="flex-1 pt-1">
        <span className="block h-5 w-3/5 rounded bg-raised" />
        <span className="mt-2 block h-3.5 w-2/5 rounded bg-raised/70" />
        <span className="mt-4 block h-8 w-28 rounded-full bg-raised/70" />
      </span>
    </div>
  );
}
