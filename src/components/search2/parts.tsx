"use client";

import Image from "next/image";
import Link from "next/link";
import type { ReactNode } from "react";
import { Poster, THUMB_POSTER_BOX } from "@/components/ui/Poster";
import { sectionHeading } from "@/components/ui/headings";
import { BookmarkIcon } from "@/components/ui/icons/BookmarkIcon";
import { CloseIcon } from "@/components/ui/icons/CloseIcon";
import { SmallCheckIcon } from "@/components/ui/icons/SmallCheckIcon";
import { SmallSearchIcon } from "@/components/ui/icons/SmallSearchIcon";
import { TvIcon } from "@/components/ui/icons/TvIcon";
import { StarRow } from "@/components/Stars";
import { personHref, showHref } from "@/lib/routes";
import { KIND_GENRES, countryLabel, foldText, matchesAllWords } from "@/lib/searchText";
import type { ViewedShow } from "@/components/search2/history";
import { posterSrc, type OwnShow, type OwnState, type PersonHit, type ShowHit } from "@/components/search2/types";

// ---------------------------------------------------------------- data

/** A row's show: a search hit, or one of the viewer's / recently viewed shows (fewer facts). */
export interface RowShow {
  tmdbId: number;
  title: string;
  year: string | null;
  posterPath: string | null;
  originalTitle?: string | null;
  countries?: string[];
  genreIds?: number[];
}

/** "2001 · UK", "2023 · Japan · Animation"; the original title is a line of its own. */
export function contextLine(s: RowShow): string {
  const bits: string[] = [];
  if (s.year) bits.push(s.year);
  if (s.countries?.length) bits.push(s.countries.slice(0, 2).map(countryLabel).join(", "));
  const kind = s.genreIds?.map((g) => KIND_GENRES[g]).find(Boolean);
  if (kind) bits.push(kind);
  return bits.join(" · ");
}

/** The viewer's shows and recently viewed shows matching what is typed (no request). */
export function localMatches(query: string, mine: OwnShow[], viewed: ViewedShow[]): RowShow[] {
  if (!foldText(query)) return [];
  const seen = new Set<number>();
  const out: RowShow[] = [];
  for (const s of [...mine, ...viewed]) {
    if (seen.has(s.tmdbId) || !matchesAllWords(s.title, query)) continue;
    seen.add(s.tmdbId);
    out.push(s);
  }
  return out.slice(0, 4);
}

/**
 * Local matches first (they are the likeliest pick and they appear on the
 * first keystroke), then the search's own shows without them. A local match
 * the search also found takes the search's richer facts.
 */
export function mergeShows(local: RowShow[], shows: ShowHit[] | null): RowShow[] {
  const byId = new Map((shows ?? []).map((s) => [s.tmdbId, s]));
  const head = local.map((l) => byId.get(l.tmdbId) ?? l);
  const ids = new Set(head.map((h) => h.tmdbId));
  return [...head, ...(shows ?? []).filter((s) => !ids.has(s.tmdbId))];
}

// ---------------------------------------------------------------- bits

export function SectionHead({ children, action, className = "" }: { children: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div className={`mb-1 flex h-8 items-center justify-between ${className}`}>
      <h2 className={sectionHeading}>{children}</h2>
      {action}
    </div>
  );
}

export function TextAction({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="-mr-2 h-8 rounded px-2 text-sm text-gray-500 outline-none active:text-gray-300 focus-visible:ring-2 focus-visible:ring-white/70">
      {children}
    </button>
  );
}

const STATE_LABEL: Record<OwnState, string> = { watching: "Watching", watched: "Watched", watchlist: "Watchlist" };

/** The viewer's relation, quiet: an icon and a word. */
export function StateMark({ own, className = "" }: { own: OwnShow; className?: string }) {
  const Icon = own.state === "watched" ? SmallCheckIcon : own.state === "watching" ? TvIcon : null;
  return (
    <span className={`inline-flex items-center gap-1 text-xs text-gray-400 ${className}`}>
      {Icon ? <Icon className="h-3.5 w-3.5" /> : <BookmarkIcon filled className="h-3 w-3" />}
      {STATE_LABEL[own.state]}
    </span>
  );
}

