/**
 * Reads of the lists index: list containers (lists: at.stim.tv.list), list
 * entries (list_items: at.stim.tv.listItem and the shared watchlist's
 * at.stim.tv.watchlistItem) and their watched episodes (list_item_episodes).
 * Rows are written only by record indexing (./recordsStore.ts). Mixed into
 * the Store by ./store.ts.
 *
 * Relative imports only (with .ts), for Node's strip-types.
 */
import { LIST, LIST_ITEM } from "./derive.ts";
import { byRkeyDesc, toRaw, type Q, type RawRecord, type Row } from "./storeRows.ts";

export interface ListItemWithEpisodes {
  collection: string;
  rkey: string;
  kind: string;
  listType: string;
  listUri: string | null;
  creativeWorkType: string;
  tmdbId: string;
  imdbId: string | null;
  title: string | null;
  posterUrl: string | null;
  releaseDate: string | null;
  addedAt: string;
  episodeCount: number;
  episodes: { season: number; episode: number; tmdbId: string | null }[];
}

export function listsStore(q: Q) {
  function withEpisodes(r: Row): ListItemWithEpisodes {
    const item = toListItem(r);
    const episodes =
      r.collection === LIST_ITEM && item.episodeCount > 0
        ? (
            q(
              `SELECT season, episode, episode_tmdb_id FROM list_item_episodes
               WHERE did = ? AND rkey = ? ORDER BY season, episode`,
            ).all(r.did as string, item.rkey) as { season: number; episode: number; episode_tmdb_id: string | null }[]
          ).map((e) => ({ season: e.season, episode: e.episode, tmdbId: e.episode_tmdb_id }))
        : [];
    return { ...item, episodes };
  }

  return {
    /** The account's list entries for one work, across every list. */
    listItemsForShow(did: string, tmdbId: number | string): ListItemWithEpisodes[] {
      const rows = q(
        "SELECT * FROM list_items WHERE did = ? AND tmdb_id = ? ORDER BY added_ms DESC, rkey",
      ).all(did, String(tmdbId));
      return rows.map((r) => withEpisodes(r));
    },

    /**
     * Entries on one list type (e.g. "tv_show_watchlist",
     * "currently_watching_tv_shows", "shared_watchlist"), newest first.
     */
    listItemsByType(did: string, listType: string): ListItemWithEpisodes[] {
      const rows = q(
        "SELECT * FROM list_items WHERE did = ? AND list_type = ? ORDER BY added_ms DESC, rkey",
      ).all(did, listType);
      return rows.map((r) => withEpisodes(r));
    },

    /** The account's list containers (at.stim.tv.list). */
    lists(did: string): { rkey: string; listType: string; name: string; createdAt: string | null }[] {
      return (
        q("SELECT rkey, list_type, name, created_at FROM lists WHERE did = ? ORDER BY list_type, rkey").all(
          did,
        ) as { rkey: string; list_type: string; name: string; created_at: string | null }[]
      ).map((r) => ({ rkey: r.rkey, listType: r.list_type, name: r.name, createdAt: r.created_at }));
    },

    /**
     * Whether the account has any at.stim.tv.list record in the index: its
     * copy from Popfeed has finished (src/lib/atproto/listCopy.ts writes the
     * list records last), so list readers may answer from the index.
     */
    hasOwnLists(did: string): boolean {
      return !!q("SELECT 1 FROM lists WHERE did = ? LIMIT 1").get(did);
    },

    // --- reader queries (src/lib/appview/readers.ts): raw record values ------

    /**
     * List items (at.stim.tv.listItem only, never the shared watchlist's),
     * by list type and/or work id, newest rkey first —
     * the order a listRecords scan meets them in.
     */
    listItemRecords(did: string, by: { listType?: string; tmdbId?: number | string }): RawRecord[] {
      const args: (string | number)[] = [did];
      let where = `li.did = ? AND li.collection = '${LIST_ITEM}'`;
      if (by.listType !== undefined) {
        where += " AND li.list_type = ?";
        args.push(by.listType);
      }
      if (by.tmdbId !== undefined) {
        where += " AND li.tmdb_id = ?";
        args.push(String(by.tmdbId));
      }
      return (
        q(
          `SELECT li.rkey AS rkey, r.cid AS cid, r.json AS json
           FROM list_items li CROSS JOIN records r
             ON r.did = li.did AND r.collection = li.collection AND r.rkey = li.rkey
           WHERE ${where}`,
        ).all(...args)
      )
        .map(toRaw)
        .sort(byRkeyDesc);
    },

    /**
     * List items that are NOT on a built-in shelf (custom-list items:
     * src/lib/lists.ts), optionally only those on one list (its at:// URI),
     * newest rkey first. Custom items carry no listType (list_type ''), so
     * this is a range of list_items_by_list in practice; the NOT IN keeps an
     * item another client gave some other listType.
     */
    customListItemRecords(did: string, listUri?: string): RawRecord[] {
      const args: string[] = [did];
      let where = `li.did = ? AND li.collection = '${LIST_ITEM}'
        AND li.list_type NOT IN ('currently_watching_tv_shows', 'watched_tv_shows', 'tv_show_watchlist')`;
      if (listUri !== undefined) {
        where += " AND li.list_uri = ?";
        args.push(listUri);
      }
      return (
        q(
          `SELECT li.rkey AS rkey, r.cid AS cid, r.json AS json
           FROM list_items li CROSS JOIN records r
             ON r.did = li.did AND r.collection = li.collection AND r.rkey = li.rkey
           WHERE ${where}`,
        ).all(...args)
      )
        .map(toRaw)
        .sort(byRkeyDesc);
    },

    /** The account's list containers (at.stim.tv.list) as raw values, newest rkey first. */
    listRecordsRaw(did: string): RawRecord[] {
      return (
        q(
          `SELECT rkey, cid, json FROM records WHERE did = ? AND collection = '${LIST}'
           ORDER BY rkey DESC`,
        ).all(did)
      ).map(toRaw);
    },
  };
}

function toListItem(r: Row): Omit<ListItemWithEpisodes, "episodes"> {
  return {
    collection: r.collection as string,
    rkey: r.rkey as string,
    kind: r.kind as string,
    listType: r.list_type as string,
    listUri: (r.list_uri as string | null) ?? null,
    creativeWorkType: r.creative_work_type as string,
    tmdbId: r.tmdb_id as string,
    imdbId: (r.imdb_id as string | null) ?? null,
    title: (r.title as string | null) ?? null,
    posterUrl: (r.poster_url as string | null) ?? null,
    releaseDate: (r.release_date as string | null) ?? null,
    addedAt: r.added_at as string,
    episodeCount: r.episode_count as number,
  };
}
