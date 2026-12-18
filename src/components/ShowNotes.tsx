// Server components for the notes and "Watched by" of show, season and
// episode pages. Each is meant to sit inside <Suspense fallback={null}>: the
// first read after a restart builds the watch index (a full pass over the
// diary), and the rest of the page shouldn't wait on it.
import { getShowDiaryWatches } from "@/lib/showNotes";
import type { EpisodeWatch } from "@/lib/watchIndex";
import { notesHref } from "@/lib/routes";
import NotesTabs from "@/components/NotesTabs";
import WatchedByLine from "@/components/WatchedByLine";
import { fixtureWatchers, watchedByFixtureCount } from "@/lib/watchedByFixture";
import { WATCHED_BY_ENABLED, friendsOnlyHere, mergeNotes, ownAsAuthor, ownNotesHere, publicNotesHere, watchedByHere } from "@/lib/notesHere";
import { EpisodeNotes } from "@/components/DiaryNotes";
import { getAuthedAgent } from "@/lib/atproto/agent";
import { getSession } from "@/lib/session";
import { friendsRouteFor } from "@/lib/friendsNotes/access";
import { friendsActivity } from "@/lib/friendsNotes/server";
import { currentTier, takeGuestProfileRead } from "@/lib/tiers/server";

/** The episode page's "Add a note", for a logged episode with no note yet. */
export async function EpisodeNote({
  tmdbId,
  season,
  episode,
}: {
  tmdbId: number;
  season: number;
  episode: number;
}) {
  const watches = (await getShowDiaryWatches(tmdbId, "episode")).filter(
    (w) => w.season === season && w.episode === episode,
  );
  if (watches.length === 0) return null;
  // Its notes are listed by the Notes section (NotesHere); here only the
  // "Add a note" of a logged episode without one.
  if (watches.some((w) => w.note)) return null;
  const author = (await getSession()).did;
  if (!author) return null;
  const props = watches.map((w) => ({
    rkey: w.rkey,
    watchedAt: w.watchedAt,
    ...(w.watchedAtPrecision ? { watchedAtPrecision: w.watchedAtPrecision } : {}),
    note: w.note,
    notePrivate: w.notePrivate,
    noteFriends: w.noteFriends,
    ...(w.tags && w.tags.length > 0 ? { tags: w.tags } : {}),
  }));
  // Remount when the server data changes (a new log refreshes the page), so
  // the client state starts from it rather than its first props.
  const key = props.map((w) => `${w.rkey}:${w.notePrivate ? "p" : w.noteFriends ? "f" : ""}:${w.note ?? ""}:${(w.tags ?? []).join(",")}`).join("|");
  return <EpisodeNotes key={key} author={author} label={`S${season}E${episode}`} watches={props} />;
}


/**
 * The Notes section of a show, season or episode page: All | Following |
 * You (src/components/NotesTabs.tsx, src/lib/notesHere.ts). The public rows
 * (three indexed SQLite reads with a LIMIT, run together) render at once;
 * the friends-only notes of mutuals go to the client as a promise and join
 * the Following tab when they arrive (their own time budget). Its own
 * <Suspense fallback={null}> on the page; anything that goes wrong renders
 * nothing.
 */
export async function NotesHere({
  tmdbId,
  season,
  episode,
  diary,
}: {
  tmdbId: number;
  season?: number;
  episode?: number;
  diary?: Promise<EpisodeWatch[]>;
}) {
  try {
    const agent = await getAuthedAgent();
    const viewer = agent?.did;
    if (!agent || !viewer) return null;
    const where = { tmdbId, season, episode };
    const extra = (async () => {
      const session = await getSession();
      const route = await friendsRouteFor(agent, session);
      // The viewer may be an author too: their member list, when due.
      if (route?.access === "ok") friendsActivity(agent, viewer);
      const tier = await currentTier();
      return friendsOnlyHere({
        agent,
        viewer,
        access: route?.access,
        where,
        guest: tier?.tier === "guest" ? takeGuestProfileRead : undefined,
      });
    })().catch(() => ({ items: [], needsGrant: false, more: false }));
    const [all, following, mine] = await Promise.all([
      publicNotesHere(viewer, where, "all"),
      publicNotesHere(viewer, where, "following"),
      ownNotesHere(viewer, where, diary).catch(() => []),
    ]);
    // All holds the viewer's own notes too (every home: only they see them).
    const allWithMine = mergeNotes(all, await ownAsAuthor(viewer, mine));
    return (
      <NotesTabs
        all={allWithMine}
        following={following}
        you={mine}
        extra={extra}
        hrefs={{
          all: notesHref(tmdbId, { season, episode, who: "all" }),
          following: notesHref(tmdbId, { season, episode, who: "following" }),
          you: notesHref(tmdbId, { season, episode, who: "you" }),
        }}
      />
    );
  } catch {
    return null;
  }
}

/**
 * "Watched by" on a show, season or episode page: people the viewer follows
 * on tvlog who logged it (src/lib/notesHere.ts watchedByHere; index only).
 * Signed-in viewers only; nothing when nobody did, or on any failure.
 */
export async function WatchedBy({
  tmdbId,
  season,
  episode,
  what,
  className,
}: {
  tmdbId: number;
  season?: number;
  episode?: number;
  what: string;
  className?: string;
}) {
  // Held back (WATCHED_BY_ENABLED): nothing rendered, nothing read.
  if (!WATCHED_BY_ENABLED) return null;
  try {
    const viewer = (await getSession()).did;
    if (!viewer) return null;
    const fixture = watchedByFixtureCount();
    const { people, total } = fixture
      ? { people: fixtureWatchers(fixture), total: fixture }
      : await watchedByHere(viewer, { tmdbId, season, episode });
    if (people.length === 0) return null;
    return <WatchedByLine people={people} total={total} what={what} className={className} />;
  } catch {
    return null;
  }
}