/** A tap target on a row's end: the watchlist, outline or filled. */
export function BookmarkButton({ on, title, onToggle }: { on: boolean; title: string; onToggle: () => void }) {
  return (
    <button
      type="button"
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onToggle();
      }}
      aria-pressed={on}
      aria-label={on ? `Remove ${title} from watchlist` : `Add ${title} to watchlist`}
      className={`-mr-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-white/70 ${on ? "text-gray-200" : "text-gray-600 active:text-gray-300"}`}
    >
      <BookmarkIcon filled={on} className="h-5 w-5" />
    </button>
  );
}

// ---------------------------------------------------------------- rows

/**
 * A show row. size "m" (direction A): a 48px poster, title, the context
 * line, the original title when it differs; the viewer's state (and stars)
 * under it; a watchlist bookmark on the end when the show is not already
 * theirs. size "s" (direction B's list under the top hit): the 40px thumb.
 */
export function ShowRow({
  show,
  own,
  size = "m",
  onOpen,
  onToggleWatchlist,
  priority = false,
}: {
  show: RowShow;
  own: OwnShow | undefined;
  size?: "m" | "s";
  onOpen: (s: RowShow) => void;
  onToggleWatchlist?: (s: RowShow) => void;
  priority?: boolean;
}) {
  const line = contextLine(show);
  const box =
    size === "m"
      ? "relative aspect-[2/3] w-12 shrink-0 overflow-hidden rounded bg-raised"
      : THUMB_POSTER_BOX;
  const canBookmark = onToggleWatchlist && (!own || own.state === "watchlist");
  return (
    <li className="flex items-center gap-1">
      <Link
        href={showHref(show.tmdbId)}
        prefetch={false}
        onClick={() => onOpen(show)}
        className={`flex min-w-0 flex-1 items-center gap-3 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-white/70 ${size === "m" ? "py-1.5" : "min-h-14 py-1"}`}
      >
        <Poster url={posterSrc(show.posterPath, "w185")} sizes={size === "m" ? "48px" : "40px"} box={box} priority={priority} fallback={null} />
        <span className="min-w-0 flex-1 leading-tight">
          <span className="block truncate text-[15px] text-gray-100">{show.title}</span>
          {line && <span className="mt-0.5 block truncate text-sm text-gray-500">{line}</span>}
          {size === "m" && show.originalTitle && (
            <span className="mt-0.5 block truncate text-sm text-gray-600">{show.originalTitle}</span>
          )}
          {own && own.state !== "watchlist" && (
            <span className="mt-1 flex items-center gap-2">
              <StateMark own={own} />
              {own.rating ? <StarRow value={own.rating} size={11} gap={1} /> : null}
            </span>
          )}
        </span>
      </Link>
      {canBookmark && (
        <BookmarkButton on={own?.state === "watchlist"} title={show.title} onToggle={() => onToggleWatchlist(show)} />
      )}
    </li>
  );
}

export function ShowRowSkeleton({ size = "m", count = 6 }: { size?: "m" | "s"; count?: number }) {
  return (
    <ul aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <li key={i} className={`flex items-center gap-3 ${size === "m" ? "py-1.5" : "min-h-14 py-1"}`}>
          <span className={`${size === "m" ? "h-[72px] w-12" : "h-[60px] w-10"} shrink-0 rounded bg-raised`} />
          <span className="flex-1">
            <span className="block h-3.5 w-2/5 rounded bg-raised" />
            <span className="mt-2 block h-3 w-1/4 rounded bg-raised/70" />
          </span>
        </li>
      ))}
    </ul>
  );
}

const avatarBox =
  "relative flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-full bg-raised text-sm font-semibold uppercase text-gray-400";

