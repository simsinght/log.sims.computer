/**
 * Popfeed text and dated logs, indexed from every account on the network
 * (src/lib/sources/popfeedNotes.ts decides what is kept; the network socket
 * and the operator's backfill feed it, src/lib/sources/popfeedIngest.ts):
 *  - pf_notes: TV reviews and notes WITH text, one row per record, by
 *    subject (show, season or episode). Shown as notes, under the author's
 *    identity, read only.
 *  - pf_logs: dated TV logs (day precision), one row per record. Episode
 *    logs join the author's History (HISTORY_WATCHES in ./watchesStore.ts);
 *    a review's linked log gives its note a date.
 * Nothing here is an at.stim.tv record and nothing is ever written back.
 * Mixed into the Store by ./store.ts. Relative imports only (with .ts).
 */
import type { PopfeedLogRow, PopfeedNoteRow } from "../sources/popfeedNotes.ts";
import { POPFEED_REVIEW, logAsWatchValue } from "../sources/popfeedNotes.ts";
import type { Q, Tx } from "./storeRows.ts";

export const POPFEED_MIGRATION = `
  CREATE TABLE IF NOT EXISTS pf_notes (
    did TEXT NOT NULL,
    collection TEXT NOT NULL,
    rkey TEXT NOT NULL,
    cid TEXT NOT NULL,
    tmdb_id INTEGER NOT NULL,
    season INTEGER,
    episode INTEGER,
    text TEXT NOT NULL,
    rating INTEGER,
    spoiler INTEGER NOT NULL,
    revisit INTEGER NOT NULL,
    log_rkey TEXT,
    created_ms INTEGER NOT NULL,
    w_ms INTEGER NOT NULL,
    w_at TEXT NOT NULL,
    w_prec TEXT,
    indexed_ms INTEGER NOT NULL,
    PRIMARY KEY (did, collection, rkey)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS pf_notes_by_subject ON pf_notes (tmdb_id, season, episode);
  CREATE INDEX IF NOT EXISTS pf_notes_by_rkey ON pf_notes (did, rkey);
  CREATE INDEX IF NOT EXISTS pf_notes_by_author ON pf_notes (did, tmdb_id, season, episode);

  CREATE TABLE IF NOT EXISTS pf_logs (
    did TEXT NOT NULL,
    rkey TEXT NOT NULL,
    cid TEXT NOT NULL,
    tmdb_id TEXT NOT NULL,
    season INTEGER,
    episode INTEGER,
    day TEXT NOT NULL,
    day_ms INTEGER NOT NULL,
    watched_at TEXT NOT NULL,
    revisit INTEGER NOT NULL,
    json TEXT NOT NULL,
    indexed_ms INTEGER NOT NULL,
    PRIMARY KEY (did, rkey)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS pf_logs_by_time ON pf_logs (did, day_ms DESC, rkey DESC);
  CREATE INDEX IF NOT EXISTS pf_logs_by_episode ON pf_logs (did, tmdb_id, season, episode);
`;

export interface PopfeedNoteHere {
  did: string;
  rkey: string;
  kind: "review" | "note";
  season: number | null;
  episode: number | null;
  text: string;
  spoiler: boolean;
  // When the note row is dated: its linked log's day (precision "day"), else the record's createdAt.
  atMs: number;
  dayPrecision: boolean;
}

export interface PopfeedNoteFull extends PopfeedNoteHere {
  tmdbId: number;
  revisit: boolean;
}

type NoteSqlRow = {
  did: string;
  rkey: string;
  collection: string;
  tmdb_id: number;
  season: number | null;
  episode: number | null;
  text: string;
  spoiler: number;
  revisit: number;
  created_ms: number;
  day_ms: number | null;
};

const NOTE_COLS = `n.did, n.rkey, n.collection, n.tmdb_id, n.season, n.episode, n.text, n.spoiler, n.revisit, n.created_ms, l.day_ms
  FROM pf_notes n LEFT JOIN pf_logs l ON l.did = n.did AND l.rkey = n.log_rkey`;
const AT = "COALESCE(l.day_ms, n.created_ms)";

function toNote(r: NoteSqlRow): PopfeedNoteFull {
  return {
    did: r.did,
    rkey: r.rkey,
    kind: r.collection === POPFEED_REVIEW ? "review" : "note",
    tmdbId: r.tmdb_id,
    season: r.season ?? null,
    episode: r.episode ?? null,
    text: r.text,
    spoiler: r.spoiler === 1,
    revisit: r.revisit === 1,
    atMs: r.day_ms ?? r.created_ms,
    dayPrecision: r.day_ms !== null && r.day_ms !== undefined,
  };
}

