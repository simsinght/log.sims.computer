/**
 * The appview's SQL for likes on notes and notifications (schema v14), kept
 * beside store.ts (which mixes it into the Store it returns: `...socialStore(q, tx)`),
 * so the two features read as one unit. Same rules as store.ts: typed
 * functions, no ORM, synchronous, nothing logged.
 *
 *  - note_likes: one row per (liked note, liker): the liker, the note's
 *    author and log rkey, where the like lives (public repo or the liker's
 *    friends space), the like record's own key, and when. DIDs, keys and
 *    times only, for every visibility: no text, no titles.
 *  - notifications: one row per (recipient, kind, actor, subject), recipient
 *    always an account signed in here; `retracted_ms` marks an undone one
 *    (hidden; a tombstone for a week). notifications_seen: when each
 *    recipient last opened /notifications.
 *  - replies on notes (note_replies, v15) are in ./repliesStore.ts; their
 *    notifications (kind "reply") are here with the rest.
 *
 * Relative imports only (with .ts), for Node's strip-types.
 */
import type { StatementSync } from "node:sqlite";
import { NETWORK_LIKES_PER_LIKER, type LikeRow, type LikeVisibility } from "../likes.ts";
import { NOTIFY_LIMITS, replySubject, type NotificationKind } from "../notifications/core.ts";
import { REPLY_LIMITS } from "../replies.ts";

export const SOCIAL_MIGRATION = `
  CREATE TABLE note_likes (
    author TEXT NOT NULL,
    rkey TEXT NOT NULL,
    liker TEXT NOT NULL,
    visibility TEXT NOT NULL,
    like_rkey TEXT NOT NULL,
    created_ms INTEGER NOT NULL,
    indexed_at INTEGER NOT NULL,
    PRIMARY KEY (author, rkey, liker)
  ) WITHOUT ROWID;
  CREATE INDEX note_likes_by_liker ON note_likes (liker, like_rkey);
  CREATE TABLE notifications (
    recipient TEXT NOT NULL,
    kind TEXT NOT NULL,
    actor TEXT NOT NULL,
    subject TEXT NOT NULL DEFAULT '',
    created_ms INTEGER NOT NULL,
    retracted_ms INTEGER,
    PRIMARY KEY (recipient, kind, actor, subject)
  ) WITHOUT ROWID;
  CREATE INDEX notifications_by_recipient_time ON notifications (recipient, created_ms DESC);
  CREATE INDEX notifications_by_actor_time ON notifications (actor, created_ms);
  CREATE TABLE notifications_seen (
    recipient TEXT PRIMARY KEY,
    seen_ms INTEGER NOT NULL
  ) WITHOUT ROWID;
`;

export interface NotificationRow {
  kind: NotificationKind;
  actor: string;
  subject: string;
  createdMs: number;
}

export type NotifyResult = "added" | "revived" | "exists" | "notLocal" | "self" | "rateLimited" | "collapsed";

type Q = (sql: string) => StatementSync;
type Tx = <T>(fn: () => T) => T;

function n(row: unknown): number {
  return Number((row as { n?: number } | undefined)?.n ?? 0);
}

