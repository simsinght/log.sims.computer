"use client";

import SearchFrame from "@/components/search2/SearchFrame";
import { clearSearchHistory, forgetQuery } from "@/components/search2/history";
import {
  NothingFound,
  PeopleLink,
  PersonRow,
  RecentQueryRows,
  SearchError,
  SectionHead,
  ShowRow,
  ShowRowSkeleton,
  TextAction,
} from "@/components/search2/parts";
import { useSearchContext, useSearchModel } from "@/components/search2/useSearchModel";
import { matchesAllWords } from "@/lib/searchText";

/**
 * Direction A, "List": Letterboxd's search, in this app's dark look. Rows,
 * not posters: a 48px poster, the title in full, "2001 · UK", the original
 * title when it differs, and the viewer's own state under it; a bookmark on
 * the end. People come back in the same answer and are drawn first when the
 * query reads as a name. Before typing: recent searches and recently viewed
 * shows (this device only).
 */
export default function SearchListA({ endpoint, contextUrl, onClose }: { endpoint: string; contextUrl: string; onClose: () => void }) {
  const context = useSearchContext(contextUrl);
  const m = useSearchModel({ endpoint, context });
  const { input, search, history, rows, mine } = m;
  const a = search.answer;
  const people = a?.people ?? [];
  const peopleFirst = people.length > 0 && matchesAllWords(people[0].name, input);
  const peopleBlock = people.length > 0 && (
    <section className={peopleFirst ? "mb-3" : "mt-3"}>
      <SectionHead>People</SectionHead>
      <ul>
        {people.slice(0, peopleFirst ? 3 : 2).map((p) => (
          <PersonRow key={p.tmdbId} person={p} />
        ))}
      </ul>
    </section>
  );
  const nothing = a && rows.length === 0 && people.length === 0 && a.didYouMean.length === 0;

  return (
    <SearchFrame
      value={input}
      onChange={m.setInput}
      onClose={onClose}
      scrollKey={search.folded}
      restoreReady={!search.folded || Boolean(a)}
    >
      {!search.folded ? (
        <>
          {history.queries.length > 0 && (
            <section>
              <SectionHead action={<TextAction onClick={clearSearchHistory}>Clear</TextAction>}>Recent</SectionHead>
              <RecentQueryRows queries={history.queries.slice(0, 5)} onPick={m.setInput} onForget={forgetQuery} />
            </section>
          )}
          {history.viewed.length > 0 && (
            <section className="mt-5">
              <SectionHead>Viewed</SectionHead>
              <ul>
                {history.viewed.slice(0, 8).map((s) => (
                  <ShowRow key={s.tmdbId} show={s} own={mine.get(s.tmdbId)} onOpen={m.open} onToggleWatchlist={m.toggleWatchlist} />
                ))}
              </ul>
            </section>
          )}
          {history.queries.length === 0 && history.viewed.length === 0 && (
            <p className="m-auto pb-16 text-sm text-gray-500">Shows and people</p>
          )}
        </>
      ) : (
        <>
          {peopleFirst && peopleBlock}
          {peopleFirst && rows.length > 0 && <SectionHead>Shows</SectionHead>}
          {rows.length > 0 && (
            <ul className={search.pending && !search.narrowed ? "" : "transition-opacity"}>
              {rows.map((s, i) => (
                <ShowRow key={s.tmdbId} show={s} own={mine.get(s.tmdbId)} onOpen={m.open} onToggleWatchlist={m.toggleWatchlist} priority={i < 6} />
              ))}
            </ul>
          )}
          {search.pending && !search.narrowed && <ShowRowSkeleton count={Math.max(2, 6 - rows.length)} />}
          {search.error && <SearchError />}
          {a && a.didYouMean.length > 0 && (
            <section className="mt-2">
              <SectionHead>Did you mean</SectionHead>
              <ul>
                {a.didYouMean.map((s) => (
                  <ShowRow key={s.tmdbId} show={s} own={mine.get(s.tmdbId)} onOpen={m.open} onToggleWatchlist={m.toggleWatchlist} />
                ))}
              </ul>
            </section>
          )}
          {nothing && <NothingFound query={input} />}
          {!peopleFirst && peopleBlock}
          {a && !a.peopleSearched && <div className="mt-2"><PeopleLink query={input} onClick={search.loadPeople} /></div>}
        </>
      )}
    </SearchFrame>
  );
}
