/**
 * Reads of the ratings index (ratings: at.stim.tv.rating, one row per usable
 * record, keyed like the record: the key IS the subject; schema v18, and
 * v19 for records without stars). Rows
 * are written only by record indexing (./recordsStore.ts), for every account
 * the appview indexes (signed-in accounts, followed tvlog members among
 * them). Mixed into the Store by ./store.ts.
 *
 * Relative imports only (with .ts), for Node's strip-types.
 */
import type { Rating } from "../ratings.ts";
import { isWatchPrecision } from "../watchDate.ts";
import type { Q, Row } from "./storeRows.ts";

/**
 * 18: ratings (src/lib/ratings.ts). ratings_by_show serves a show page (the
 * show's rating and its seasons') and, later, other people's ratings of one
 * subject. accounts.ratings_indexed_at: when a backfill that read the
 * collection completed; readers answer from the PDS (a getRecord at the
 * subject's key) until then. Accounts already backfilled are marked read:
 * the collection is new with this release, so no account has records in it
 * to miss (the same reasoning as v13), and Jetstream takes it from now on.
 */
export const RATINGS_MIGRATION = `
  CREATE TABLE ratings (
    did TEXT NOT NULL,
    rkey TEXT NOT NULL,
    tmdb_id INTEGER NOT NULL,
    season INTEGER,
    episode INTEGER,
    rating INTEGER NOT NULL,
    finished_at TEXT,
    finished_precision TEXT,
    review TEXT,
    title TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    updated_ms INTEGER NOT NULL,
    PRIMARY KEY (did, rkey)
  ) WITHOUT ROWID;
  CREATE INDEX ratings_by_show ON ratings (tmdb_id, season, episode);
  ALTER TABLE accounts ADD COLUMN ratings_indexed_at INTEGER;
  UPDATE accounts SET ratings_indexed_at = backfill_completed_at WHERE backfill_state = 'complete';
`;

/**
 * 19: stars became optional (a review or a finished date alone is a
 * record, src/lib/ratings.ts), so ratings.rating may be NULL. SQLite can't
 * drop a NOT NULL in place: the table is rebuilt and every row copied, in
 * the migration's one transaction. No re-read: tvlog never wrote a record
 * without stars before this release and the published lexicon required
 * them, so no indexed account has one to miss; Jetstream and later
 * backfills index them from now on. Readers that show or average stars
 * skip NULL (ratingValues, ratingsOfSubject).
 */
export const RATINGS_OPTIONAL_MIGRATION = `
  CREATE TABLE ratings_v19 (
    did TEXT NOT NULL,
    rkey TEXT NOT NULL,
    tmdb_id INTEGER NOT NULL,
    season INTEGER,
    episode INTEGER,
    rating INTEGER,
    finished_at TEXT,
    finished_precision TEXT,
    review TEXT,
    title TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    updated_ms INTEGER NOT NULL,
    PRIMARY KEY (did, rkey)
  ) WITHOUT ROWID;
  INSERT INTO ratings_v19 (did, rkey, tmdb_id, season, episode, rating, finished_at, finished_precision,
      review, title, created_at, updated_at, updated_ms)
    SELECT did, rkey, tmdb_id, season, episode, rating, finished_at, finished_precision,
      review, title, created_at, updated_at, updated_ms
    FROM ratings;
  DROP TABLE ratings;
  ALTER TABLE ratings_v19 RENAME TO ratings;
  CREATE INDEX ratings_by_show ON ratings (tmdb_id, season, episode);
`;

const COLUMNS = `rkey, tmdb_id, season, episode, rating, finished_at, finished_precision, review, title,
  created_at, updated_at, updated_ms`;

function toRow(r: Row): Rating {
  const finishedAt = (r.finished_at as string | null) ?? "";
  const p = r.finished_precision;
  return {
    rkey: r.rkey as string,
    tmdbId: Number(r.tmdb_id),
    season: (r.season as number | null) ?? null,
    episode: (r.episode as number | null) ?? null,
    rating: r.rating === null || r.rating === undefined ? null : Number(r.rating),
    finishedAt,
    ...(finishedAt && isWatchPrecision(p) ? { finishedAtPrecision: p } : {}),
    review: (r.review as string | null) ?? null,
    title: (r.title as string | null) ?? null,
    createdAt: r.created_at as string,
    updatedAt: r.updated_at as string,
    updatedMs: Number(r.updated_ms),
  };
}

export function ratingsStore(q: Q) {
  return {
    /** The account's rating with this key, or null. */
    ratingOf(did: string, rkey: string): Rating | null {
      const r = q(`SELECT ${COLUMNS} FROM ratings WHERE did = ? AND rkey = ?`).get(did, rkey) as Row | undefined;
      return r ? toRow(r) : null;
    },

    /** The account's ratings of one show: the show's and its seasons' (and, later, episodes'). */
    showRatings(did: string, tmdbId: number): Rating[] {
      return (
        q(`SELECT ${COLUMNS} FROM ratings WHERE did = ? AND tmdb_id = ? ORDER BY season IS NOT NULL, season, episode`).all(
          did,
          tmdbId,
        ) as Row[]
      ).map(toRow);
    },

    /** Every rating of the account with stars as key -> 1-10 (History's rating filter; one PK range). */
    ratingValues(did: string): Map<string, number> {
      const rows = q("SELECT rkey, rating FROM ratings WHERE did = ? AND rating IS NOT NULL").all(did) as { rkey: string; rating: number }[];
      return new Map(rows.map((r) => [r.rkey, Number(r.rating)]));
    },

    /** Of `dids`, who gave the subject with key `rkey` stars, and how many (did -> 1-10): one PK probe each. */
    ratingsOfSubject(dids: readonly string[], rkey: string): Map<string, number> {
      const out = new Map<string, number>();
      if (dids.length === 0) return out;
      const rows = q(
        `SELECT did, rating FROM ratings WHERE rkey = ? AND rating IS NOT NULL AND did IN (${dids.map(() => "?").join(",")})`,
      ).all(rkey, ...dids) as { did: string; rating: number }[];
      for (const r of rows) out.set(r.did, Number(r.rating));
      return out;
    },

    /** How many ratings the account has (diagnostics). */
    ratingCount(did: string): number {
      return Number((q("SELECT COUNT(*) AS n FROM ratings WHERE did = ?").get(did) as Row).n);
    },
  };
}
