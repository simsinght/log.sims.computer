import { getAuthedAgent } from "@/lib/atproto/agent";
import type { ShowListState } from "@/lib/atproto/records";
import { favorites, showListItem } from "@/lib/appview/readers";
import { showFavoriteKeys } from "@/lib/favorites";
import { errFields } from "@/lib/atproto/spaces";
import type { EpisodeRef } from "@/lib/nextEpisode";

export interface ShowWatchState {
  // Whether a session exists — gates the Log controls, which can only work
  // signed in (POST /api/log answers 401 otherwise).
  signedIn: boolean;
  // The watchlist control's starting state; null leaves it hidden (signed out,
  // or the listItem read failed).
  listState: ShowListState | null;
  watched: EpisodeRef[];
  // This show's favorites (the show, its seasons, its episodes) as record
  // keys (src/lib/favorites.ts favoriteKey). Empty signed out or when the
  // read failed (the hearts then start empty; a tap still works).
  favorites: string[];
}

/**
 * The account's state for one show, shared by the show, season and episode
 * pages: one listItem lookup (the appview index when ready, else a listItem
 * scan) feeds the watchlist button and every watched
 * marker. Never throws — resuming the agent and the listItem scan are PDS
 * round-trips that can reject on a cold hit (the old intermittent /settings
 * crash), so a failure is logged and the page renders as "nothing watched".
 */
export async function getShowWatchState(
  tmdbId: number,
  area: string,
): Promise<ShowWatchState> {
  let did: string | undefined;
  try {
    const agent = await getAuthedAgent();
    did = agent?.did;
    if (!agent || !did) return { signedIn: false, listState: null, watched: [], favorites: [] };
    const caller = agent as typeof agent & { did: string };
    // Read beside the listItem; a failure here costs only the hearts.
    const favs = favorites(caller).then(
      (all) => showFavoriteKeys(all, tmdbId),
      (err) => {
        console.error(`[${area}] favorites read failed; rendering none`, {
          did,
          tmdbId,
          ...errFields(err),
        });
        return [] as string[];
      },
    );
    // A signed-in account with no item for this show (null) is simply "none"
    // watched.
    const [item, favoriteKeys] = await Promise.all([showListItem(caller, tmdbId), favs]);
    return {
      signedIn: true,
      listState: item?.state ?? "none",
      watched:
        item?.watchedEpisodes.map((e) => ({
          seasonNumber: e.seasonNumber,
          episodeNumber: e.episodeNumber,
        })) ?? [],
      favorites: favoriteKeys,
    };
  } catch (err) {
    console.error(`[${area}] show state read failed; rendering unwatched`, {
      did,
      tmdbId,
      ...errFields(err),
    });
    return { signedIn: Boolean(did), listState: null, watched: [], favorites: [] };
  }
}
