/**
 * Friends-only notes (schema v9; src/lib/friendsNotes). METADATA ONLY:
 * which of an author's friends-space notes exist and what they are about
 * (friend_notes), so a viewer's pages know whose notes to fetch; the text
 * is never stored here. friend_spaces: each author's member-list sync
 * state, counts only. Mixed into the Store by ./store.ts.
 *
 * Relative imports only (with .ts), for Node's strip-types.
 */
import { countOf, type Q, type Tx } from "./storeRows.ts";

export function friendNotesStore(q: Q, tx: Tx) {
  return {
    /** Write-through for one friends note's metadata (null = deleted). */
    setFriendNote(
      did: string,
      rkey: string,
      meta: { tmdbId: string; season: number | null; episode: number | null; updatedMs: number } | null,
    ): void {
      if (!meta) {
        q("DELETE FROM friend_notes WHERE did = ? AND rkey = ?").run(did, rkey);
        return;
      }
      q(
        `INSERT INTO friend_notes (did, rkey, tmdb_id, season, episode, updated_ms) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (did, rkey) DO UPDATE SET tmdb_id = excluded.tmdb_id, season = excluded.season,
           episode = excluded.episode, updated_ms = excluded.updated_ms`,
      ).run(did, rkey, meta.tmdbId, meta.season, meta.episode, meta.updatedMs);
    },

    /**
     * Replaces the author's friends-note metadata with a full re-list of
     * their space, except rkeys in `skip` (written while the re-list ran).
     */
    replaceFriendNotes(
      did: string,
      rows: { rkey: string; tmdbId: string; season: number | null; episode: number | null; updatedMs: number }[],
      skip: ReadonlySet<string>,
      at: number,
    ): void {
      tx(() => {
        const keep = new Set(rows.map((r) => r.rkey));
        for (const { rkey } of q("SELECT rkey FROM friend_notes WHERE did = ?").all(did) as { rkey: string }[]) {
          if (!keep.has(rkey) && !skip.has(rkey)) q("DELETE FROM friend_notes WHERE did = ? AND rkey = ?").run(did, rkey);
        }
        const put = q(
          `INSERT INTO friend_notes (did, rkey, tmdb_id, season, episode, updated_ms) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (did, rkey) DO UPDATE SET tmdb_id = excluded.tmdb_id, season = excluded.season,
             episode = excluded.episode, updated_ms = excluded.updated_ms`,
        );
        for (const r of rows) if (!skip.has(r.rkey)) put.run(did, r.rkey, r.tmdbId, r.season, r.episode, r.updatedMs);
        q(
          `INSERT INTO friend_spaces (did, notes_listed_at) VALUES (?, ?)
           ON CONFLICT (did) DO UPDATE SET notes_listed_at = excluded.notes_listed_at`,
        ).run(did, at);
      });
    },

    /**
     * Friends-note metadata on one show (one season / one episode with
     * them) written by `viewer`'s CURRENT tvlog mutuals, newest first. The
     * mutual check is part of the query, so an unfollow (on either side)
     * hides an author's notes from the next render on.
     */
    friendNotesForViewer(
      viewer: string,
      where: { tmdbId: string; season?: number; episode?: number },
      limit: number,
    ): { did: string; rkey: string; season: number | null; episode: number | null; updatedMs: number }[] {
      const mutuals = `SELECT a.subject FROM tv_follows a
           JOIN tv_follows b ON b.did = a.subject AND b.subject = a.did WHERE a.did = ?`;
      const rows = (
        where.episode !== undefined && where.season !== undefined
          ? q(
              `SELECT did, rkey, season, episode, updated_ms FROM friend_notes
               WHERE tmdb_id = ? AND season = ? AND episode = ? AND did != ? AND did IN (${mutuals})
               ORDER BY updated_ms DESC, did, rkey LIMIT ?`,
            ).all(where.tmdbId, where.season, where.episode, viewer, viewer, limit)
          : where.season !== undefined
            ? q(
                `SELECT did, rkey, season, episode, updated_ms FROM friend_notes
                 WHERE tmdb_id = ? AND season = ? AND did != ? AND did IN (${mutuals})
                 ORDER BY updated_ms DESC, did, rkey LIMIT ?`,
              ).all(where.tmdbId, where.season, viewer, viewer, limit)
            : q(
                `SELECT did, rkey, season, episode, updated_ms FROM friend_notes
                 WHERE tmdb_id = ? AND did != ? AND did IN (${mutuals})
                 ORDER BY updated_ms DESC, did, rkey LIMIT ?`,
              ).all(where.tmdbId, viewer, viewer, limit)
      ) as { did: string; rkey: string; season: number | null; episode: number | null; updated_ms: number }[];
      return rows.map((r) => ({ did: r.did, rkey: r.rkey, season: r.season, episode: r.episode, updatedMs: r.updated_ms }));
    },

    /**
     * Friends-only note metadata for these logs (friends notes share their
     * log's rkey), only by `viewer`'s CURRENT mutuals (checked in the query).
     */
    friendNotesForLogs(
      viewer: string,
      keys: { did: string; rkey: string }[],
    ): { did: string; rkey: string; season: number | null; episode: number | null; updatedMs: number }[] {
      const st = q(
        `SELECT did, rkey, season, episode, updated_ms FROM friend_notes
         WHERE did = ?1 AND rkey = ?2 AND did != ?3
           AND EXISTS (SELECT 1 FROM tv_follows a JOIN tv_follows b ON b.did = a.subject AND b.subject = a.did
                       WHERE a.did = ?3 AND a.subject = ?1)`,
      );
      const out: { did: string; rkey: string; season: number | null; episode: number | null; updatedMs: number }[] = [];
      for (const k of keys) {
        const r = st.get(k.did, k.rkey, viewer) as
          | { did: string; rkey: string; season: number | null; episode: number | null; updated_ms: number }
          | undefined;
        if (r) out.push({ did: r.did, rkey: r.rkey, season: r.season, episode: r.episode, updatedMs: r.updated_ms });
      }
      return out;
    },

    /** The rkeys of `did`'s own friends-only notes (metadata only; /profile/notes). */
    friendNoteKeys(did: string): string[] {
      return (q("SELECT rkey FROM friend_notes WHERE did = ?").all(did) as { rkey: string }[]).map((r) => r.rkey);
    },

    // --- the author's friends space ----------------------------------------------

    /** The author's friends-space sync state, or null. */
    friendSpace(did: string): {
      createdAt: number | null;
      members: number;
      syncedAt: number | null;
      pendingSince: number | null;
      notesListedAt: number | null;
    } | null {
      const r = q("SELECT * FROM friend_spaces WHERE did = ?").get(did) as Record<string, number | null> | undefined;
      if (!r) return null;
      return {
        createdAt: r.created_at ?? null,
        members: Number(r.members ?? 0),
        syncedAt: r.synced_at ?? null,
        pendingSince: r.pending_since ?? null,
        notesListedAt: r.notes_listed_at ?? null,
      };
    },

    /** Updates parts of an author's friends-space sync state. */
    setFriendSpace(
      did: string,
      patch: { createdAt?: number; members?: number; syncedAt?: number; pendingSince?: number | null },
    ): void {
      q("INSERT OR IGNORE INTO friend_spaces (did) VALUES (?)").run(did);
      if (patch.createdAt !== undefined) {
        q("UPDATE friend_spaces SET created_at = COALESCE(created_at, ?) WHERE did = ?").run(patch.createdAt, did);
      }
      if (patch.members !== undefined) q("UPDATE friend_spaces SET members = ? WHERE did = ?").run(patch.members, did);
      if (patch.syncedAt !== undefined) q("UPDATE friend_spaces SET synced_at = ? WHERE did = ?").run(patch.syncedAt, did);
      if (patch.pendingSince !== undefined) {
        q("UPDATE friend_spaces SET pending_since = ? WHERE did = ?").run(patch.pendingSince, did);
      }
    },

    /** Authors with a friends space (healthz: counts). */
    friendSpaceCounts(): { spaces: number; pending: number; notes: number } {
      const n = (sql: string) => countOf(q(sql).get());
      return {
        spaces: n("SELECT COUNT(*) AS n FROM friend_spaces WHERE created_at IS NOT NULL"),
        pending: n("SELECT COUNT(*) AS n FROM friend_spaces WHERE pending_since IS NOT NULL"),
        notes: n("SELECT COUNT(*) AS n FROM friend_notes"),
      };
    },
  };
}
