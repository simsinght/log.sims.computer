/**
 * What a signed-out visitor sees of a profile or a public note (the preview
 * shell's full read-only views, src/app/preview). Everything here comes from
 * what tvlog already holds, and nothing else:
 *
 *  - accounts: the appview index only. A handle is looked up in the index's
 *    accounts table, never resolved on the network, so an account tvlog
 *    doesn't index is the same generic answer as one that doesn't exist
 *    (this can't be used to probe the network for accounts).
 *  - records: the index's copy of public-repo records (logs, favorites,
 *    public lists, follows, public replies). Never a PDS read, never a
 *    space (friends-only notes and lists, private notes, a diary kept in a
 *    space), never anything only the account's mutuals may see.
 *  - TMDB: the cache, read cache-only (never a TMDB request, not even a
 *    background refresh); a show the cache doesn't hold is left out.
 *  - names and avatars: the index's directory and its cached profiles.
 *
 * Nothing here registers an account, starts a backfill or resolves a
 * handle. Counts go to the metrics (signedOut.*), never who or what.
 */
import { getStore } from "@/lib/appview/service";
import { publicActor, type PublicActor } from "@/lib/signedOutActor";
export { publicActor, type PublicActor };
import { indexedDisplayName } from "@/lib/displayNameServer";
import { friendName } from "@/lib/friends/feed";
import { handleAsName } from "@/lib/displayName";
import { count } from "@/lib/metrics/counters";
import { personDataFromIndex } from "@/lib/social/person";
import { getSeasonEpisodesCachedOnly, getShowDetailCachedOnly, tmdbImageUrl, type ShowDetail } from "@/lib/tmdb";
import { buildNotePreview } from "@/lib/preview/note";
import { deriveWatch } from "@/lib/appview/derive";
import type { Favorite } from "@/lib/favorites";
import type { CustomList } from "@/lib/lists";
import type { RecentSeason } from "@/lib/recentWatches";

function store() {
  try {
    return getStore();
  } catch {
    return null;
  }
}

export interface PublicProfile {
  actor: PublicActor;
  following: number;
  followers: number;
  recent: RecentSeason[];
  favorites: Favorite[];
  lists: CustomList[];
  // How many public notes (the index: peopleHereStore.notesByAuthor with no
  // viewer, the reader behind every profile's Notes row; no text read).
  notes: number;
}

async function cachedShows(ids: number[]): Promise<Map<number, ShowDetail>> {
  const out = new Map<number, ShowDetail>();
  await Promise.all(
    [...new Set(ids)].map(async (id) => {
      try {
        out.set(id, await getShowDetailCachedOnly(id));
      } catch {
        count("signedOut.tmdbMisses");
      }
    }),
  );
  return out;
}

/** A profile's public view (see the header), or null: the generic shell. */
export async function publicProfile(input: string): Promise<PublicProfile | null> {
  const actor = publicActor(input);
  if (!actor) return null;
  const data = personDataFromIndex(actor.did);
  if (!data) return null;
  const st = store();
  const shows = await cachedShows(data.recent.map((r) => r.tmdbId));
  const recent: RecentSeason[] = [];
  for (const k of data.recent) {
    const d = shows.get(k.tmdbId);
    // A show the cache doesn't hold is left out rather than drawn as "TV #id".
    if (!d) continue;
    const seasonPoster = d.seasons.find((s) => s.seasonNumber === k.season)?.posterUrl ?? null;
    recent.push({ ...k, title: d.title, posterUrl: seasonPoster ?? d.posterUrl ?? null });
  }
  return {
    actor,
    following: st ? st.tvFollowing(actor.did, 500).length : 0,
    followers: st ? st.tvFollowers(actor.did, 500).length : 0,
    recent,
    // Favorites and lists carry their own titles and posters (written into
    // the records), so they need no TMDB.
    favorites: data.favorites,
    // Public lists only (the index holds no other kind; checked anyway).
    lists: data.lists.filter((l) => !l.home || l.home === "public"),
    // Public notes only: no viewer, so never a friends-only or private one.
    notes: st ? st.notesByAuthor(actor.did, null).length : 0,
  };
}

export interface PublicReply {
  rkey: string;
  name: string;
  handle: string | null;
  avatar: string | null;
  text: string;
  createdMs: number;
}

export interface PublicNote {
  author: PublicActor;
  rkey: string;
  text: string;
  tmdbId: number;
  title: string | null;
  episodeTitle: string | null;
  /** TMDB's name for the note's season, when it is on one and TMDB answered. */
  seasonName: string | null;
  season: number | null;
  episode: number | null;
  watchedAt: string | null;
  precision: "day" | "month" | "year" | null;
  rewatch: boolean;
  stillUrl: string | null;
  posterUrl: string | null;
  replies: PublicReply[];
}

/**
 * A PUBLIC note's read-only page, or null: the same generic answer for a
 * friends-only or private note (their public log has no note), a missing
 * one, one the index doesn't hold, and one whose author's diary is in a space.
 * Replies: public ones only (the index holds their text; friends-only
 * replies are in spaces and never shown here).
 */
export async function publicNote(author: string, rkey: string): Promise<PublicNote | null> {
  const st = store();
  if (!st) return null;
  const actor = publicActor(author);
  if (!actor || actor.did !== author) return null;
  const preview = await buildNotePreview(author, rkey, undefined, {
    store: st,
    showDetail: (id) => getShowDetailCachedOnly(id),
    seasonEpisodes: (id, season) => getSeasonEpisodesCachedOnly(id, season),
    indexedName: indexedDisplayName,
    imageUrl: tmdbImageUrl,
  });
  if (!preview) return null;
  const value = st.recordValue(author, "at.stim.tv.log", rkey)?.value;
  const watch = value ? deriveWatch(rkey, value) : null;
  if (!watch) return null;
  const tmdbId = Number(watch.tmdbId);
  const show = await getShowDetailCachedOnly(tmdbId).catch(() => null);
  const seasonInfo = watch.season !== null ? (show?.seasons.find((s) => s.seasonNumber === watch.season) ?? null) : null;
  const seasonPoster = seasonInfo?.posterPath ?? null;
  const rows = st.repliesThread(author, rkey).filter((r) => r.visibility === "public" && r.text);
  const profiles = st.networkProfiles([...new Set(rows.map((r) => r.replier))]);
  const replies: PublicReply[] = rows.map((r) => {
    const p = profiles.get(r.replier) ?? null;
    const h = p?.handle ?? st.getAccount(r.replier)?.handle ?? null;
    const handle = h && h !== r.replier ? h : null;
    return {
      rkey: r.replyRkey,
      name: indexedDisplayName(r.replier) ?? friendName(p) ?? handleAsName(handle) ?? "Someone",
      handle,
      avatar: p?.avatar ?? null,
      text: r.text as string,
      createdMs: r.createdMs,
    };
  });
  return {
    author: actor,
    rkey,
    text: preview.note.text,
    tmdbId,
    title: show?.title ?? null,
    episodeTitle: preview.note.episodeTitle,
    seasonName: seasonInfo?.name?.trim() || null,
    season: watch.season,
    episode: watch.episode,
    watchedAt: watch.watchedAt || null,
    precision: watch.watchedAtPrecision ?? null,
    rewatch: watch.rewatch === true,
    // The note page's header: the still, else the backdrop (never the poster there).
    stillUrl: preview.photo && !preview.photo.includes("/w780/") ? preview.photo : null,
    posterUrl: tmdbImageUrl(seasonPoster ?? show?.posterPath ?? null, "w342"),
    replies,
  };
}
