/**
 * Other people's PUBLIC activity on one show (or season, or episode), for
 * that page: (1) public notes, by everyone (the Notes section's All tab) or
 * by the people the viewer follows on tvlog (Following); (2) who among the
 * people the viewer follows logged it ("Watched by"). Following and Watched
 * by share one audience: the Activity row's `follows`. Public data only,
 * from two sources:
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

/** One note by an author, without its text (someone's profile: their Notes row and list). */
export interface AuthorNoteKey {
  rkey: string;
  tmdbId: number;
  season: number;
  episode: number;
  // The log's watch time (ms; a friends note whose log the index doesn't
  // hold: the note's own updated time).
  watchedMs: number;
  // The log's own watchedAt when the index holds the record, else null.
  watchedAt: string | null;
  precision: string | null;
  home: "public" | "friends";
}

export function peopleHereStore(q: Q) {
  return {
    /**
     * Every note by `author` that someone else may see, without the text
     * (someone's profile: the Notes row's count and their notes list),
     * TV episode logs only, unordered. The same public sources and rule as
     * publicNotesHere (the Notes sections' All and Following): the public
     * diary of an account indexed here (routing 'public', backfill
     * complete), else its recent public logs in network_logs. With
     * `friendsFor` (a viewer whose sign-in reads friends spaces), also the
     * author's friends-only notes when that viewer is their CURRENT tvlog
     * mutual (checked in the query, as friendNotesForViewer), and only while
     * the log exists when the author's index is complete. Never a private
     * note (the private-notes table is not read), never a diary kept in a space.
     */
    notesByAuthor(author: string, friendsFor: string | null): AuthorNoteKey[] {
      type Pub = { rkey: string; tmdb_id: string | number; season: number; episode: number; watched_ms: number; watched_at: string | null; watched_precision: string | null };
      const indexed = q(
        `SELECT rkey, tmdb_id, season, episode, watched_ms, watched_at, watched_precision FROM watches
          WHERE did = ? AND has_note = 1 AND note IS NOT NULL AND TRIM(note) != '' AND media_type = 'tv'
            AND season IS NOT NULL AND episode IS NOT NULL AND did IN (${PUBLIC_INDEXED})`,
      ).all(author) as Pub[];
      const network = q(
        `SELECT rkey, tmdb_id, season, episode, watched_ms, NULL AS watched_at, watched_precision FROM network_logs
          WHERE did = ? AND note IS NOT NULL AND TRIM(note) != '' AND did NOT IN (${PUBLIC_INDEXED})`,
      ).all(author) as Pub[];
      const out = new Map<string, AuthorNoteKey>();
      for (const r of [...indexed, ...network]) {
        out.set(r.rkey, {
          rkey: r.rkey,
          tmdbId: Number(r.tmdb_id),
          season: r.season,
          episode: r.episode,
          watchedMs: r.watched_ms,
          watchedAt: r.watched_at,
          precision: r.watched_precision,
          home: "public",
        });
      }
      if (friendsFor && friendsFor !== author) {
        const friends = q(
          `SELECT f.rkey, f.tmdb_id, f.season, f.episode, f.updated_ms,
                  w.rkey AS w_rkey, w.media_type, w.watched_ms, w.watched_at, w.watched_precision,
                  (SELECT backfill_state FROM accounts WHERE did = f.did) AS backfill
             FROM friend_notes f LEFT JOIN watches w ON w.did = f.did AND w.rkey = f.rkey
            WHERE f.did = ?1 AND f.season IS NOT NULL AND f.episode IS NOT NULL
              AND EXISTS (SELECT 1 FROM tv_follows a JOIN tv_follows b ON b.did = a.subject AND b.subject = a.did
                          WHERE a.did = ?2 AND a.subject = ?1)`,
        ).all(author, friendsFor) as {
          rkey: string; tmdb_id: string; season: number; episode: number; updated_ms: number;
          w_rkey: string | null; media_type: string | null; watched_ms: number | null; watched_at: string | null; watched_precision: string | null;
          backfill: string | null;
        }[];
        for (const r of friends) {
          // The log is gone (the author's index is complete and lacks it), or isn't TV.
          if (r.w_rkey === null && r.backfill === "complete") continue;
          if (r.media_type !== null && r.media_type !== "tv") continue;
          // A log has one home; a friends note wins over a stray public copy (as everywhere).
          out.set(r.rkey, {
            rkey: r.rkey,
            tmdbId: Number(r.tmdb_id),
            season: r.season,
            episode: r.episode,
            watchedMs: r.watched_ms ?? r.updated_ms,
            watchedAt: r.watched_at,
            precision: r.watched_precision,
            home: "friends",
          });
        }
      }
      return [...out.values()];
    },

    /** The public note text of these logs of `author` (the sources of notesByAuthor), rkey → text. */
    publicNoteTexts(author: string, rkeys: readonly string[]): Map<string, string> {
      const out = new Map<string, string>();
      if (rkeys.length === 0) return out;
      const w = q(
        `SELECT note FROM watches WHERE did = ? AND rkey = ? AND has_note = 1 AND did IN (${PUBLIC_INDEXED})`,
      );
      const n = q(`SELECT note FROM network_logs WHERE did = ? AND rkey = ? AND did NOT IN (${PUBLIC_INDEXED})`);
      for (const rkey of rkeys) {
        const r = (w.get(author, rkey) ?? n.get(author, rkey)) as { note: string | null } | undefined;
        if (r && typeof r.note === "string" && r.note.trim()) out.set(rkey, r.note);
      }
      return out;
    },

    /** Whether `author` has any friends-only notes in the index (metadata; no text). */
    hasFriendNotes(author: string): boolean {
      return q("SELECT 1 FROM friend_notes WHERE did = ? LIMIT 1").get(author) !== undefined;
    },

    /**
     * Public notes on this show / season / episode, newest watch first, at
     * most `limit`: by everyone the index knows (`audience` "all"), or by
     * the people `viewer` follows on tvlog ("following": the Activity row's
     * `follows`). TV episode logs only; never the viewer's own (`viewer`
     * null: a signed-out reader, nobody excluded). Each source is read with
     * its own LIMIT along an index in watch order (watches_notes_by_show /
     * _by_episode, network_logs_by_show; schema v16), then merged.
     */
    publicNotesHere(
      viewer: string | null,
      where: { tmdbId: number; season?: number; episode?: number },
      limit: number,
      audience: "all" | "following",
    ): PublicNoteRow[] {
      const me = viewer ?? "";
      const followed = audience === "following" ? ` AND w.did IN (SELECT did FROM follows WHERE viewer = ?)` : "";
      const followedN = audience === "following" ? ` AND n.did IN (SELECT did FROM follows WHERE viewer = ?)` : "";
      const fArgs = audience === "following" ? [me] : [];
      const w = scope("w", where);
      const n = scope("n", where);
      type Row = { did: string; rkey: string; season: number; episode: number; note: string | null; watched_ms: number };
      const a = q(
        `SELECT w.did, w.rkey, w.season, w.episode, w.note, w.watched_ms FROM watches w
          WHERE w.has_note = 1 AND w.tmdb_id = ?${w.sql} AND w.media_type = 'tv'
            AND w.season IS NOT NULL AND w.episode IS NOT NULL
            AND w.did != ? AND w.did IN (${PUBLIC_INDEXED})${followed}
          ORDER BY w.watched_ms DESC LIMIT ?`,
      ).all(String(where.tmdbId), ...w.args, me, ...fArgs, limit) as Row[];
      const b = q(
        `SELECT n.did, n.rkey, n.season, n.episode, n.note, n.watched_ms FROM network_logs n
          WHERE n.tmdb_id = ?${n.sql} AND n.note IS NOT NULL AND n.note != ''
            AND n.did != ? AND n.did NOT IN (${PUBLIC_INDEXED})${followedN}
          ORDER BY n.watched_ms DESC LIMIT ?`,
      ).all(where.tmdbId, ...n.args, me, ...fArgs, limit) as Row[];
      return [...a, ...b]
        .filter((r) => typeof r.note === "string" && r.note.trim() !== "")
        .sort((x, y) => y.watched_ms - x.watched_ms || (x.did < y.did ? -1 : x.did > y.did ? 1 : x.rkey < y.rkey ? -1 : 1))
        .slice(0, limit)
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
