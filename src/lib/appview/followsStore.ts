/**
 * Follows on tvlog (schema v8; at.stim.tv.follow, src/lib/follows.ts):
 * tv_follows, one row per usable record of an indexed account (written by
 * record indexing, ./recordsStore.ts) or a follow seen on the network feed
 * (networkFollowApply). Who follows whom, mutuals, counts. Mixed into the
 * Store by ./store.ts.
 *
 * Relative imports only (with .ts), for Node's strip-types.
 */
import { countOf, didsOf, type Q } from "./storeRows.ts";

export function followsStore(q: Q) {
  return {
    /** Whom `did` follows on tvlog, newest first. */
    tvFollowing(did: string, limit: number): { did: string; createdMs: number }[] {
      return (
        q("SELECT subject, created_ms FROM tv_follows WHERE did = ? ORDER BY created_ms DESC, rkey LIMIT ?").all(
          did,
          limit,
        ) as { subject: string; created_ms: number }[]
      ).map((r) => ({ did: r.subject, createdMs: r.created_ms }));
    },

    /** Indexed accounts that follow `subject` on tvlog, newest first. */
    tvFollowers(subject: string, limit: number): { did: string; createdMs: number }[] {
      return (
        q(
          `SELECT did, created_ms FROM tv_follows WHERE subject = ? AND did != ?
           ORDER BY created_ms DESC, did LIMIT ?`,
        ).all(subject, subject, limit) as { did: string; created_ms: number }[]
      ).map((r) => ({ did: r.did, createdMs: r.created_ms }));
    },

    /** Does `did` follow `subject` on tvlog (by the index)? */
    tvFollows(did: string, subject: string): boolean {
      return q("SELECT 1 FROM tv_follows WHERE did = ? AND subject = ? LIMIT 1").get(did, subject) !== undefined;
    },

    /** Whether `a` and `b` follow each other on tvlog (by the index). */
    tvMutual(a: string, b: string): boolean {
      return (
        q(
          `SELECT 1 FROM tv_follows x JOIN tv_follows y ON y.did = x.subject AND y.subject = x.did
           WHERE x.did = ? AND x.subject = ? LIMIT 1`,
        ).get(a, b) !== undefined
      );
    },

    /** Mutual follows of `did`: accounts it follows that follow it back (both indexed). */
    tvMutuals(did: string, limit: number): string[] {
      return didsOf(
        q(
          `SELECT a.subject AS did FROM tv_follows a
           JOIN tv_follows b ON b.did = a.subject AND b.subject = a.did
           WHERE a.did = ? ORDER BY a.created_ms DESC LIMIT ?`,
        ).all(did, limit),
      );
    },

    /** Every current tvlog mutual of `did` (the friends space's desired members), up to `limit`. */
    tvMutualsAll(did: string, limit: number): string[] {
      return didsOf(
        q(
          `SELECT a.subject AS did FROM tv_follows a
           JOIN tv_follows b ON b.did = a.subject AND b.subject = a.did
           WHERE a.did = ? AND a.subject != ? ORDER BY a.subject LIMIT ?`,
        ).all(did, did, limit),
      );
    },

    /** Counts of `did`'s follows, followers and mutuals on tvlog (index). */
    tvFollowCounts(did: string): { following: number; followers: number; mutuals: number } {
      const n = (sql: string, ...a: string[]) => countOf(q(sql).get(...a));
      return {
        following: n("SELECT COUNT(*) AS n FROM tv_follows WHERE did = ?", did),
        followers: n("SELECT COUNT(*) AS n FROM tv_follows WHERE subject = ? AND did != ?", did, did),
        mutuals: n(
          `SELECT COUNT(*) AS n FROM tv_follows a
           JOIN tv_follows b ON b.did = a.subject AND b.subject = a.did WHERE a.did = ?`,
          did,
        ),
      };
    },

    /** All indexed follow rows (healthz/metrics: a count). */
    tvFollowTotal(): number {
      return countOf(q("SELECT COUNT(*) AS n FROM tv_follows").get());
    },

    /**
     * The app's own follow write, confirmed by the PDS (/api/follow), as an
     * edge now: the follower's index may not hold the record yet (an account
     * not registered here, or still backfilling, gets no write-through), and
     * the person followed is notified at once, so their home's "Follows you"
     * tile must be able to show at once too. Same key as the record's derived
     * row (did, rkey), so the index's own copy, when it comes, is the same
     * row. `subject` null is the unfollow. True when a row changed.
     */
    ownFollowApply(did: string, rkey: string, subject: string | null, createdMs: number): boolean {
      if (subject === null) {
        return Number(q("DELETE FROM tv_follows WHERE did = ? AND rkey = ?").run(did, rkey).changes) > 0;
      }
      return (
        Number(
          q(
            `INSERT INTO tv_follows (did, rkey, subject, created_ms) VALUES (?, ?, ?, ?)
             ON CONFLICT (did, rkey) DO NOTHING`,
          ).run(did, rkey, subject, createdMs).changes,
        ) > 0
      );
    },

    /**
     * A follow seen on the network feed (socket #2, src/lib/friends) by an
     * account this index doesn't hold (an indexed account's follows come
     * from its own backfill and stream). Kept only when the follower or the
     * subject is a tvlog member (signed in here, or seen with tvlog
     * records), at most `cap` per follower; `subject` null is a delete.
     */
    networkFollowApply(did: string, rkey: string, subject: string | null, createdMs: number, cap = 1000): boolean {
      if (q("SELECT 1 FROM accounts WHERE did = ?").get(did) !== undefined) return false;
      if (subject === null) {
        return Number(q("DELETE FROM tv_follows WHERE did = ? AND rkey = ?").run(did, rkey).changes) > 0;
      }
      const member = (d: string) =>
        q("SELECT 1 FROM accounts WHERE did = ?").get(d) !== undefined ||
        q("SELECT 1 FROM network_accounts WHERE did = ? AND logs_seen = 1").get(d) !== undefined;
      if (!member(subject) && !member(did)) return false;
      const exists = q("SELECT 1 FROM tv_follows WHERE did = ? AND rkey = ?").get(did, rkey) !== undefined;
      if (!exists && countOf(q("SELECT COUNT(*) AS n FROM tv_follows WHERE did = ?").get(did)) >= cap) return false;
      q(
        `INSERT INTO tv_follows (did, rkey, subject, created_ms) VALUES (?, ?, ?, ?)
         ON CONFLICT (did, rkey) DO UPDATE SET subject = excluded.subject, created_ms = excluded.created_ms`,
      ).run(did, rkey, subject, createdMs);
      return true;
    },
  };
}
