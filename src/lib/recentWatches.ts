import type { Agent } from "@atproto/api";
import { listWatches } from "@/lib/atproto/records";
import { PUBLIC_REPO, type WriteDestination } from "@/lib/atproto/write";
import { getSeasonEpisodes, getShowDetail, tmdbImageUrl } from "@/lib/tmdb";

// Same source size the home cards use; /_next/image resizes from it.
const CARD_IMAGE_SIZE = "w780";

export interface RecentWatch {
  uri: string;
  tmdbId: number;
  title: string;
  season: number;
  episode: number;
  episodeName: string | null;
  watchedAt: string;
  stillUrl: string | null;
  backdropUrl: string | null;
  posterUrl: string | null;
}

/**
 * The account's most recent TV episode watches, newest watchedAt first, with
 * the show's title and art and the episode's still. The diary read is one
 * listRecords page (the same one the old /social feed used — see listWatches
 * for why it is "recent by rkey, then sorted by watchedAt"); TMDB show and
 * season lookups are cached per process, so a repeat visit is ~free. A show or
 * season TMDB can't return still yields a card (title falls back to the id,
 * art to the placeholder) rather than dropping the watch.
 */
export async function getRecentWatches(
  agent: Agent,
  did: string,
  dest: WriteDestination = PUBLIC_REPO,
  limit = 20,
): Promise<RecentWatch[]> {
  const watches = (await listWatches(agent, did, 100, dest))
    .filter(
      (w) =>
        w.mediaType === "tv" &&
        w.watchedAt &&
        Number.isInteger(Number(w.tmdbId)) &&
        Number(w.tmdbId) > 0 &&
        typeof w.season === "number" &&
        typeof w.episode === "number",
    )
    .slice(0, limit);

  const showIds = [...new Set(watches.map((w) => Number(w.tmdbId)))];
  const seasonKeys = [
    ...new Set(watches.map((w) => `${w.tmdbId}:${w.season}`)),
  ];

  const [shows, seasons] = await Promise.all([
    Promise.all(
      showIds.map((id) =>
        getShowDetail(id).then(
          (d) => [id, d] as const,
          () => [id, null] as const,
        ),
      ),
    ),
    Promise.all(
      seasonKeys.map((key) => {
        const [id, season] = key.split(":").map(Number);
        return getSeasonEpisodes(id, season).then(
          (eps) => [key, eps] as const,
          () => [key, null] as const,
        );
      }),
    ),
  ]);
  const showById = new Map(shows);
  const seasonByKey = new Map(seasons);

  return watches.map((w) => {
    const tmdbId = Number(w.tmdbId);
    const season = w.season as number;
    const episode = w.episode as number;
    const detail = showById.get(tmdbId) ?? null;
    const ep =
      seasonByKey
        .get(`${w.tmdbId}:${season}`)
        ?.find((e) => e.episodeNumber === episode) ?? null;
    return {
      uri: w.uri,
      tmdbId,
      title: detail?.title ?? `TV #${tmdbId}`,
      season,
      episode,
      episodeName: ep?.name.trim() || null,
      watchedAt: w.watchedAt,
      stillUrl: tmdbImageUrl(ep?.stillPath, CARD_IMAGE_SIZE),
      backdropUrl: tmdbImageUrl(detail?.backdropPath, CARD_IMAGE_SIZE),
      posterUrl: detail?.posterUrl ?? null,
    };
  });
}