export function socialStore(q: Q, tx: Tx) {
  // Per recipient, revivals in this process (notificationsStamp). Not
  // persisted: a restart changes every stamp at most once more.
  const revives = new Map<string, number>();
  const isLocal = (did: string) => q("SELECT 1 FROM accounts WHERE did = ?").get(did) !== undefined;

  function retract(recipient: string, kind: NotificationKind, actor: string, subject: string, now: number): boolean {
    return (
      Number(
        q(
          `UPDATE notifications SET retracted_ms = ?
           WHERE recipient = ? AND kind = ? AND actor = ? AND subject = ? AND retracted_ms IS NULL`,
        ).run(now, recipient, kind, actor, subject).changes,
      ) > 0
    );
  }

  /**
   * Records one notification. Only for a recipient signed in here, never
   * about oneself, at most NOTIFY_LIMITS.perActorPerHour new ones per actor
   * an hour; an existing row is left as it is, a retracted one revived
   * (same date). Past perRecipient the recipient's oldest go.
   */
  function add(r: { recipient: string; kind: NotificationKind; actor: string; subject: string; now: number }): NotifyResult {
    if (r.recipient === r.actor) return "self";
    if (!isLocal(r.recipient)) return "notLocal";
    return tx(() => {
      const prev = q(
        "SELECT retracted_ms FROM notifications WHERE recipient = ? AND kind = ? AND actor = ? AND subject = ?",
      ).get(r.recipient, r.kind, r.actor, r.subject) as { retracted_ms: number | null } | undefined;
      if (prev) {
        if (prev.retracted_ms === null) return "exists";
        q(
          "UPDATE notifications SET retracted_ms = NULL WHERE recipient = ? AND kind = ? AND actor = ? AND subject = ?",
        ).run(r.recipient, r.kind, r.actor, r.subject);
        // The only change that can bring the stamp's other parts back to an
        // earlier value (notificationsStamp).
        revives.set(r.recipient, (revives.get(r.recipient) ?? 0) + 1);
        return "revived";
      }
      const recent = n(
        q("SELECT COUNT(*) AS n FROM notifications WHERE actor = ? AND created_ms > ?").get(r.actor, r.now - 60 * 60_000),
      );
      if (recent >= NOTIFY_LIMITS.perActorPerHour) return "rateLimited";
      q(
        "INSERT INTO notifications (recipient, kind, actor, subject, created_ms, retracted_ms) VALUES (?, ?, ?, ?, ?, NULL)",
      ).run(r.recipient, r.kind, r.actor, r.subject, r.now);
      q(
        `DELETE FROM notifications WHERE recipient = ?1 AND (kind, actor, subject) IN (
           SELECT kind, actor, subject FROM notifications WHERE recipient = ?1
           ORDER BY created_ms DESC, kind, actor, subject LIMIT -1 OFFSET ?2)`,
      ).run(r.recipient, NOTIFY_LIMITS.perRecipient);
      return "added";
    });
  }

  return {
    // --- likes ---------------------------------------------------------------

    /**
     * One like into the index (write-through, or the network feed). A like
     * seen only on the feed by an account that isn't signed in here is
     * bounded per liker (NETWORK_LIKES_PER_LIKER). "inserted" for a new one.
     */
    likeUpsert(r: {
      liker: string;
      author: string;
      rkey: string;
      visibility: LikeVisibility;
      likeRkey: string;
      createdMs: number;
      now: number;
      capped?: boolean;
    }): "inserted" | "updated" | "refused" {
      return tx(() => {
        const prev = q("SELECT visibility FROM note_likes WHERE author = ? AND rkey = ? AND liker = ?").get(
          r.author,
          r.rkey,
          r.liker,
        ) as { visibility: string } | undefined;
        if (!prev && r.capped && n(q("SELECT COUNT(*) AS n FROM note_likes WHERE liker = ?").get(r.liker)) >= NETWORK_LIKES_PER_LIKER) {
          return "refused";
        }
        q(
          `INSERT INTO note_likes (author, rkey, liker, visibility, like_rkey, created_ms, indexed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (author, rkey, liker) DO UPDATE SET visibility = excluded.visibility,
             like_rkey = excluded.like_rkey, created_ms = excluded.created_ms, indexed_at = excluded.indexed_at`,
        ).run(r.author, r.rkey, r.liker, r.visibility, r.likeRkey, r.createdMs, r.now);
        return prev ? "updated" : "inserted";
      });
    },

    /** Removes `liker`'s like of the note; the row it was (its home), or null when there was none. */
    likeDelete(liker: string, author: string, rkey: string): { visibility: LikeVisibility } | null {
      return tx(() => {
        const prev = q("SELECT visibility FROM note_likes WHERE author = ? AND rkey = ? AND liker = ?").get(
          author,
          rkey,
          liker,
        ) as { visibility: LikeVisibility } | undefined;
        if (!prev) return null;
        q("DELETE FROM note_likes WHERE author = ? AND rkey = ? AND liker = ?").run(author, rkey, liker);
        return { visibility: prev.visibility };
      });
    },

    /**
     * A re-read of `liker`'s own friends space: their friends-visibility
     * likes become exactly `rows` (public likes untouched). New ones get no
     * notification (this is a re-read, not a live like).
     */
    replaceFriendsLikes(
      liker: string,
      rows: readonly { author: string; rkey: string; likeRkey: string; createdMs: number }[],
      now: number,
    ): void {
      tx(() => {
        const keep = new Set(rows.map((r) => `${r.author}/${r.rkey}`));
        const have = q("SELECT author, rkey FROM note_likes WHERE liker = ? AND visibility = 'friends'").all(liker) as {
          author: string;
          rkey: string;
        }[];
        const del = q("DELETE FROM note_likes WHERE author = ? AND rkey = ? AND liker = ?");
        for (const h of have) if (!keep.has(`${h.author}/${h.rkey}`)) del.run(h.author, h.rkey, liker);
        const put = q(
          `INSERT INTO note_likes (author, rkey, liker, visibility, like_rkey, created_ms, indexed_at)
           VALUES (?, ?, ?, 'friends', ?, ?, ?)
           ON CONFLICT (author, rkey, liker) DO UPDATE SET visibility = 'friends', like_rkey = excluded.like_rkey`,
        );
        for (const r of rows.slice(0, NETWORK_LIKES_PER_LIKER)) put.run(r.author, r.rkey, liker, r.likeRkey, r.createdMs, now);
      });
    },

    /** A like record deleted on the network feed (its key only): the note it was, or null. Public likes only. */
    likeDeleteByKey(liker: string, likeRkey: string): { author: string; rkey: string } | null {
      return tx(() => {
        const prev = q(
          "SELECT author, rkey FROM note_likes WHERE liker = ? AND like_rkey = ? AND visibility = 'public'",
        ).get(liker, likeRkey) as { author: string; rkey: string } | undefined;
        if (!prev) return null;
        q("DELETE FROM note_likes WHERE author = ? AND rkey = ? AND liker = ?").run(prev.author, prev.rkey, liker);
        return prev;
      });
    },

    /** Where `liker`'s like of the note lives, or null when they haven't liked it (by the index). */
    likeOf(liker: string, author: string, rkey: string): LikeVisibility | null {
      const r = q("SELECT visibility FROM note_likes WHERE author = ? AND rkey = ? AND liker = ?").get(author, rkey, liker) as
        | { visibility: LikeVisibility }
        | undefined;
      return r?.visibility ?? null;
    },

    /** Every like of these notes (`author/rkey` → rows), for laying hearts over note rows. */
    likesFor(keys: readonly { author: string; rkey: string }[]): Map<string, LikeRow[]> {
      const out = new Map<string, LikeRow[]>();
      const stmt = q("SELECT liker, visibility, created_ms FROM note_likes WHERE author = ? AND rkey = ? ORDER BY created_ms DESC LIMIT 1000");
      for (const k of keys) {
        const key = `${k.author}/${k.rkey}`;
        if (out.has(key)) continue;
        const rows = (stmt.all(k.author, k.rkey) as { liker: string; visibility: LikeVisibility; created_ms: number }[]).map(
          (r) => ({ liker: r.liker, visibility: r.visibility, createdMs: r.created_ms }),
        );
        out.set(key, rows);
      }
      return out;
    },

    /**
     * The note's author deleted it (or its log): its likes go, and the like
     * notifications about it. The likers' records stay in their repos and
     * spaces (they are theirs); nothing reads them back for a missing note.
     */
    likesDeleteSubject(author: string, rkey: string): number {
      return tx(() => {
        const removed = Number(q("DELETE FROM note_likes WHERE author = ? AND rkey = ?").run(author, rkey).changes);
        q("DELETE FROM notifications WHERE recipient = ? AND kind = 'like' AND subject = ?").run(author, rkey);
        return removed;
      });
    },

    /** Whether the index holds a PUBLIC note on `did`'s log `rkey` (their own index, or the network log index). */
    hasPublicNote(did: string, rkey: string): boolean {
      return (
        q("SELECT 1 FROM watches w JOIN records r ON r.did = w.did AND r.collection = 'at.stim.tv.log' AND r.rkey = w.rkey AND r.source = 'repo' WHERE w.did = ? AND w.rkey = ? AND w.has_note = 1").get(did, rkey) !== undefined ||
        q("SELECT 1 FROM network_logs WHERE did = ? AND rkey = ? AND note IS NOT NULL AND note != ''").get(did, rkey) !== undefined
      );
    },

    /** Whether the index holds a friends-only note's metadata for `did`'s log `rkey`. */
    hasFriendsNote(did: string, rkey: string): boolean {
      return q("SELECT 1 FROM friend_notes WHERE did = ? AND rkey = ?").get(did, rkey) !== undefined;
    },

    /** The CID of `did`'s public log `rkey` when their index holds it, else null. */
    publicLogCid(did: string, rkey: string): string | null {
      const r = q("SELECT cid FROM records WHERE did = ? AND collection = 'at.stim.tv.log' AND rkey = ? AND source = 'repo'").get(did, rkey) as
        | { cid: string }
        | undefined;
      return r?.cid ?? null;
    },

    /** What `did`'s log `rkey` is about (their own index), for a like notification's line. */
    logSubject(did: string, rkey: string): { tmdbId: number; season: number | null; episode: number | null } | null {
      const r = q("SELECT tmdb_id, season, episode FROM watches WHERE did = ? AND rkey = ?").get(did, rkey) as
        | { tmdb_id: string | number; season: number | null; episode: number | null }
        | undefined;
      const id = r ? Number(r.tmdb_id) : NaN;
      return r && Number.isInteger(id) && id > 0 ? { tmdbId: id, season: r.season, episode: r.episode } : null;
    },

    likeCounts(): { likes: number; friendsLikes: number } {
      return {
        likes: n(q("SELECT COUNT(*) AS n FROM note_likes").get()),
        friendsLikes: n(q("SELECT COUNT(*) AS n FROM note_likes WHERE visibility = 'friends'").get()),
      };
    },

    // --- notifications -----------------------------------------------------------

    /**
     * Records one notification. Only for a recipient signed in here, never
     * about oneself, at most NOTIFY_LIMITS.perActorPerHour new ones per actor
     * an hour; an existing row is left as it is, a retracted one revived
     * (same date). Past perRecipient the recipient's oldest go.
     */
    notifyAdd: add,

    /**
     * A reply notification (kind "reply", subject `<note rkey>/<reply rkey>`):
     * each reply is its own row, except that a burst (the same person on the
     * same note within REPLY_LIMITS.burstMs of their last live one) updates
     * that row's time instead ("collapsed": unread again, one row).
     */
    notifyReply(r: { recipient: string; actor: string; noteRkey: string; replyRkey: string; now: number }): NotifyResult {
      if (r.recipient === r.actor) return "self";
      if (!isLocal(r.recipient)) return "notLocal";
      return tx(() => {
        const prefix = replySubject(r.noteRkey, "");
        const burst = q(
          `SELECT subject FROM notifications WHERE recipient = ? AND kind = 'reply' AND actor = ?
             AND substr(subject, 1, length(?)) = ? AND retracted_ms IS NULL AND created_ms > ?
           ORDER BY created_ms DESC LIMIT 1`,
        ).get(r.recipient, r.actor, prefix, prefix, r.now - REPLY_LIMITS.burstMs) as { subject: string } | undefined;
        if (burst) {
          q("UPDATE notifications SET created_ms = ? WHERE recipient = ? AND kind = 'reply' AND actor = ? AND subject = ?").run(
            r.now,
            r.recipient,
            r.actor,
            burst.subject,
          );
          return "collapsed";
        }
        return add({ recipient: r.recipient, kind: "reply", actor: r.actor, subject: replySubject(r.noteRkey, r.replyRkey), now: r.now });
      });
    },

    /** Every reply notification by `actor` on the recipient's note: retracted (their replies there are gone). */
    notifyRetractReplies(r: { recipient: string; actor: string; noteRkey: string; now: number }): number {
      const prefix = replySubject(r.noteRkey, "");
      return Number(
        q(
          `UPDATE notifications SET retracted_ms = ? WHERE recipient = ? AND kind = 'reply' AND actor = ?
             AND substr(subject, 1, length(?)) = ? AND retracted_ms IS NULL`,
        ).run(r.now, r.recipient, r.actor, prefix, prefix).changes,
      );
    },

    /** The action was undone (unfollow, unlike): its notification is hidden. */
    notifyRetract(r: { recipient: string; kind: NotificationKind; actor: string; subject: string; now: number }): boolean {
      return retract(r.recipient, r.kind, r.actor, r.subject, r.now);
    },

    /**
     * A recipient's notifications, newest first, `limit` per page after
     * `after` (the previous page's last row). Retracted ones are left out.
     */
    notificationsPage(
      recipient: string,
      after: { createdMs: number; key: string } | null,
      limit: number,
    ): NotificationRow[] {
      const rows = (
        after
          ? q(
              `SELECT kind, actor, subject, created_ms FROM notifications
               WHERE recipient = ?1 AND retracted_ms IS NULL
                 AND (created_ms < ?2 OR (created_ms = ?2 AND kind || ':' || actor || ':' || subject > ?3))
               ORDER BY created_ms DESC, kind || ':' || actor || ':' || subject LIMIT ?4`,
            ).all(recipient, after.createdMs, after.key, limit)
          : q(
              `SELECT kind, actor, subject, created_ms FROM notifications
               WHERE recipient = ?1 AND retracted_ms IS NULL
               ORDER BY created_ms DESC, kind || ':' || actor || ':' || subject LIMIT ?2`,
            ).all(recipient, limit)
      ) as { kind: NotificationKind; actor: string; subject: string; created_ms: number }[];
      return rows.map((r) => ({ kind: r.kind, actor: r.actor, subject: r.subject, createdMs: r.created_ms }));
    },

    /** When the recipient last opened /notifications, or null (never). */
    notificationsSeenAt(recipient: string): number | null {
      const r = q("SELECT seen_ms FROM notifications_seen WHERE recipient = ?").get(recipient) as { seen_ms: number } | undefined;
      return r ? r.seen_ms : null;
    },

    /** Opening /notifications: everything up to `at` is seen (never moves back). */
    markNotificationsSeen(recipient: string, at: number): void {
      q(
        `INSERT INTO notifications_seen (recipient, seen_ms) VALUES (?, ?)
         ON CONFLICT (recipient) DO UPDATE SET seen_ms = MAX(seen_ms, excluded.seen_ms)`,
      ).run(recipient, at);
    },

    /** Whether the recipient has a (live) notification newer than they last looked. */
    hasUnreadNotifications(recipient: string): boolean {
      const seen = q("SELECT seen_ms FROM notifications_seen WHERE recipient = ?").get(recipient) as
        | { seen_ms: number }
        | undefined;
      return (
        q(
          "SELECT 1 FROM notifications WHERE recipient = ? AND retracted_ms IS NULL AND created_ms > ? LIMIT 1",
        ).get(recipient, seen?.seen_ms ?? -1) !== undefined
      );
    },

    /**
     * A stamp that changes whenever the recipient's notifications do (one
     * added, revived or retracted): the newest created and retracted times
     * and the live count, as one string ("0.0.0.0" with none). The home
     * refreshes when the bell's differs from the one it rendered with.
     * A revived row (same date) would restore an earlier value, so this
     * process's revival count for the recipient is part of it.
     */
    notificationsStamp(recipient: string): string {
      const r = q(
        `SELECT COALESCE(MAX(created_ms), 0) AS c, COALESCE(MAX(retracted_ms), 0) AS r,
           SUM(retracted_ms IS NULL) AS live FROM notifications WHERE recipient = ?`,
      ).get(recipient) as { c: number; r: number; live: number | null };
      return `${r.c}.${r.r}.${r.live ?? 0}.${revives.get(recipient) ?? 0}`;
    },

    /** Retention (90 days), tombstones (a week), and recipients no longer signed in here. */
    pruneNotifications(now: number): number {
      return tx(() => {
        let removed = Number(q("DELETE FROM notifications WHERE created_ms < ?").run(now - NOTIFY_LIMITS.retentionMs).changes);
        removed += Number(
          q("DELETE FROM notifications WHERE retracted_ms IS NOT NULL AND retracted_ms < ?").run(now - NOTIFY_LIMITS.tombstoneMs)
            .changes,
        );
        removed += Number(
          q("DELETE FROM notifications WHERE NOT EXISTS (SELECT 1 FROM accounts a WHERE a.did = notifications.recipient)").run()
            .changes,
        );
        q("DELETE FROM notifications_seen WHERE NOT EXISTS (SELECT 1 FROM accounts a WHERE a.did = notifications_seen.recipient)").run();
        return removed;
      });
    },

    notificationCounts(): { notifications: number; recipients: number } {
      return {
        notifications: n(q("SELECT COUNT(*) AS n FROM notifications WHERE retracted_ms IS NULL").get()),
        recipients: n(q("SELECT COUNT(DISTINCT recipient) AS n FROM notifications").get()),
      };
    },
  };
}
