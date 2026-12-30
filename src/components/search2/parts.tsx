"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { SmallTmdbPoster } from "@/components/ui/Poster";
import { smallProfileSrc } from "@/lib/tmdbCdnImage";
import { sectionHeading } from "@/components/ui/headings";
import { BookmarkIcon } from "@/components/ui/icons/BookmarkIcon";
import { CloseIcon } from "@/components/ui/icons/CloseIcon";
import { SmallCheckIcon } from "@/components/ui/icons/SmallCheckIcon";
import { SmallSearchIcon } from "@/components/ui/icons/SmallSearchIcon";
import { TvIcon } from "@/components/ui/icons/TvIcon";
import { StarRow } from "@/components/Stars";
import { handleAsName } from "@/lib/displayName";
import { RELATION_LABEL } from "@/lib/members";
import { personHref, profileHref, showHref } from "@/lib/routes";
import { KIND_GENRES, countryLabel } from "@/lib/searchText";
import { posterSrc, type MemberResult, type OwnShow, type OwnState, type PersonHit, type ShowHit } from "@/components/search2/types";

// ---------------------------------------------------------------- data

/** A row's show: a search hit, or a recent one (fewer facts). */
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

/**
 * Recent matches first (they are the likeliest pick and they appear on the
 * first keystroke), then the search's own shows without them. A recent
 * match the search also found takes the search's richer facts.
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
    <button
      type="button"
      onClick={onClick}
      className="-mr-2 h-8 rounded px-2 text-sm text-gray-500 outline-none active:text-gray-300 focus-visible:ring-2 focus-visible:ring-white/70"
    >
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

/** A 44px round tap target on a row's end. */
const endButton =
  "-mr-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-white/70";

/** The watchlist bookmark on a row's end, outline or filled. */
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
      className={`${endButton} ${on ? "text-gray-200" : "text-gray-600 active:text-gray-300"}`}
    >
      <BookmarkIcon filled={on} className="h-5 w-5" />
    </button>
  );
}

/** A Recent row's ×: forget this one. */
export function RemoveButton({ name, onRemove }: { name: string; onRemove: () => void }) {
  return (
    <button type="button" onClick={onRemove} aria-label={`Remove ${name} from recent`} className={`${endButton} text-gray-600 active:text-gray-300`}>
      <CloseIcon className="h-4 w-4" strokeWidth={2} />
    </button>
  );
}

// ---------------------------------------------------------------- rows

/**
 * A show row: a 48px poster, the title in full, the context line, the
 * original title when it differs, then the viewer's state (and stars). The
 * end holds `end` (a Recent row's ×) or, when the show isn't already
 * theirs, the watchlist bookmark.
 */
export function ShowRow({
  show,
  own,
  onOpen,
  onToggleWatchlist,
  end,
  priority = false,
}: {
  show: RowShow;
  own: OwnShow | undefined;
  onOpen: (s: RowShow) => void;
  onToggleWatchlist?: (s: RowShow) => void;
  end?: ReactNode;
  priority?: boolean;
}) {
  const line = contextLine(show);
  const canBookmark = !end && onToggleWatchlist && (!own || own.state === "watchlist");
  return (
    <li className="flex items-center gap-1">
      <Link
        href={showHref(show.tmdbId)}
        prefetch={false}
        onClick={() => onOpen(show)}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-lg py-1.5 outline-none focus-visible:ring-2 focus-visible:ring-white/70"
      >
        {/* Straight from TMDB's image CDN (lib/tmdbCdnImage), never through
            the image optimizer: no server work for a search row's poster. */}
        <SmallTmdbPoster
          url={posterSrc(show.posterPath, "w185")}
          sizes="48px"
          box="relative aspect-[2/3] w-12 shrink-0 overflow-hidden rounded bg-raised"
          priority={priority}
          fallback={null}
        />
        <span className="min-w-0 flex-1 leading-tight">
          <span className="block truncate text-[15px] text-gray-100">{show.title}</span>
          {line && <span className="mt-0.5 block truncate text-sm text-gray-500">{line}</span>}
          {show.originalTitle && <span className="mt-0.5 block truncate text-sm text-gray-600">{show.originalTitle}</span>}
          {own && own.state !== "watchlist" && (
            <span className="mt-1 flex items-center gap-2">
              <StateMark own={own} />
              {own.rating ? <StarRow value={own.rating} size={11} gap={1} /> : null}
            </span>
          )}
        </span>
      </Link>
      {end}
      {canBookmark && <BookmarkButton on={own?.state === "watchlist"} title={show.title} onToggle={() => onToggleWatchlist(show)} />}
    </li>
  );
}

