import type { Agent } from "@atproto/api";
import {
  LIST_ITEM_COLLECTION,
  findWorkItem,
  invalidateListItems,
  type WatchedEpisode,
} from "@/lib/atproto/records";
import { PUBLIC_REPO, putRecord } from "@/lib/atproto/write";
import { ensureOwnLists } from "@/lib/atproto/listCopy";

/**
 * The exact reverse of what logging an episode does to the shelf: logging
 * adds `{seasonNumber, episodeNumber, tmdbId?}` to the show's shelf
 * listItem `watchedEpisodes` (at.stim.tv.listItem) (records.ts upsertListItemWithHistory); this
 * takes that entry out again, read-modify-write on the same record, keeping
 * every other field. The list the item sits on is left as it is: logging may
 * have moved it off the watchlist, but the record doesn't say where it came
 * from, so there is nothing to move it back to.
 *
 * Returns whether the shelf changed (false: no listItem, or the episode
 * wasn't on it).
 */
export async function unwatchEpisode(
  agent: Agent,
  did: string,
  tmdbId: number,
  season: number,
  episode: number,
): Promise<boolean> {
  await ensureOwnLists(agent, did);
  // tvlog's item for the show, or (none yet) the account's Popfeed one: the
  // write below then makes tvlog's own, which decides the show from then on
  // (src/lib/sources), so the episode stays unwatched.
  const fresh = await findWorkItem(agent, did, tmdbId);
  if (!fresh) return false;
  const rkey = fresh.uri.split("/").pop() ?? "";
  const value: Record<string, unknown> = { ...fresh.value };
  const before = Array.isArray(value.watchedEpisodes)
    ? (value.watchedEpisodes as WatchedEpisode[])
    : [];
  const after = before.filter(
    (e) => !(e?.seasonNumber === season && e?.episodeNumber === episode),
  );
  if (after.length === before.length) return false;
  if (after.length > 0) value.watchedEpisodes = after;
  else delete value.watchedEpisodes;

  try {
    await putRecord(agent, PUBLIC_REPO, {
      repo: did,
      collection: LIST_ITEM_COLLECTION,
      rkey,
      record: value,
      validate: false,
    });
  } finally {
    invalidateListItems(did);
  }
  return true;
}
