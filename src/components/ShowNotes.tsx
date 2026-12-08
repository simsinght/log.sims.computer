// Server components that read the account's diary notes for a show and hand
// them to the client note UI. Both are meant to sit inside <Suspense
// fallback={null}>: the first read after a restart builds the watch index (a
// full pass over the diary), and the rest of the page shouldn't wait on it.
import { getSeasonEpisodes } from "@/lib/tmdb";
import { getShowDiaryWatches } from "@/lib/showNotes";
import type { EpisodeWatch } from "@/lib/watchIndex";
import { episodeHref, profileHref } from "@/lib/routes";
import {
  EpisodeNotes,
  FriendNotesGrant,
  FriendNotesSection,
  NotesSection,
  type FriendNoteEntry,
  type NoteListItem,
} from "@/components/DiaryNotes";
import { getAuthedAgent } from "@/lib/atproto/agent";
import { getSession } from "@/lib/session";
import { friendsRouteFor } from "@/lib/friendsNotes/access";
import { friendNotesForPage } from "@/lib/friendsNotes/server";
import { currentTier, takeGuestProfileRead } from "@/lib/tiers/server";

// "S2 · E4 — Title" (just "S2 · E4" when TMDB has no title for it).
function episodeLabel(season: number, episode: number, name?: string): string {
  const base = `S${season} · E${episode}`;
  const trimmed = name?.trim();
  return trimmed ? `${base} — ${trimmed}` : base;
}

/**
 * Every note on the show's episodes — or one season's, with `season` — in
 * episode order (specials last), oldest watch first within an episode.
 * `diary` is the page's own getShowDiaryWatches read when it already started
 * one (for the episode rows' first-watched dates), so the two share it.
 */
export async function ShowNotes({
  tmdbId,
  season,
  diary,
}: {
  tmdbId: number;
  season?: number;
  diary?: Promise<EpisodeWatch[]>;
}) {
  const watches = (
    await (diary ?? getShowDiaryWatches(tmdbId, "notes"))
  ).filter(
    (w) => w.note && (season === undefined || w.season === season),
  );
  if (watches.length === 0) return null;

  // Episode titles for the labels: one (cached) season listing per season
  // that has a note. A failed listing just leaves those labels untitled.
  const seasons = [...new Set(watches.map((w) => w.season))];
  const names = new Map<string, string>();
  await Promise.all(
    seasons.map(async (s) => {
      const eps = await getSeasonEpisodes(tmdbId, s).catch(() => []);
      for (const e of eps) names.set(`${s}-${e.episodeNumber}`, e.name);
    }),
  );

  const items: NoteListItem[] = watches
    .slice()
    // getShowWatches is already in episode order; only move specials last.
    .sort((a, b) => Number(a.season === 0) - Number(b.season === 0))
    .map((w) => ({
      rkey: w.rkey,
      watchedAt: w.watchedAt,
      ...(w.watchedAtPrecision ? { watchedAtPrecision: w.watchedAtPrecision } : {}),
      note: w.note as string,
      notePrivate: w.notePrivate,
      noteFriends: w.noteFriends,
      label: episodeLabel(w.season, w.episode, names.get(`${w.season}-${w.episode}`)),
      href: episodeHref(tmdbId, w.season, w.episode),
    }));

  const key = items
    .map((i) => `${i.rkey}:${i.notePrivate ? "p" : i.noteFriends ? "f" : ""}:${i.note}`)
    .join("|");
  return <NotesSection key={key} items={items} />;
}

/** The episode page's own note(s), or an "Add a note" for a logged episode. */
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
  const props = watches.map((w) => ({
    rkey: w.rkey,
    watchedAt: w.watchedAt,
    ...(w.watchedAtPrecision ? { watchedAtPrecision: w.watchedAtPrecision } : {}),
    note: w.note,
    notePrivate: w.notePrivate,
    noteFriends: w.noteFriends,
  }));
  // Remount when the server data changes (a new log refreshes the page), so
  // the client state starts from it rather than its first props.
  const key = props
    .map((w) => `${w.rkey}:${w.notePrivate ? "p" : w.noteFriends ? "f" : ""}:${w.note ?? ""}`)
    .join("|");
  return (
    <EpisodeNotes key={key} label={`S${season}E${episode}`} watches={props} />
  );
}

/**
 * Friends' notes on the show, one season, or one episode: friends-only
 * notes of the viewer's tvlog mutuals (src/lib/friendsNotes), read with the
 * viewer's own space credential. Meant for its own <Suspense fallback={null}>:
 * it has a hard time budget (friendNotesForPage), and anything that goes
 * wrong renders nothing. A viewer whose sign-in can't read them sees, once,
 * a quiet line offering the sign-in instead.
 */
export async function FriendNotes({
  tmdbId,
  season,
  episode,
}: {
  tmdbId: number;
  season?: number;
  episode?: number;
}) {
  try {
    const agent = await getAuthedAgent();
    const viewer = agent?.did;
    if (!agent || !viewer) return null;
    const session = await getSession();
    const route = await friendsRouteFor(agent, session);
    const tier = await currentTier();
    const result = await friendNotesForPage({
      agent,
      viewer,
      access: route?.access,
      where: { tmdbId, season, episode },
      guest: tier?.tier === "guest" ? takeGuestProfileRead : undefined,
    });
    if (result.needsGrant) return <FriendNotesGrant />;
    if (result.items.length === 0) return null;
    const onEpisode = episode !== undefined;
    const names = new Map<string, string>();
    if (!onEpisode) {
      const seasons = [...new Set(result.items.map((i) => i.season).filter((n): n is number => n !== null))];
      await Promise.all(
        seasons.map(async (sn) => {
          const eps = await getSeasonEpisodes(tmdbId, sn).catch(() => []);
          for (const e of eps) names.set(`${sn}-${e.episodeNumber}`, e.name);
        }),
      );
    }
    const items: FriendNoteEntry[] = result.items.map((it) => ({
      key: `${it.did}/${it.rkey}`,
      name: it.name,
      profileHref: profileHref(it.handle ?? it.did),
      avatar: it.avatar,
      text: it.text,
      at: new Date(it.updatedMs || Date.now()).toISOString(),
      ...(!onEpisode && it.season !== null && it.episode !== null
        ? {
            label: episodeLabel(it.season, it.episode, names.get(`${it.season}-${it.episode}`)),
            href: episodeHref(tmdbId, it.season, it.episode),
          }
        : {}),
    }));
    return <FriendNotesSection items={items} more={result.more} />;
  } catch {
    return null;
  }
}