export type PopfeedApply =
  "inserted" | "updated" | "unchanged" | "deleted" | "none";

export function popfeedStore(q: Q, tx: Tx, bump: (did: string) => void) {
  function del(did: string, collection: string, rkey: string): boolean {
    const n =
      collection === "social.popfeed.feed.log"
        ? Number(
            q("DELETE FROM pf_logs WHERE did = ? AND rkey = ?").run(did, rkey)
              .changes
          )
        : Number(
            q(
              "DELETE FROM pf_notes WHERE did = ? AND collection = ? AND rkey = ?"
            ).run(did, collection, rkey).changes
          );
    if (n > 0) bump(did);
    return n > 0;
  }
  return {
    /** Store (or replace) a review / note that passed derivePopfeedNote. */
    popfeedPutNote(
      did: string,
      collection: string,
      rkey: string,
      cid: string,
      row: PopfeedNoteRow,
      nowMs: number
    ): PopfeedApply {
      const prev = q(
        "SELECT cid FROM pf_notes WHERE did = ? AND collection = ? AND rkey = ?"
      ).get(did, collection, rkey) as { cid: string } | undefined;
      if (prev && prev.cid === cid && cid !== "") return "unchanged";
      q(
        `INSERT INTO pf_notes (did, collection, rkey, cid, tmdb_id, season, episode, text, rating, spoiler, revisit, log_rkey, created_ms, w_ms, w_at, w_prec, indexed_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (did, collection, rkey) DO UPDATE SET cid = excluded.cid, tmdb_id = excluded.tmdb_id, season = excluded.season,
           episode = excluded.episode, text = excluded.text, rating = excluded.rating, spoiler = excluded.spoiler,
           revisit = excluded.revisit, log_rkey = excluded.log_rkey, created_ms = excluded.created_ms,
           w_ms = excluded.w_ms, w_at = excluded.w_at, w_prec = excluded.w_prec, indexed_ms = excluded.indexed_ms`
      ).run(
        did,
        collection,
        rkey,
        cid,
        row.tmdbId,
        row.season,
        row.episode,
        row.text,
        row.rating,
        row.spoiler ? 1 : 0,
        row.revisit ? 1 : 0,
        row.logRkey,
        row.createdMs,
        row.historyAt.ms,
        row.historyAt.at,
        row.historyAt.precision,
        nowMs
      );
      bump(did);
      return prev ? "updated" : "inserted";
    },

    /** Store (or replace) a dated TV log that passed derivePopfeedLog. */
    popfeedPutLog(
      did: string,
      rkey: string,
      cid: string,
      row: PopfeedLogRow,
      nowMs: number
    ): PopfeedApply {
      const prev = q("SELECT cid FROM pf_logs WHERE did = ? AND rkey = ?").get(
        did,
        rkey
      ) as { cid: string } | undefined;
      if (prev && prev.cid === cid && cid !== "") return "unchanged";
      const value = logAsWatchValue(row);
      q(
        `INSERT INTO pf_logs (did, rkey, cid, tmdb_id, season, episode, day, day_ms, watched_at, revisit, json, indexed_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (did, rkey) DO UPDATE SET cid = excluded.cid, tmdb_id = excluded.tmdb_id, season = excluded.season,
           episode = excluded.episode, day = excluded.day, day_ms = excluded.day_ms, watched_at = excluded.watched_at,
           revisit = excluded.revisit, json = excluded.json, indexed_ms = excluded.indexed_ms`
      ).run(
        did,
        rkey,
        cid,
        String(row.tmdbId),
        row.season,
        row.episode,
        row.day,
        row.dayMs,
        value.watchedAt as string,
        row.revisit ? 1 : 0,
        JSON.stringify(value),
        nowMs
      );
      bump(did);
      return prev ? "updated" : "inserted";
    },

    /**
     * A record that is gone, or no longer passes the filter (an update that
     * emptied its text, moved it to a movie...): its row goes. True when one did.
     */
    popfeedDelete: del,

    /** Runs `fn` in one transaction (the backfill's page: bounded, at most 100 records). */
    popfeedTx<T>(fn: () => T): T {
      return tx(fn);
    },

    /**
     * Copies what the WAL holds into the database now (PASSIVE: never waits
     * on a reader). The backfill calls it after each transaction so the WAL
     * stays small and SQLite's automatic checkpoint (every ~1000 pages, one
     * long synchronous copy) never comes due during the walk.
     */
    popfeedCheckpoint(): void {
      q("PRAGMA wal_checkpoint(PASSIVE)").get();
    },

    /** Everything indexed of these accounts goes (the operator's denylist). Rows removed. */
    popfeedPurge(dids: readonly string[]): number {
      if (dids.length === 0) return 0;
      return tx(() => {
        let n = 0;
        for (const d of dids) {
          n += Number(q("DELETE FROM pf_notes WHERE did = ?").run(d).changes);
          n += Number(q("DELETE FROM pf_logs WHERE did = ?").run(d).changes);
          bump(d);
        }
        return n;
      });
    },

    /** Replace one account's rows of `collection` (a full re-read): rkeys not in `keep` go. */
    popfeedRetain(
      did: string,
      collection: string,
      keep: ReadonlySet<string>
    ): number {
      const rows =
        collection === "social.popfeed.feed.log"
          ? (q("SELECT rkey FROM pf_logs WHERE did = ?").all(did) as {
              rkey: string;
            }[])
          : (q(
              "SELECT rkey FROM pf_notes WHERE did = ? AND collection = ?"
            ).all(did, collection) as { rkey: string }[]);
      let n = 0;
      for (const r of rows)
        if (!keep.has(r.rkey) && del(did, collection, r.rkey)) n++;
      return n;
    },

    /**
     * Notes on this show / season / episode (a show page: every level; a
     * season page: the season and its episodes; an episode page: that
     * episode), newest first by the date the row shows, at most `limit`, by
     * everyone ("all") or by the people `viewer` follows on tvlog
     * ("following"). Never the viewer's own (`viewer` null: nobody excluded).
     */
    popfeedNotesHere(
      viewer: string | null,
      where: { tmdbId: number; season?: number; episode?: number },
      limit: number,
      audience: "all" | "following"
    ): PopfeedNoteFull[] {
      // A bare rating (no text) is never a note.
      const parts = ["n.tmdb_id = ?", "n.text != ''"];
      const args: (string | number)[] = [where.tmdbId];
      if (where.season !== undefined) {
        parts.push("n.season = ?");
        args.push(where.season);
      }
      if (where.episode !== undefined) {
        parts.push("n.episode = ?");
        args.push(where.episode);
      }
      parts.push("n.did != ?");
      args.push(viewer ?? "");
      if (audience === "following") {
        parts.push("n.did IN (SELECT did FROM follows WHERE viewer = ?)");
        args.push(viewer ?? "");
      }
      return (
        q(
          `SELECT ${NOTE_COLS} WHERE ${parts.join(" AND ")} ORDER BY ${AT} DESC, n.did, n.rkey LIMIT ?`
        ).all(...args, limit) as NoteSqlRow[]
      ).map(toNote);
    },

    /** `did`'s own notes, optionally on one show / season / episode, newest first. */
    popfeedNotesBy(
      did: string,
      where?: { tmdbId: number; season?: number; episode?: number }
    ): PopfeedNoteFull[] {
      const parts = ["n.did = ?", "n.text != ''"];
      const args: (string | number)[] = [did];
      if (where) {
        parts.push("n.tmdb_id = ?");
        args.push(where.tmdbId);
        if (where.season !== undefined) {
          parts.push("n.season = ?");
          args.push(where.season);
        }
        if (where.episode !== undefined) {
          parts.push("n.episode = ?");
          args.push(where.episode);
        }
      }
      return (
        q(
          `SELECT ${NOTE_COLS} WHERE ${parts.join(" AND ")} ORDER BY ${AT} DESC, n.rkey DESC`
        ).all(...args) as NoteSqlRow[]
      ).map(toNote);
    },

    /** One note by its author and record key (a review before a note of the same key), or null. */
    popfeedNote(did: string, rkey: string): PopfeedNoteFull | null {
      const r = q(
        `SELECT ${NOTE_COLS} WHERE n.did = ? AND n.rkey = ? AND n.text != '' ORDER BY n.collection DESC LIMIT 1`
      ).get(did, rkey) as NoteSqlRow | undefined;
      return r ? toNote(r) : null;
    },

    /**
     * `did`'s Popfeed ratings of shows and seasons as tvlog rating keys
     * ("<id>", "<id>-s<n>") -> 1-10, the latest review of each (a rating of
     * 0 is none): History rows' stars where tvlog has no rating.
     */
    popfeedRatingValues(did: string): Map<string, number> {
      const rows = q(
        `SELECT tmdb_id, season, rating FROM pf_notes
          WHERE did = ? AND collection = '${POPFEED_REVIEW}' AND episode IS NULL AND rating IS NOT NULL
          ORDER BY created_ms`
      ).all(did) as {
        tmdb_id: number;
        season: number | null;
        rating: number;
      }[];
      const out = new Map<string, number>();
      for (const r of rows)
        out.set(
          r.season === null ? String(r.tmdb_id) : `${r.tmdb_id}-s${r.season}`,
          r.rating
        );
      return out;
    },

    /** Every account with a note here (warming their profiles after a backfill). */
    popfeedNoteAuthors(): string[] {
      return (
        q("SELECT DISTINCT did FROM pf_notes WHERE text != ''").all() as {
          did: string;
        }[]
      ).map((r) => r.did);
    },

    /** Whether `did` has any Popfeed episode log here. */
    hasPopfeedEpisodeLogs(did: string): boolean {
      return (
        q(
          "SELECT 1 FROM pf_logs WHERE did = ? AND episode IS NOT NULL LIMIT 1"
        ).get(did) !== undefined
      );
    },

    /**
     * Each show's newest dated Popfeed EPISODE log of `did` at or after
     * `sinceMs` (day_ms: the day's noon UTC), newest first: Next up's
     * recency on the PDS path (readers.ts watching), where the index's
     * tvlog diary isn't ready but these rows are (every account's are
     * ingested). One range scan of pf_logs_by_time.
     */
    popfeedLastEpisodeLogsSince(did: string, sinceMs: number): { tmdbId: string; lastMs: number }[] {
      return (
        q(
          `SELECT tmdb_id, MAX(day_ms) AS last_ms FROM pf_logs
           WHERE did = ? AND day_ms >= ? AND season IS NOT NULL AND episode IS NOT NULL AND tmdb_id != ''
           GROUP BY tmdb_id ORDER BY last_ms DESC, tmdb_id`
        ).all(did, Math.max(1, sinceMs)) as { tmdb_id: string; last_ms: number }[]
      ).map((r) => ({ tmdbId: r.tmdb_id, lastMs: r.last_ms }));
    },

    /** Every episode `did` has a dated Popfeed log of (season >= 1), once each: Next up's watched episodes for its Popfeed shows. One index-only scan. */
    popfeedLoggedEpisodes(did: string): { tmdbId: string; season: number; episode: number }[] {
      return (
        q(
          "SELECT DISTINCT tmdb_id, season, episode FROM pf_logs WHERE did = ? AND season >= 1 AND episode IS NOT NULL"
        ).all(did) as { tmdb_id: string; season: number; episode: number }[]
      ).map((r) => ({ tmdbId: r.tmdb_id, season: r.season, episode: r.episode }));
    },

    /** Whether `did` has any Popfeed log, review or note here (History reads its merged view only then). */
    hasPopfeedHistory(did: string): boolean {
      return (
        q("SELECT 1 FROM pf_logs WHERE did = ? LIMIT 1").get(did) !==
          undefined ||
        q("SELECT 1 FROM pf_notes WHERE did = ? LIMIT 1").get(did) !== undefined
      );
    },

    /** Counts only: healthz, metrics, the backfill's summary. */
    popfeedCounts(): {
      notes: number;
      bareRatings: number;
      notesWithLog: number;
      logs: number;
      episodeLogs: number;
      authors: number;
    } {
      const n = (sql: string) => (q(sql).get() as { n: number }).n;
      return {
        notes: n("SELECT COUNT(*) AS n FROM pf_notes WHERE text != ''"),
        bareRatings: n("SELECT COUNT(*) AS n FROM pf_notes WHERE text = ''"),
        notesWithLog: n(
          "SELECT COUNT(*) AS n FROM pf_notes WHERE log_rkey IS NOT NULL"
        ),
        logs: n("SELECT COUNT(*) AS n FROM pf_logs"),
        episodeLogs: n(
          "SELECT COUNT(*) AS n FROM pf_logs WHERE episode IS NOT NULL"
        ),
        authors: n(
          "SELECT COUNT(*) AS n FROM (SELECT did FROM pf_notes UNION SELECT did FROM pf_logs)"
        ),
      };
    },
  };
}