export function ShowRowSkeleton({ count = 6 }: { count?: number }) {
  return (
    <ul aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <li key={i} className="flex items-center gap-3 py-1.5">
          <span className="h-[72px] w-12 shrink-0 rounded bg-raised" />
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
const roundRowLink = "flex min-w-0 flex-1 items-center gap-3 rounded-lg py-1.5 outline-none focus-visible:ring-2 focus-visible:ring-white/70";

/** A round-avatar row: a TMDB person or a tvlog member (and their Recent rows). */
function RoundRow({
  href,
  name,
  line,
  image,
  tmdbImage,
  onOpen,
  end,
}: {
  href: string;
  name: string;
  line: string | null;
  image: string | null;
  /** A TMDB photo (straight from TMDB's CDN) rather than a member's avatar URL. */
  tmdbImage: boolean;
  onOpen?: () => void;
  end?: ReactNode;
}) {
  return (
    <li className="flex items-center gap-1">
      <Link href={href} prefetch={false} onClick={onOpen} className={roundRowLink}>
        <span className={avatarBox}>
          {image && tmdbImage ? (
            // eslint-disable-next-line @next/next/no-img-element -- TMDB's own w185 copy (lib/tmdbCdnImage); no optimizer job
            <img src={smallProfileSrc(image)} alt="" decoding="async" loading="lazy" className="absolute inset-0 h-full w-full object-cover" />
          ) : image ? (
            // eslint-disable-next-line @next/next/no-img-element -- a small third-party avatar; no optimizer round trip
            <img src={image} alt="" width={48} height={48} referrerPolicy="no-referrer" className="h-12 w-12 object-cover" />
          ) : (
            <span aria-hidden="true">{name.charAt(0)}</span>
          )}
        </span>
        <span className="min-w-0 flex-1 leading-tight">
          <span className="block truncate text-[15px] text-gray-100">{name}</span>
          {line && <span className="mt-0.5 block truncate text-sm text-gray-500">{line}</span>}
        </span>
      </Link>
      {end}
    </li>
  );
}

/** A TMDB person: photo, name, the TV titles they're known for. */
export function PersonRow({ person, onOpen, end }: { person: PersonHit; onOpen?: (p: PersonHit) => void; end?: ReactNode }) {
  return (
    <RoundRow
      href={personHref(person.tmdbId)}
      name={person.name}
      line={person.knownForTv.length ? person.knownForTv.join(", ") : person.department}
      image={person.profileUrl}
      tmdbImage
      onOpen={onOpen ? () => onOpen(person) : undefined}
      end={end}
    />
  );
}

/** A tvlog member: avatar, name, @handle and a quiet "Friends" / "Following" / "Follows you". */
export function MemberRow({ member, onOpen }: { member: MemberResult; onOpen?: (m: MemberResult) => void }) {
  const name = member.name || handleAsName(member.handle);
  return (
    <RoundRow
      href={profileHref(member.handle)}
      name={name}
      line={`@${member.handle}${member.relation ? ` · ${RELATION_LABEL[member.relation]}` : ""}`}
      image={member.avatar}
      tmdbImage={false}
      onOpen={onOpen ? () => onOpen(member) : undefined}
    />
  );
}

/** A Recent person or member, from what was stored when it was opened. */
export function RecentRoundRow({
  kind,
  id,
  name,
  line,
  image,
  end,
}: {
  kind: "person" | "member";
  id: string;
  name: string;
  line: string | null;
  image: string | null;
  end: ReactNode;
}) {
  return (
    <RoundRow
      href={kind === "person" ? personHref(Number(id)) : profileHref(id)}
      name={name}
      line={line}
      image={image}
      tmdbImage={kind === "person"}
      end={end}
    />
  );
}

/** "People named “x”": the on-demand person search, as a quiet row. */
export function PeopleLink({ query, onClick }: { query: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex min-h-12 w-full items-center gap-3 rounded-lg text-left text-[15px] text-gray-400 outline-none active:text-gray-200 focus-visible:ring-2 focus-visible:ring-white/70"
    >
      <span className="flex h-12 w-12 shrink-0 items-center justify-center">
        <SmallSearchIcon className="h-5 w-5" />
      </span>
      <span className="min-w-0 truncate">People named &ldquo;{query.trim()}&rdquo;</span>
    </button>
  );
}

/** A centred quiet line (nothing found, slow down, an error). */
export function QuietLine({ children }: { children: ReactNode }) {
  return <p className="py-6 text-center text-sm text-gray-500">{children}</p>;
}
