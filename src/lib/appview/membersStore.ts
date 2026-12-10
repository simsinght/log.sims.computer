/**
 * The members directory (schema v10; src/lib/members.ts, the search's
 * Members scope) and the public profiles it lists (network_profiles).
 *
 * Members: accounts that signed in here (accounts) or were seen with tvlog
 * records (network_accounts.logs_seen). Each has (or will have) a
 * network_profiles row of public fields: handle, Bluesky name, avatar,
 * tvlog name. One local query answers the search; nothing is fetched.
 * Mixed into the Store by ./store.ts.
 *
 * Relative imports only (with .ts), for Node's strip-types.
 */
import { searchFold } from "../displayName.ts";
import type { FriendProfile } from "../friends/feed.ts";
import { countOf, didsOf, type Q, type Row, type Tx } from "./storeRows.ts";

export interface MemberRow {
  did: string;
  handle: string;
  /** Bluesky display name (cleaned at fetch time). */
  displayName: string | null;
  /** tvlog display name (cleaned when read). */
  tvDisplayName: string | null;
  avatar: string | null;
  iFollow: boolean;
  followsYou: boolean;
}

// The members directory's member set (schema v10): signed in here, or seen
// with tvlog records. A CTE so every directory query says it the same way.
const MEMBERS_CTE = `WITH members(did) AS (
  SELECT did FROM accounts
  UNION SELECT did FROM network_accounts WHERE logs_seen = 1
)`;

/**
 * The account's tvlog name in its directory row (created empty when there
 * is none yet: fetched_at 0, so its Bluesky profile is fetched soon). Also
 * what indexing an at.stim.tv.settings record writes (./recordsStore.ts).
 */
export function setTvName(q: Q, did: string, name: string | null, now: number): void {
  q(
    `INSERT INTO network_profiles (did, fetched_at, tv_display_name, tv_name_lc, tv_checked_at)
       VALUES (?, 0, ?, ?, ?)
       ON CONFLICT (did) DO UPDATE SET tv_display_name = excluded.tv_display_name,
         tv_name_lc = excluded.tv_name_lc, tv_checked_at = excluded.tv_checked_at`,
  ).run(did, name, name ? searchFold(name) : null, now);
}