/** A person row (TMDB): photo, name, the TV titles they're known for. */
export function PersonRow({ person, compact = false }: { person: PersonHit; compact?: boolean }) {
  const line = person.knownForTv.length ? person.knownForTv.join(", ") : person.department;
  return (
    <li>
      <Link href={personHref(person.tmdbId)} prefetch={false} className={`flex items-center gap-3 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-white/70 ${compact ? "min-h-14 py-1" : "py-1.5"}`}>
        <span className={compact ? avatarBox.replace("h-12 w-12", "h-10 w-10") : avatarBox}>
          {person.profileUrl ? (
            <Image src={person.profileUrl} alt="" fill sizes="48px" className="object-cover" />
          ) : (
            <span aria-hidden="true">{person.name.charAt(0)}</span>
          )}
        </span>
        <span className="min-w-0 flex-1 leading-tight">
          <span className="block truncate text-[15px] text-gray-100">{person.name}</span>
          {line && <span className="mt-0.5 block truncate text-sm text-gray-500">{line}</span>}
        </span>
      </Link>
    </li>
  );
}

/** "People named “x”": the on-demand person search, as a quiet row. */
export function PeopleLink({ query, onClick }: { query: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="flex min-h-12 w-full items-center gap-3 rounded-lg text-left text-[15px] text-gray-400 outline-none active:text-gray-200 focus-visible:ring-2 focus-visible:ring-white/70">
      <span className="flex h-12 w-12 shrink-0 items-center justify-center">
        <SmallSearchIcon className="h-5 w-5" />
      </span>
      <span className="min-w-0 truncate">People named &ldquo;{query.trim()}&rdquo;</span>
    </button>
  );
}

/** Recent searches as rows: tap to search again, × to forget one. */
export function RecentQueryRows({ queries, onPick, onForget }: { queries: { q: string }[]; onPick: (q: string) => void; onForget: (q: string) => void }) {
  return (
    <ul>
      {queries.map(({ q }) => (
        <li key={q} className="flex items-center">
          <button type="button" onClick={() => onPick(q)} className="flex min-h-11 min-w-0 flex-1 items-center gap-3 text-left text-[15px] text-gray-200 outline-none focus-visible:ring-2 focus-visible:ring-white/70">
            <SmallSearchIcon className="h-[18px] w-[18px] shrink-0 text-gray-500" />
            <span className="truncate">{q}</span>
          </button>
          <button type="button" onClick={() => onForget(q)} aria-label={`Remove “${q}”`} className="-mr-2 flex h-11 w-11 items-center justify-center text-gray-600 outline-none active:text-gray-300 focus-visible:ring-2 focus-visible:ring-white/70">
            <CloseIcon className="h-4 w-4" strokeWidth={2} />
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Recent searches as pills (direction B). */
export function RecentQueryPills({ queries, onPick }: { queries: { q: string }[]; onPick: (q: string) => void }) {
  return (
    <div className="flex flex-wrap gap-2">
      {queries.map(({ q }) => (
        <button key={q} type="button" onClick={() => onPick(q)} className="h-9 max-w-full truncate rounded-full bg-surface px-4 text-sm text-gray-200 outline-none active:bg-raised focus-visible:ring-2 focus-visible:ring-white/70">
          {q}
        </button>
      ))}
    </div>
  );
}

/** Nothing found: one line, and the near misses when there are some. */
export function NothingFound({ query }: { query: string }) {
  return (
    <p className="py-6 text-center text-sm text-gray-500">
      No shows match &ldquo;{query.trim()}&rdquo;
    </p>
  );
}

export function SearchError({ onRetry }: { onRetry?: () => void }) {
  return (
    <p className="py-6 text-center text-sm text-gray-500">
      Search didn&rsquo;t answer.{" "}
      {onRetry && (
        <button type="button" onClick={onRetry} className="text-gray-300 underline decoration-gray-700 underline-offset-4">
          Try again
        </button>
      )}
    </p>
  );
}
