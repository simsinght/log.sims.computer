/**
 * The appview's SQL for replies on notes (note_replies, schema v15). Mixed
 * into the Store by ./store.ts; the reply notifications live with the others
 * in ./socialStore.ts. Same rules as store.ts: typed functions, no ORM,
 * synchronous, nothing logged.
 *
 *  - note_replies: one row per reply: the replier, the record's key, the
 *    note's author and log rkey, where it lives, when. TEXT ONLY FOR A
 *    PUBLIC REPLY (a public record; capped at MAX_REPLY_CHARS): a friends
 *    reply's text is never stored here (a CHECK says so), it is read live
 *    with the viewer's own credential (src/lib/repliesServer.ts).
 *
 * Relative imports only (with .ts), for Node's strip-types.
 */
import { replySubject } from "../notifications/core.ts";
import { MAX_REPLY_CHARS, REPLY_LIMITS, type ReplyRow, type ReplyVisibility } from "../replies.ts";
import { countOf as n, type Q, type Tx } from "./storeRows.ts";

export const REPLIES_MIGRATION = `
  CREATE TABLE note_replies (
    replier TEXT NOT NULL,
    visibility TEXT NOT NULL CHECK (visibility IN ('public', 'friends')),
    reply_rkey TEXT NOT NULL,
    author TEXT NOT NULL,
    rkey TEXT NOT NULL,
    text TEXT CHECK (text IS NULL OR (visibility = 'public' AND length(text) <= ${MAX_REPLY_CHARS})),
    created_ms INTEGER NOT NULL,
    indexed_at INTEGER NOT NULL,
    PRIMARY KEY (replier, visibility, reply_rkey)
  ) WITHOUT ROWID;
  CREATE INDEX note_replies_by_note ON note_replies (author, rkey, created_ms);
`;

