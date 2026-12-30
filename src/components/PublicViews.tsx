import Image from "next/image";
import Link from "next/link";
import { NoteHead } from "@/components/NotePage";
import ProfileHeader, { profilePageClass } from "@/components/ProfileHeader";
import FollowCounts from "@/components/FollowCounts";
import ListTile from "@/components/ListTile";
import ProfileNotesRow from "@/components/ProfileNotesRow";
import { CardRow, CardRowItem, FavoritesSection, RecentRow } from "@/components/ProfileRows";
import { sectionHeading } from "@/components/ui/headings";
import { initials } from "@/lib/format";
import { loginPath } from "@/lib/authGate";
import { personFollowingHref, personListHref, profileHref } from "@/lib/routes";
import type { PublicNote, PublicProfile } from "@/lib/signedOut";

/**
 * What a signed-out visitor sees of a public note and of a profile (the
 * preview shell, src/app/preview; data: src/lib/signedOut.ts). Read-only:
 * no heart, no reply box, no edit, no follow. Links into the app (a list,
 * "See all", someone's following) go through sign-in as before; show pages
 * and profiles answer signed-out visitors themselves.
 */

/** The quiet way in, at the foot of both pages. */
function SignInLine({ path, text }: { path: string; text: string }) {
  return (
    <div className="mt-10 flex flex-col items-center gap-3 border-t border-gray-800/70 pt-8 text-center">
      <p className="text-sm text-gray-500">{text}</p>
      <Link
        href={loginPath(path)}
        prefetch={false}
        className="rounded-full bg-white px-6 py-2.5 text-sm font-semibold text-black transition-colors hover:bg-gray-200"
      >
        Sign in
      </Link>
    </div>
  );
}

export function PublicNoteView({ note, path }: { note: PublicNote; path: string }) {
  return (
    <div className="container mx-auto max-w-2xl px-4 pb-16 sm:pt-6">
      <article data-note-page="public" data-signed-out>
        <NoteHead
          note={{
            author: { did: note.author.did, name: note.author.name, handle: note.author.handle, avatar: note.author.avatar },
            tmdbId: note.tmdbId,
            title: note.title,
            episodeTitle: note.episodeTitle,
            seasonName: note.seasonName,
            season: note.season,
            episode: note.episode,
            watchedAt: note.watchedAt,
            precision: note.precision,
            rewatch: note.rewatch,
            stillUrl: note.stillUrl,
            posterUrl: note.posterUrl,
          }}
          home={null}
        />
        <div className="mt-5 space-y-4 break-words text-[17px] leading-relaxed text-gray-100" data-note-text>
          {note.text.split(/\n\s*\n/).map((para, i) => (
            <p key={i} className="whitespace-pre-wrap">
              {para}
            </p>
          ))}
        </div>
        {note.replies.length > 0 && (
          <section aria-label="Replies" className="mt-6 border-t border-gray-800/70 pt-4" data-note-replies>
            <ul className="space-y-5">
              {note.replies.map((r) => (
                <li key={r.rkey} className="flex gap-3">
                  <span className="relative mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#2a2a2a] text-[11px] font-semibold text-gray-300">
                    {r.avatar ? (
                      <Image src={r.avatar} alt="" fill sizes="28px" className="object-cover" />
                    ) : (
                      <span aria-hidden>{initials(r.name).slice(0, 1)}</span>
                    )}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-gray-200">{r.name}</p>
                    <p className="mt-0.5 whitespace-pre-wrap break-words text-[15px] leading-relaxed text-gray-200">{r.text}</p>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}
        <SignInLine path={path} text="Like or reply, and keep your own TV log." />
      </article>
    </div>
  );
}

export function PublicProfileView({ profile, path }: { profile: PublicProfile; path: string }) {
  const { actor } = profile;
  const canonical = actor.handle ?? actor.did;
  const href = personFollowingHref(canonical);
  return (
    // No app header signed out: the room it would take, so the profile's own
    // header (which sits up under it on a phone) starts below the status bar.
    <div className={`${profilePageClass} pt-16 sm:pt-10`} data-signed-out>
      <ProfileHeader
        handle={actor.handle ?? actor.did}
        displayName={actor.name}
        avatar={actor.avatar ?? undefined}
        sharePath={profileHref(canonical)}
        readOnly
        counts={
          <FollowCounts
            parts={[
              { label: "Following", n: profile.following, href },
              { label: "Followers", n: profile.followers, href: `${href}#followers` },
            ]}
          />
        }
      />
      {profile.recent.length === 0 && profile.favorites.length === 0 && profile.lists.length === 0 ? (
        <p className="mt-10 text-center text-sm text-gray-500">Nothing logged yet.</p>
      ) : null}
      {/* No "See all" to their history here: that page is for signed-in visitors. */}
      {profile.recent.length > 0 && (
        <section aria-labelledby="recent-heading" className="mt-6 sm:mt-8">
          <h2 id="recent-heading" className={`mb-3 ${sectionHeading}`}>
            Recently watched
          </h2>
          <RecentRow seasons={profile.recent} />
        </section>
      )}
      <FavoritesSection favorites={profile.favorites} seeAllHref={`${profileHref(canonical)}/favorites`} />
      {profile.lists.length > 0 && (
        <section aria-labelledby="lists-heading" className="mt-8">
          <h2 id="lists-heading" className={`mb-3 ${sectionHeading}`}>
            Lists
          </h2>
          <CardRow>
            {profile.lists.slice(0, 12).map((list) => (
              <CardRowItem key={list.rkey}>
                <ListTile list={list} href={personListHref(canonical, list.rkey)} />
              </CardRowItem>
            ))}
          </CardRow>
        </section>
      )}
      {/* Their public notes; the list itself is for signed-in visitors (the tap signs in first, as Favorites' "See all"). */}
      <ProfileNotesRow count={profile.notes} href={`${profileHref(canonical)}/notes`} />
      <SignInLine path={path} text={`Follow ${actor.name} and keep your own TV log.`} />
    </div>
  );
}
