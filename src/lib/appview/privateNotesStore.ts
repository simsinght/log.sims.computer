/**
 * Private notes (schema v4: at.stim.tv.note in the owner's diary space),
 * kept apart from watches.note on purpose: only privateNotes() /
 * privateNoteSyncedAt() read them, for the signed-in owner's own pages
 * (src/lib/privateNotesIndex.ts). No reader that could answer for another
 * viewer touches these tables, and record indexing (./recordsStore.ts)
 * never does either. Mixed into the Store by ./store.ts.
 *
 * Relative imports only (with .ts), for Node's strip-types.
 */
import type { Q, Tx } from "./storeRows.ts";

export function privateNotesStore(q: Q, tx: Tx) {
  return {
    /** The account's private notes by rkey. Owner's own pages only. */
    privateNotes(did: string): Map<string, string> {
      const rows = q("SELECT rkey, text FROM private_notes WHERE did = ?").all(did) as {
        rkey: string;
        text: string;
      }[];
      return new Map(rows.map((r) => [r.rkey, r.text]));
    },

    /** When the notes were last read in full from `space`, or null. */
    privateNoteSyncedAt(did: string, space: string): number | null {
      const r = q("SELECT space, synced_at FROM private_note_sync WHERE did = ?").get(did) as
        | { space: string; synced_at: number }
        | undefined;
      return r && r.space === space ? r.synced_at : null;
    },

    /**
     * Replaces the account's private notes with a full read of `space`,
     * except rkeys in `skip` (written by the app while the read ran).
     */
    replacePrivateNotes(
      did: string,
      space: string,
      notes: ReadonlyMap<string, string>,
      skip: ReadonlySet<string>,
      at: number,
    ): void {
      tx(() => {
        const existing = q("SELECT rkey FROM private_notes WHERE did = ?").all(did) as {
          rkey: string;
        }[];
        for (const { rkey } of existing) {
          if (!notes.has(rkey) && !skip.has(rkey)) {
            q("DELETE FROM private_notes WHERE did = ? AND rkey = ?").run(did, rkey);
          }
        }
        const put = q(
          `INSERT INTO private_notes (did, rkey, text, indexed_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (did, rkey) DO UPDATE SET text = excluded.text, indexed_at = excluded.indexed_at`,
        );
        for (const [rkey, text] of notes) if (!skip.has(rkey)) put.run(did, rkey, text, at);
        q(
          `INSERT INTO private_note_sync (did, space, synced_at) VALUES (?, ?, ?)
           ON CONFLICT (did) DO UPDATE SET space = excluded.space, synced_at = excluded.synced_at`,
        ).run(did, space, at);
      });
    },

    /** Write-through for one private note (null text = deleted). */
    setPrivateNote(did: string, rkey: string, text: string | null, at: number): void {
      if (text === null) {
        q("DELETE FROM private_notes WHERE did = ? AND rkey = ?").run(did, rkey);
      } else {
        q(
          `INSERT INTO private_notes (did, rkey, text, indexed_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (did, rkey) DO UPDATE SET text = excluded.text, indexed_at = excluded.indexed_at`,
        ).run(did, rkey, text, at);
      }
    },
  };
}
