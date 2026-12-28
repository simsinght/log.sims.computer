/**
 * The page side of ratings: the signed-in account's rating of a show or a
 * season as the rating control takes it (plain, serialisable), read beside
 * the page's other state. Never throws: a failed read renders the page
 * unrated (logged by error name only, never a DID or a title).
 */
import type { Agent } from "@atproto/api";
import { ownRating } from "@/lib/appview/readers";
import { errName } from "@/lib/errors";
import { aired } from "@/lib/showLog";
import type { RatingValue } from "@/components/RatingSheet";
import type { RatingSubject } from "@/lib/ratings";

export async function ratingFor(agent: Agent & { did: string }, subject: RatingSubject): Promise<RatingValue | null> {
  try {
    const r = await ownRating(agent, subject);
    if (!r) return null;
    return {
      rating: r.rating,
      finishedAt: r.finishedAt,
      ...(r.finishedAtPrecision ? { finishedAtPrecision: r.finishedAtPrecision } : {}),
      review: r.review,
      ...("source" in r && r.source === "popfeed" ? { source: "popfeed" as const } : {}),
    };
  } catch (err) {
    console.error("[rating] read failed; rendering unrated", { error: errName(err) });
    return null;
  }
}

/** The season's last aired episode's air date (YYYY-MM-DD), or null: the date picker's "Air date". */
export function lastAiredDate(
  episodes: readonly { airDate: string | null }[] | null,
  today: string,
): string | null {
  let last: string | null = null;
  for (const e of episodes ?? []) if (e.airDate !== null && aired(e.airDate, today) && (!last || e.airDate > last)) last = e.airDate;
  return last;
}

/** Aired episodes of a season not yet watched (what saving the season sheet with a finished date would log). */
export function remainingEpisodes(
  episodes: readonly { episodeNumber: number; airDate: string | null }[] | null,
  watched: readonly { seasonNumber: number; episodeNumber: number }[],
  season: number,
  today: string,
): number {
  if (!episodes) return 0;
  const seen = new Set(watched.filter((w) => w.seasonNumber === season).map((w) => w.episodeNumber));
  return episodes.filter((e) => aired(e.airDate, today) && !seen.has(e.episodeNumber)).length;
}