export function repliesStore(q: Q, tx: Tx) {
  return {
    /**
     * One reply into the index (write-through, the network feed). A friends
     * reply's text is dropped here whatever the caller passed (and the table
     * refuses it). Refused: a new reply on a note that already has
     * REPLY_LIMITS.perNote, or (`capped`: a replier not signed in here, seen
     * on the feed) past networkPerReplier of theirs.
     */
    replyUpsert(r: {
      replier: string;
      visibility: ReplyVisibility;
      replyRkey: string;
      author: string;
      rkey: string;
      text: string | null;
      createdMs: number;
      now: number;
      capped?: boolean;
    }): "inserted" | "updated" | "refused" {
      const text = r.visibility === "public" && r.text ? r.text.slice(0, MAX_REPLY_CHARS) : null;
      return tx(() => {
        const prev = q("SELECT author, rkey FROM note_replies WHERE replier = ? AND visibility = ? AND reply_rkey = ?").get(
          r.replier,
          r.visibility,
          r.replyRkey,
        ) as { author: string; rkey: string } | undefined;
        const fresh = !prev || prev.author !== r.author || prev.rkey !== r.rkey;
        if (fresh) {
          if (n(q("SELECT COUNT(*) AS n FROM note_replies WHERE author = ? AND rkey = ?").get(r.author, r.rkey)) >= REPLY_LIMITS.perNote) {
            return "refused";
          }
          if (r.capped && n(q("SELECT COUNT(*) AS n FROM note_replies WHERE replier = ?").get(r.replier)) >= REPLY_LIMITS.networkPerReplier) {
            return "refused";
          }
          // An edit elsewhere moved it to another note: it is that note's now.
          if (prev) q("DELETE FROM note_replies WHERE replier = ? AND visibility = ? AND reply_rkey = ?").run(r.replier, r.visibility, r.replyRkey);
        }
        q(
          `INSERT INTO note_replies (replier, visibility, reply_rkey, author, rkey, text, created_ms, indexed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (replier, visibility, reply_rkey) DO UPDATE SET text = excluded.text, indexed_at = excluded.indexed_at`,
        ).run(r.replier, r.visibility, r.replyRkey, r.author, r.rkey, text, r.createdMs, r.now);
        return fresh ? "inserted" : "updated";
      });
    },

    /** Removes one reply (by its home and key); the note it was on, or null when the index didn't have it. */
    replyDelete(replier: string, visibility: ReplyVisibility, replyRkey: string): { author: string; rkey: string } | null {
      return tx(() => {
        const prev = q("SELECT author, rkey FROM note_replies WHERE replier = ? AND visibility = ? AND reply_rkey = ?").get(
          replier,
          visibility,
          replyRkey,
        ) as { author: string; rkey: string } | undefined;
        if (!prev) return null;
        q("DELETE FROM note_replies WHERE replier = ? AND visibility = ? AND reply_rkey = ?").run(replier, visibility, replyRkey);
        return { author: prev.author, rkey: prev.rkey };
      });
    },

    /** One of `replier`'s replies by key (either home; public first), or null. */
    replyOf(replier: string, replyRkey: string): { visibility: ReplyVisibility; author: string; rkey: string } | null {
      const r = q(
        "SELECT visibility, author, rkey FROM note_replies WHERE replier = ? AND reply_rkey = ? ORDER BY visibility = 'public' DESC LIMIT 1",
      ).get(replier, replyRkey) as { visibility: ReplyVisibility; author: string; rkey: string } | undefined;
      return r ?? null;
    },

    /** How many replies `replier` has on the note (any home). */
    repliesByOn(replier: string, author: string, rkey: string): number {
      return n(q("SELECT COUNT(*) AS n FROM note_replies WHERE author = ? AND rkey = ? AND replier = ?").get(author, rkey, replier));
    },

    /** The replies on these notes without text (`author/rkey` → rows, oldest first), for the counts on note rows. */
    repliesFor(keys: readonly { author: string; rkey: string }[]): Map<string, ReplyRow[]> {
      const out = new Map<string, ReplyRow[]>();
      const stmt = q(
        `SELECT replier, reply_rkey, visibility, created_ms FROM note_replies WHERE author = ? AND rkey = ?
         ORDER BY created_ms, replier, reply_rkey LIMIT ${REPLY_LIMITS.perNote}`,
      );
      for (const k of keys) {
        const key = `${k.author}/${k.rkey}`;
        if (out.has(key)) continue;
        const rows = stmt.all(k.author, k.rkey) as { replier: string; reply_rkey: string; visibility: ReplyVisibility; created_ms: number }[];
        out.set(
          key,
          rows.map((r) => ({ replier: r.replier, replyRkey: r.reply_rkey, visibility: r.visibility, createdMs: r.created_ms })),
        );
      }
      return out;
    },

    /** One note's thread, oldest first: public replies with their text, friends ones without. */
    repliesThread(author: string, rkey: string): ReplyRow[] {
      const rows = q(
        `SELECT replier, reply_rkey, visibility, text, created_ms FROM note_replies WHERE author = ? AND rkey = ?
         ORDER BY created_ms, replier, reply_rkey LIMIT ${REPLY_LIMITS.perNote}`,
      ).all(author, rkey) as { replier: string; reply_rkey: string; visibility: ReplyVisibility; text: string | null; created_ms: number }[];
      return rows.map((r) => ({
        replier: r.replier,
        replyRkey: r.reply_rkey,
        visibility: r.visibility,
        createdMs: r.created_ms,
        text: r.visibility === "public" ? r.text : null,
      }));
    },

    /**
     * A re-read of `replier`'s own friends space: their friends replies
     * become exactly `rows` (metadata only; public ones untouched). No
     * notifications (a re-read, not a live reply). How many were new.
     */
    replaceFriendsReplies(
      replier: string,
      rows: readonly { replyRkey: string; author: string; rkey: string; createdMs: number }[],
      now: number,
    ): number {
      return tx(() => {
        const keep = new Set(rows.map((r) => r.replyRkey));
        const have = q("SELECT reply_rkey FROM note_replies WHERE replier = ? AND visibility = 'friends'").all(replier) as {
          reply_rkey: string;
        }[];
        const had = new Set(have.map((h) => h.reply_rkey));
        const del = q("DELETE FROM note_replies WHERE replier = ? AND visibility = 'friends' AND reply_rkey = ?");
        for (const h of had) if (!keep.has(h)) del.run(replier, h);
        const put = q(
          `INSERT INTO note_replies (replier, visibility, reply_rkey, author, rkey, text, created_ms, indexed_at)
           VALUES (?, 'friends', ?, ?, ?, NULL, ?, ?)
           ON CONFLICT (replier, visibility, reply_rkey) DO UPDATE SET author = excluded.author, rkey = excluded.rkey`,
        );
        const onNote = q("SELECT COUNT(*) AS n FROM note_replies WHERE author = ? AND rkey = ?");
        let added = 0;
        for (const r of rows.slice(0, REPLY_LIMITS.networkPerReplier)) {
          if (!had.has(r.replyRkey)) {
            if (n(onNote.get(r.author, r.rkey)) >= REPLY_LIMITS.perNote) continue;
            added++;
          }
          put.run(replier, r.replyRkey, r.author, r.rkey, r.createdMs, now);
        }
        return added;
      });
    },

    /**
     * The note's author deleted it (or its log): its replies go from the
     * index, and the reply notifications about it. The repliers' records stay
     * in their repos and spaces (orphans: they are theirs); nothing shows
     * them without the note.
     */
    repliesDeleteSubject(author: string, rkey: string): number {
      return tx(() => {
        const removed = Number(q("DELETE FROM note_replies WHERE author = ? AND rkey = ?").run(author, rkey).changes);
        const prefix = replySubject(rkey, "");
        q("DELETE FROM notifications WHERE recipient = ? AND kind = 'reply' AND substr(subject, 1, length(?)) = ?").run(
          author,
          prefix,
          prefix,
        );
        return removed;
      });
    },

    replyCounts(): { replies: number; friendsReplies: number } {
      return {
        replies: n(q("SELECT COUNT(*) AS n FROM note_replies").get()),
        friendsReplies: n(q("SELECT COUNT(*) AS n FROM note_replies WHERE visibility = 'friends'").get()),
      };
    },
  };
}