export function membersStore(q: Q, tx: Tx) {
  // `q` under another name, for methods whose parameter is called q.
  const q_ = q;

  return {
    // --- profiles --------------------------------------------------------------

    /**
     * Cached profiles of `dids`: the Bluesky fields (fetchedAt 0 = never
     * fetched) and the tvlog name (tvDisplayName; from the index for an
     * account whose settings it reads, else last read from their record).
     */
    networkProfiles(dids: string[]): Map<string, FriendProfile & { fetchedAt: number; tvCheckedAt: number | null }> {
      const out = new Map<string, FriendProfile & { fetchedAt: number; tvCheckedAt: number | null }>();
      if (dids.length === 0) return out;
      const rows = q(
        `SELECT did, handle, display_name, avatar, fetched_at, tv_display_name, tv_checked_at FROM network_profiles
         WHERE did IN (SELECT value FROM json_each(?))`,
      ).all(JSON.stringify(dids)) as {
        did: string;
        handle: string | null;
        display_name: string | null;
        avatar: string | null;
        fetched_at: number;
        tv_display_name: string | null;
        tv_checked_at: number | null;
      }[];
      for (const r of rows) {
        out.set(r.did, {
          did: r.did,
          handle: r.handle,
          displayName: r.display_name,
          avatar: r.avatar,
          tvDisplayName: r.tv_display_name,
          fetchedAt: r.fetched_at,
          tvCheckedAt: r.tv_checked_at,
        });
      }
      return out;
    },

    /** Stores fetched profiles; `missing` (asked for, not returned) are stored empty so they aren't re-asked until the TTL. The tvlog name is kept. */
    upsertNetworkProfiles(profiles: FriendProfile[], missing: string[], now: number): void {
      tx(() => {
        const st = q(
          `INSERT INTO network_profiles (did, handle, display_name, avatar, fetched_at, name_lc) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (did) DO UPDATE SET handle = excluded.handle, display_name = excluded.display_name,
             avatar = excluded.avatar, fetched_at = excluded.fetched_at, name_lc = excluded.name_lc`,
        );
        for (const p of profiles) st.run(p.did, p.handle, p.displayName, p.avatar, now, p.displayName ? searchFold(p.displayName) : null);
        for (const d of missing) st.run(d, null, null, null, now, null);
      });
    },

    // --- the directory -----------------------------------------------------------

    /**
     * Members matching `q` (already folded with searchFold and LIKE-escaped
     * with '\\' by the caller) by handle, Bluesky name or tvlog name, as a
     * prefix (of the field, or of a word in a name) or anywhere inside. The
     * viewer is never one. Ranked: people the viewer follows on tvlog or who
     * follow them, then prefix matches, then the rest; then by name. Members
     * with no handle known yet can't be listed (rows link by handle).
     */
    memberSearch(viewer: string, q: string, limit: number): MemberRow[] {
      return (
        q_(
          `${MEMBERS_CTE}
           SELECT m.did AS did, COALESCE(p.handle, a.handle) AS handle, p.display_name AS display_name,
                  p.tv_display_name AS tv_display_name, p.avatar AS avatar,
                  EXISTS (SELECT 1 FROM tv_follows f WHERE f.did = ?1 AND f.subject = m.did) AS i_follow,
                  EXISTS (SELECT 1 FROM tv_follows f WHERE f.did = m.did AND f.subject = ?1) AS follows_me,
                  (lower(COALESCE(p.handle, a.handle)) LIKE ?2 ESCAPE '\\'
                    OR p.name_lc LIKE ?2 ESCAPE '\\' OR p.name_lc LIKE ?3 ESCAPE '\\'
                    OR p.tv_name_lc LIKE ?2 ESCAPE '\\' OR p.tv_name_lc LIKE ?3 ESCAPE '\\') AS prefix
           FROM members m
           LEFT JOIN network_profiles p ON p.did = m.did
           LEFT JOIN accounts a ON a.did = m.did
           WHERE m.did != ?1
             AND COALESCE(p.handle, a.handle) IS NOT NULL
             AND (lower(COALESCE(p.handle, a.handle)) LIKE ?4 ESCAPE '\\'
               OR p.name_lc LIKE ?4 ESCAPE '\\' OR p.tv_name_lc LIKE ?4 ESCAPE '\\')
           ORDER BY (i_follow OR follows_me) DESC, prefix DESC,
                    COALESCE(p.tv_name_lc, p.name_lc, lower(COALESCE(p.handle, a.handle))), m.did
           LIMIT ?5`,
        ).all(viewer, `${q}%`, `% ${q}%`, `%${q}%`, limit)
      ).map(toMemberRow);
    },

    /**
     * The viewer's tvlog people for an empty search: friends (mutual
     * follows), then people they follow, then people who follow them; by
     * name within each. Members only, never the viewer.
     */
    memberSuggestions(viewer: string, limit: number): MemberRow[] {
      return (
        q_(
          `${MEMBERS_CTE},
           people(did) AS (
             SELECT subject FROM tv_follows WHERE did = ?1
             UNION SELECT did FROM tv_follows WHERE subject = ?1
           )
           SELECT x.did AS did, COALESCE(p.handle, a.handle) AS handle, p.display_name AS display_name,
                  p.tv_display_name AS tv_display_name, p.avatar AS avatar,
                  EXISTS (SELECT 1 FROM tv_follows f WHERE f.did = ?1 AND f.subject = x.did) AS i_follow,
                  EXISTS (SELECT 1 FROM tv_follows f WHERE f.did = x.did AND f.subject = ?1) AS follows_me,
                  0 AS prefix
           FROM people x
           JOIN members m ON m.did = x.did
           LEFT JOIN network_profiles p ON p.did = x.did
           LEFT JOIN accounts a ON a.did = x.did
           WHERE x.did != ?1 AND COALESCE(p.handle, a.handle) IS NOT NULL
           ORDER BY (i_follow AND follows_me) DESC, i_follow DESC,
                    COALESCE(p.tv_name_lc, p.name_lc, lower(COALESCE(p.handle, a.handle))), x.did
           LIMIT ?2`,
        ).all(viewer, limit)
      ).map(toMemberRow);
    },

    /** Whether `did` is a member (signed in here, or seen with tvlog records). */
    isMember(did: string): boolean {
      return (
        q("SELECT 1 FROM accounts WHERE did = ?").get(did) !== undefined ||
        q("SELECT 1 FROM network_accounts WHERE did = ? AND logs_seen = 1").get(did) !== undefined
      );
    },

    /**
     * When each of `dids` joined tvlog, as far as this server knows: the
     * earliest of signing in here (accounts.added_at) and being first seen
     * with tvlog records (network_accounts, logs_seen). Absent: unknown.
     */
    joinedAt(dids: string[]): Map<string, number> {
      const out = new Map<string, number>();
      const st = q(
        `SELECT MIN(t) AS t FROM (
           SELECT added_at AS t FROM accounts WHERE did = ?1
           UNION ALL SELECT first_seen_at AS t FROM network_accounts WHERE did = ?1 AND logs_seen = 1)`,
      );
      for (const d of dids) {
        const r = st.get(d) as { t: number | null } | undefined;
        if (r?.t != null) out.set(d, r.t);
      }
      return out;
    },

    /** Members whose Bluesky profile is missing or fetched before `staleBefore`: missing first, then oldest. */
    directoryProfilesDue(staleBefore: number, limit: number): string[] {
      return didsOf(
        q_(
          `${MEMBERS_CTE}
           SELECT m.did AS did FROM members m LEFT JOIN network_profiles p ON p.did = m.did
           WHERE p.did IS NULL OR p.fetched_at < ?1
           ORDER BY COALESCE(p.fetched_at, -1), m.did LIMIT ?2`,
        ).all(staleBefore, limit),
      );
    },

    /** How many members have no profile row at all yet (the search waits a little for those). */
    directoryMissingCount(): number {
      return countOf(
        q_(
          `${MEMBERS_CTE}
           SELECT COUNT(*) AS n FROM members m WHERE NOT EXISTS (SELECT 1 FROM network_profiles p WHERE p.did = m.did)`,
        ).get(),
      );
    },

    /**
     * Members whose tvlog name must be read from their record (the index
     * doesn't read their settings: not signed in here, or not backfilled
     * since v10) and was never read, or last read before `staleBefore`.
     */
    directoryTvNamesDue(staleBefore: number, limit: number): string[] {
      return didsOf(
        q_(
          `${MEMBERS_CTE}
           SELECT m.did AS did FROM members m
           LEFT JOIN network_profiles p ON p.did = m.did
           LEFT JOIN accounts a ON a.did = m.did
           WHERE a.settings_indexed_at IS NULL
             AND (p.tv_checked_at IS NULL OR p.tv_checked_at < ?1)
           ORDER BY COALESCE(p.tv_checked_at, -1), m.did LIMIT ?2`,
        ).all(staleBefore, limit),
      );
    },

    /**
     * A tvlog name read from the account's own record (`name` already
     * cleaned; null: none set). Ignored for an account whose settings the
     * index reads (the index is the authority there).
     */
    setFetchedTvName(did: string, name: string | null, now: number): void {
      tx(() => {
        const a = q("SELECT settings_indexed_at AS t FROM accounts WHERE did = ?").get(did) as { t: number | null } | undefined;
        if (a && a.t !== null) return;
        setTvName(q, did, name, now);
      });
    },

    /** A failed read of the account's settings: try again after the TTL, keep what was known. */
    markTvNameChecked(did: string, now: number): void {
      q(
        `INSERT INTO network_profiles (did, fetched_at, tv_checked_at) VALUES (?, 0, ?)
         ON CONFLICT (did) DO UPDATE SET tv_checked_at = excluded.tv_checked_at`,
      ).run(did, now);
    },
  };
}

function toMemberRow(r: Row): MemberRow {
  return {
    did: r.did as string,
    handle: r.handle as string,
    displayName: r.display_name as string | null,
    tvDisplayName: r.tv_display_name as string | null,
    avatar: r.avatar as string | null,
    iFollow: r.i_follow === 1,
    followsYou: r.follows_me === 1,
  };
}
