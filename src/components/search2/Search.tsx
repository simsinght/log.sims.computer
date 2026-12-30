"use client";

import Link from "next/link";
import SearchFrame from "@/components/search2/SearchFrame";
import { clearRecents, forgetRecent } from "@/components/search2/recents";
import {
  MemberRow,
  PeopleLink,
  PersonRow,
  QuietLine,
  RecentRoundRow,
  RemoveButton,
  SectionHead,
  ShowRow,
  ShowRowSkeleton,
  TextAction,
} from "@/components/search2/parts";
import { useSearchModel } from "@/components/search2/useSearchModel";
import { recentKey } from "@/lib/searchRecents";
import { matchesAllWords } from "@/lib/searchText";
import { SLOW_DOWN_MESSAGE } from "@/lib/tiers/messages";

/**
 * The search page (rendered by SearchOverlay in the root layout; the
 * floating search button mounts it and focuses its field inside the tap).
 *
 * Rows, not posters: a 48px poster, the title in full, "2001 · UK", the
 * original title when it differs, and the viewer's own state under it
 * (Watching / Watched with stars / a filled bookmark); an outline bookmark
 * on the end adds a show to the watchlist. One request per settled query
 * (GET /api/search: shows, people when the query reads as a name, tvlog
 * members, near misses for a typo). Before typing: Recent, what was opened
 * from search on this device (src/components/search2/recents.ts), drawn
 * from the device alone.
 *
 * `signedIn` is the root layout's read of the session cookie for this page
 * load (AppChrome), not a request of its own: an earlier probe of
 * /api/auth/session read a failed answer (a 502 from the proxy while the
 * server restarted) as "signed out" and kept it until the app was relaunched,
 * so a signed-in owner got "Sign in to search". Signing in or out is always a
 * full page load, so the layout's answer is current for this page.
 */
export default function Search({
  signedIn,
  onUrl,
  onClose,
  endpoint = "/api/search",
  contextUrl = "/api/search/mine",
  saveWatchlist = true,
}: {
  signedIn: boolean;
  onUrl: boolean;
  onClose: () => void;
  endpoint?: string;
  contextUrl?: string;
  saveWatchlist?: boolean;
}) {
  const m = useSearchModel({ endpoint, contextUrl, onUrl, signedIn, saveWatchlist });
  const { input, search, recents, rows, mine } = m;
  const a = search.answer;
  const people = a?.people ?? [];
  const members = a?.members ?? [];
  const peopleFirst = people.length > 0 && matchesAllWords(people[0].name, input);
  const peopleBlock = people.length > 0 && (
    <section className={peopleFirst ? "mb-3" : "mt-3"}>
      <SectionHead>People</SectionHead>
      <ul>
        {people.slice(0, peopleFirst ? 3 : 2).map((p) => (
          <PersonRow key={p.tmdbId} person={p} onOpen={m.openPerson} />
        ))}
      </ul>
    </section>
  );
  const nothing = a && rows.length === 0 && people.length === 0 && members.length === 0 && a.didYouMean.length === 0;

  if (!signedIn) return <SignInPrompt />;

  return (
    <SearchFrame
      value={input}
      onChange={m.setInput}
      onClose={onClose}
      onUrl={onUrl}
      scrollKey={search.folded}
      restoreReady={!search.folded || Boolean(a)}
    >
      {!search.folded ? (
        recents.length > 0 && (
          <section>
            <SectionHead action={<TextAction onClick={clearRecents}>Clear</TextAction>}>Recent</SectionHead>
            <ul>
              {recents.map((r) => {
                const end = <RemoveButton name={r.name} onRemove={() => forgetRecent(r)} />;
                if (r.kind === "show") {
                  const show = { tmdbId: Number(r.id), title: r.name, year: r.line, posterPath: r.image };
                  return <ShowRow key={recentKey(r)} show={show} own={mine.get(show.tmdbId)} onOpen={m.openShow} end={end} />;
                }
                return <RecentRoundRow key={recentKey(r)} kind={r.kind} id={r.id} name={r.name} line={r.line} image={r.image} end={end} />;
              })}
            </ul>
          </section>
        )
      ) : (
        <>
          {members.length > 0 && (
            <section className="mb-3">
              <SectionHead>Members</SectionHead>
              <ul>
                {members.map((mem) => (
                  <MemberRow key={mem.did} member={mem} onOpen={m.openMember} />
                ))}
              </ul>
            </section>
          )}
          {peopleFirst && peopleBlock}
          {(peopleFirst || members.length > 0) && rows.length > 0 && <SectionHead>Shows</SectionHead>}
          {rows.length > 0 && (
            <ul>
              {rows.map((s, i) => (
                <ShowRow key={s.tmdbId} show={s} own={mine.get(s.tmdbId)} onOpen={m.openShow} onToggleWatchlist={m.toggleWatchlist} priority={i < 6} />
              ))}
            </ul>
          )}
          {search.pending && !search.narrowed && <ShowRowSkeleton count={Math.max(2, 6 - rows.length)} />}
          {search.slowDown && <QuietLine>{SLOW_DOWN_MESSAGE}</QuietLine>}
          {search.error && <QuietLine>Search didn&rsquo;t answer. Try again in a moment.</QuietLine>}
          {a && a.didYouMean.length > 0 && (
            <section className="mt-2">
              <SectionHead>Did you mean</SectionHead>
              <ul>
                {a.didYouMean.map((s) => (
                  <ShowRow key={s.tmdbId} show={s} own={mine.get(s.tmdbId)} onOpen={m.openShow} onToggleWatchlist={m.toggleWatchlist} />
                ))}
              </ul>
            </section>
          )}
          {nothing && <QuietLine>No shows match &ldquo;{input.trim()}&rdquo;</QuietLine>}
          {!peopleFirst && peopleBlock}
          {a && !a.peopleSearched && (
            <div className="mt-2">
              <PeopleLink query={input} onClick={search.loadPeople} />
            </div>
          )}
        </>
      )}
    </SearchFrame>
  );
}

function SignInPrompt() {
  return (
    <div className="flex flex-1 flex-col items-center justify-center bg-background px-6 text-center text-foreground">
      <h1 className="text-2xl font-semibold tracking-tight">Sign in to search</h1>
      <p className="mt-2 text-gray-400">Search is available once you sign in.</p>
      <Link
        href="/"
        className="mt-8 rounded-full bg-white px-8 py-3 text-base font-semibold text-black transition-colors hover:bg-gray-200"
      >
        Sign in
      </Link>
    </div>
  );
}
