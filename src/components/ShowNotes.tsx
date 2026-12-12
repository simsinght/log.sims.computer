// Server components for the notes and "Watched by" of show, season and
// episode pages. Each is meant to sit inside <Suspense fallback={null}>: the
// first read after a restart builds the watch index (a full pass over the
// diary), and the rest of the page shouldn't wait on it.
import { getShowDiaryWatches } from "@/lib/showNotes";
import type { EpisodeWatch } from "@/lib/watchIndex";
import { notesHref } from "@/lib/routes";
import NotesTabs from "@/components/NotesTabs";
import WatchedByLine from "@/components/WatchedByLine";
import { PREVIEW_ROWS, friendsNotesHere, ownNotesHere, previewRows, watchedByHere } from "@/lib/notesHere";
import { EpisodeNotes, FriendNotesGrant } from "@/components/DiaryNotes";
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
 * The Notes section of a show, season or episode page: Friends | You
 * (src/components/NotesTabs.tsx). Friends: public and friends-only notes of
 * current mutuals (src/lib/notesHere.ts); You: the viewer's own. Its own
 * <Suspense fallback={null}>: friends' notes have a hard time budget, and
 * anything that goes wrong renders nothing.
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
    const session = await getSession();
    const route = await friendsRouteFor(agent, session);
    // The viewer may be an author too: their member list, when due.
    if (route?.access === "ok") friendsActivity(agent, viewer);
    const tier = await currentTier();
    const where = { tmdbId, season, episode };
    const [friends, mine] = await Promise.all([
      friendsNotesHere({
        agent,
        viewer,
        access: route?.access,
        where,
        guest: tier?.tier === "guest" ? takeGuestProfileRead : undefined,
      }).catch(() => ({ items: [], needsGrant: false, more: false })),
      ownNotesHere(viewer, where, diary).catch(() => []),
    ]);
    const friendsPreview = previewRows(friends.items);
    const youPreview = mine.slice(0, PREVIEW_ROWS);
    return (
      <NotesTabs
        friends={friendsPreview}
        you={youPreview}
        friendsAll={
          friends.items.length > friendsPreview.length || friends.more
            ? notesHref(tmdbId, { season, episode, who: "friends" })
            : null
        }
        youAll={mine.length > youPreview.length ? notesHref(tmdbId, { season, episode, who: "you" }) : null}
        after={friends.needsGrant ? <FriendNotesGrant /> : undefined}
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
}: {
  tmdbId: number;
  season?: number;
  episode?: number;
  what: string;
}) {
  try {
    const viewer = (await getSession()).did;
    if (!viewer) return null;
    const { people, total } = await watchedByHere(viewer, { tmdbId, season, episode });
    if (people.length === 0) return null;
    return <WatchedByLine people={people} total={total} what={what} />;
  } catch {
    return null;
  }
}
