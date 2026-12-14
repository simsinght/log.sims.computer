/**
 * Show metadata for History's genre filter (schema v17): per TMDB show, its
 * genre keys (../showGenres.ts: TMDB genre ids, plus the derived "anime"),
 * original language and origin countries, from show details tvlog already
 * fetches (src/lib/tmdb.ts onShowDetail: every derived detail, network or
 * disk cache, is written here; no request of its own). Shows an account has
 * logged that aren't here yet are filled by ../showMetaFill.ts on the first
 * genre request, through the process-capped TMDB queue.
 *
 * Shared across accounts (a show's genres are the show's). The genre filter
 * is then one query: the account's distinct shows joined to show_genres.
 *
 * Relative imports only (with .ts), for Node's strip-types.
 */
import { genreKeys, ANIME_KEY, ANIME_NAME, type ShowGenreInfo } from "../showGenres.ts";
import type { Q, Tx } from "./storeRows.ts";

export const SHOW_META_MIGRATION = `
  CREATE TABLE show_meta (
    tmdb_id TEXT PRIMARY KEY,
    original_language TEXT,
    origin_country TEXT NOT NULL,
    updated_ms INTEGER NOT NULL
  ) WITHOUT ROWID;
  CREATE TABLE show_genres (
    genre TEXT NOT NULL,
    tmdb_id TEXT NOT NULL,
    PRIMARY KEY (genre, tmdb_id)
  ) WITHOUT ROWID;
  CREATE INDEX show_genres_by_show ON show_genres (tmdb_id, genre);
  CREATE TABLE genre_names (
    genre TEXT PRIMARY KEY,
    name TEXT NOT NULL
  ) WITHOUT ROWID;
`;

export interface GenreCount {
  genre: string;
  name: string;
  // How many of the account's shows carry it.
  shows: number;
}

export function showMetaStore(q: Q, tx: Tx) {
  return {
    /** Records one show's genres (replacing what was there). */
    putShowMeta(tmdbId: number, info: ShowGenreInfo, nowMs: number): void {
      const id = String(tmdbId);
      const keys = genreKeys(info);
      tx(() => {
        q(
          `INSERT INTO show_meta (tmdb_id, original_language, origin_country, updated_ms) VALUES (?, ?, ?, ?)
           ON CONFLICT (tmdb_id) DO UPDATE SET original_language = excluded.original_language,
             origin_country = excluded.origin_country, updated_ms = excluded.updated_ms`,
        ).run(id, info.originalLanguage, info.originCountry.join(","), nowMs);
        q("DELETE FROM show_genres WHERE tmdb_id = ?").run(id);
        for (const k of keys) q("INSERT OR IGNORE INTO show_genres (genre, tmdb_id) VALUES (?, ?)").run(k, id);
        for (const g of info.genres) {
          q("INSERT INTO genre_names (genre, name) VALUES (?, ?) ON CONFLICT (genre) DO UPDATE SET name = excluded.name").run(
            String(g.id),
            g.name,
          );
        }
        if (keys.includes(ANIME_KEY)) q("INSERT OR IGNORE INTO genre_names (genre, name) VALUES (?, ?)").run(ANIME_KEY, ANIME_NAME);
      });
    },

    /** Whether the show's metadata is held (and when it was written), else null. */
    showMetaUpdatedMs(tmdbId: number): number | null {
      const r = q("SELECT updated_ms FROM show_meta WHERE tmdb_id = ?").get(String(tmdbId)) as { updated_ms: number } | undefined;
      return r ? r.updated_ms : null;
    },

    /** The account's TV shows with no metadata yet (up to `limit`). */
    showsMissingMeta(did: string, limit: number): number[] {
      return (
        q(
          `SELECT DISTINCT w.tmdb_id AS id FROM watches w
           WHERE w.did = ? AND w.media_type = 'tv'
             AND NOT EXISTS (SELECT 1 FROM show_meta m WHERE m.tmdb_id = w.tmdb_id)
           LIMIT ?`,
        ).all(did, limit) as { id: string }[]
      )
        .map((r) => Number(r.id))
        .filter((n) => Number.isInteger(n) && n > 0);
    },

    /** Every genre name the index knows (TMDB's, plus Anime), by key. */
    genreNames(): Record<string, string> {
      const out: Record<string, string> = {};
      for (const r of q("SELECT genre, name FROM genre_names").all() as { genre: string; name: string }[]) out[r.genre] = r.name;
      return out;
    },

    /** The account's genres with how many of its TV shows carry each, most first. */
    genreCounts(did: string): GenreCount[] {
      return (
        q(
          `SELECT g.genre AS genre, COALESCE(n.name, g.genre) AS name, COUNT(*) AS shows
           FROM (SELECT DISTINCT tmdb_id FROM watches WHERE did = ? AND media_type = 'tv') s
           JOIN show_genres g ON g.tmdb_id = s.tmdb_id
           LEFT JOIN genre_names n ON n.genre = g.genre
           GROUP BY g.genre ORDER BY shows DESC, name`,
        ).all(did) as unknown as GenreCount[]
      ).map((r) => ({ genre: String(r.genre), name: String(r.name), shows: Number(r.shows) }));
    },

    /** The account's TV shows carrying EVERY key in `genres` (AND). */
    showsWithGenres(did: string, genres: readonly string[]): Set<string> {
      if (genres.length === 0) return new Set();
      const marks = genres.map(() => "?").join(", ");
      const rows = q(
        `SELECT g.tmdb_id AS id FROM show_genres g
         WHERE g.genre IN (${marks})
           AND g.tmdb_id IN (SELECT DISTINCT tmdb_id FROM watches WHERE did = ? AND media_type = 'tv')
         GROUP BY g.tmdb_id HAVING COUNT(*) = ?`,
      ).all(...genres, did, genres.length) as { id: string }[];
      return new Set(rows.map((r) => r.id));
    },
  };
}
