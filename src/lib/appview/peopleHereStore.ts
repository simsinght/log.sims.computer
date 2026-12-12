/**
 * Other people's PUBLIC activity on one show (or season, or episode), for
 * that page: (1) public notes by the viewer's current tvlog mutuals, for the
 * Notes section's Friends tab; (2) who among the people the viewer follows
 * on tvlog logged it, for "Watched by". Public data only, from two sources:
 *  - `watches` of accounts indexed here whose diary is in their PUBLIC repo
 *    (accounts.routing = 'public', backfill complete): their whole history.
 *    A diary kept in a space is private: never read here.
 *  - `network_logs` (followed accounts' public logs, 30 days, note text
 *    included) for everyone else.
 * Mixed into the Store by ./store.ts. Relative imports only (with .ts).
 */
import type { Q } from "./storeRows.ts";

export interface PublicNoteRow {
  did: string;
  rkey: string;
  season: number;
  episode: number;
  note: string;
  watchedMs: number;
}

export interface WatcherRow {
  did: string;
  // Their newest log of it here (ms).
  lastMs: number;
  // Logs of it (episodes, rewatches included).
  logs: number;
  // On an episode: their newest log of it that has a public note (rkey).
  noteRkey: string | null;
}

// Accounts whose `watches` are their public diary, complete.
const PUBLIC_INDEXED = `SELECT did FROM accounts WHERE routing = 'public' AND backfill_state = 'complete'`;

function scope(alias: string, where: { season?: number; episode?: number }): { sql: string; args: number[] } {
  const parts: string[] = [];
  const args: number[] = [];
  if (where.season !== undefined) {
    parts.push(`${alias}.season = ?`);
    args.push(where.season);
  }
  if (where.episode !== undefined) {
    parts.push(`${alias}.episode = ?`);
    args.push(where.episode);
  }
  return { sql: parts.map((p) => ` AND ${p}`).join(""), args };
}

export function peopleHereStore(q: Q) {
  return {
    /**
     * Public notes on this show / season / episode by `viewer`'s current
     * mutuals (tv_follows both ways), newest watch first, at most `limit`.
     * TV episode logs only; the viewer's own are never included.
     */
    mutualPublicNotes(
      viewer: string,
      where: { tmdbId: number; season?: number; episode?: number },
      limit: number,
    ): PublicNoteRow[] {
      const mutuals = `SELECT a.subject FROM tv_follows a
         JOIN tv_follows b ON b.did = a.subject AND b.subject = a.did WHERE a.did = ?`;
      const w = scope("w", where);
      const n = scope("n", where);
      const rows = q(
        `SELECT did, rkey, season, episode, note, watched_ms FROM (
           SELECT w.did, w.rkey, w.season, w.episode, w.note, w.watched_ms FROM watches w
            WHERE w.tmdb_id = ? AND w.media_type = 'tv' AND w.has_note = 1
              AND w.season IS NOT NULL AND w.episode IS NOT NULL${w.sql}
              AND w.did != ? AND w.did IN (${mutuals}) AND w.did IN (${PUBLIC_INDEXED})
           UNION ALL
           SELECT n.did, n.rkey, n.season, n.episode, n.note, n.watched_ms FROM network_logs n
            WHERE n.tmdb_id = ? AND n.note IS NOT NULL AND n.note != ''${n.sql}
              AND n.did != ? AND n.did IN (${mutuals}) AND n.did NOT IN (${PUBLIC_INDEXED})
         ) ORDER BY watched_ms DESC, did, rkey LIMIT ?`,
      ).all(
        String(where.tmdbId), ...w.args, viewer, viewer,
        where.tmdbId, ...n.args, viewer, viewer,
        limit,
      ) as { did: string; rkey: string; season: number; episode: number; note: string | null; watched_ms: number }[];
      return rows
        .filter((r) => typeof r.note === "string" && r.note.trim() !== "")
        .map((r) => ({ did: r.did, rkey: r.rkey, season: r.season, episode: r.episode, note: r.note as string, watchedMs: r.watched_ms }));
    },

    /**
     * Who among the people `viewer` follows on tvlog (the Activity row's
     * `follows`) logged this show (any episode) / season / episode,
     * publicly: one row per person, newest log first, at most `limit`, and
     * how many there are in all.
     */
    watchersHere(
      viewer: string,
      where: { tmdbId: number; season?: number; episode?: number },
      limit: number,
    ): { rows: WatcherRow[]; total: number } {
      const followed = `SELECT did FROM follows WHERE viewer = ?`;
      const w = scope("w", where);
      const n = scope("n", where);
      const onEpisode = where.episode !== undefined;
      const all = q(
        `SELECT did, MAX(watched_ms) AS last_ms, COUNT(*) AS logs,
                ${onEpisode ? "MAX(CASE WHEN has_note = 1 THEN watched_ms END) AS note_ms" : "NULL AS note_ms"}
           FROM (
           SELECT w.did, w.watched_ms, w.has_note FROM watches w
            WHERE w.tmdb_id = ? AND w.media_type = 'tv' AND w.season IS NOT NULL AND w.episode IS NOT NULL${w.sql}
              AND w.did != ? AND w.did IN (${followed}) AND w.did IN (${PUBLIC_INDEXED})
           UNION ALL
           SELECT n.did, n.watched_ms, (n.note IS NOT NULL AND n.note != '') AS has_note FROM network_logs n
            WHERE n.tmdb_id = ?${n.sql}
              AND n.did != ? AND n.did IN (${followed}) AND n.did NOT IN (${PUBLIC_INDEXED})
         ) GROUP BY did ORDER BY last_ms DESC, did`,
      ).all(
        String(where.tmdbId), ...w.args, viewer, viewer,
        where.tmdbId, ...n.args, viewer, viewer,
      ) as { did: string; last_ms: number; logs: number; note_ms: number | null }[];
      const rows = all.slice(0, limit).map((r) => {
        let noteRkey: string | null = null;
        if (onEpisode && r.note_ms !== null) {
          const hit = q(
            `SELECT rkey FROM (
               SELECT rkey, watched_ms FROM watches WHERE did = ? AND tmdb_id = ? AND season = ? AND episode = ? AND has_note = 1
                 AND did IN (${PUBLIC_INDEXED})
               UNION ALL
               SELECT rkey, watched_ms FROM network_logs WHERE did = ? AND tmdb_id = ? AND season = ? AND episode = ?
                 AND note IS NOT NULL AND note != '' AND did NOT IN (${PUBLIC_INDEXED})
             ) ORDER BY watched_ms DESC LIMIT 1`,
          ).get(r.did, String(where.tmdbId), where.season ?? -1, where.episode ?? -1, r.did, where.tmdbId, where.season ?? -1, where.episode ?? -1) as
            | { rkey: string }
            | undefined;
          noteRkey = hit?.rkey ?? null;
        }
        return { did: r.did, lastMs: r.last_ms, logs: r.logs, noteRkey };
      });
      return { rows, total: all.length };
    },
  };
}
