/**
 * "People you know" suggestions (schema v11): each viewer's answer
 * (suggest_prefs), their Bluesky follow list, stored only while they have
 * Bluesky suggestions on (bsky_follows, with its fetch time in
 * follow_lists), and each suggestion tile's shown/dismissed times
 * (suggest_dismissed). Mixed into the Store by ./store.ts.
 *
 * Relative imports only (with .ts), for Node's strip-types.
 */
import { didsOf, type Q, type Tx } from "./storeRows.ts";

export function suggestionsStore(q: Q, tx: Tx) {
  const bskyOn = (viewer: string) =>
    q("SELECT 1 FROM suggest_prefs WHERE viewer = ? AND bluesky = 'on'").get(viewer) !== undefined;

  return {
    /** Whether the viewer opted in to Bluesky suggestions: null = never answered. */
    bskySuggest(viewer: string): "on" | "off" | null {
      const r = q("SELECT bluesky FROM suggest_prefs WHERE viewer = ?").get(viewer) as { bluesky: string } | undefined;
      return r ? (r.bluesky === "on" ? "on" : "off") : null;
    },

    /**
     * Turns Bluesky suggestions on, or off ("Not now", "Stop suggesting from
     * Bluesky"): off also deletes the viewer's stored Bluesky follow list.
     */
    setBskySuggest(viewer: string, on: boolean, now: number): void {
      tx(() => {
        q(
          `INSERT INTO suggest_prefs (viewer, bluesky, answered_at) VALUES (?, ?, ?)
           ON CONFLICT (viewer) DO UPDATE SET bluesky = excluded.bluesky, answered_at = excluded.answered_at`,
        ).run(viewer, on ? "on" : "off", now);
        if (!on) {
          q("DELETE FROM bsky_follows WHERE viewer = ?").run(viewer);
          q("DELETE FROM follow_lists WHERE viewer = ?").run(viewer);
        }
      });
    },

    /** Back to "never answered": the answer and any stored Bluesky list deleted (the welcome's discard). */
    clearBskySuggest(viewer: string): void {
      tx(() => {
        q("DELETE FROM suggest_prefs WHERE viewer = ?").run(viewer);
        q("DELETE FROM bsky_follows WHERE viewer = ?").run(viewer);
        q("DELETE FROM follow_lists WHERE viewer = ?").run(viewer);
      });
    },

    followList(viewer: string): { fetchedAt: number; follows: number; truncated: boolean } | null {
      const r = q("SELECT fetched_at, follows, truncated FROM follow_lists WHERE viewer = ?").get(viewer) as
        | { fetched_at: number; follows: number; truncated: number }
        | undefined;
      return r ? { fetchedAt: r.fetched_at, follows: r.follows, truncated: r.truncated === 1 } : null;
    },

    /**
     * Replaces the viewer's cached Bluesky follow list (bsky_follows) in one
     * transaction, only while they have Bluesky suggestions on (a read that
     * finishes after they turned it off writes nothing). False when off.
     */
    replaceFollows(viewer: string, dids: string[], truncated: boolean, now: number): boolean {
      return tx(() => {
        if (!bskyOn(viewer)) return false;
        q("DELETE FROM bsky_follows WHERE viewer = ?").run(viewer);
        const ins = q("INSERT OR IGNORE INTO bsky_follows (viewer, did) VALUES (?, ?)");
        for (const d of dids) ins.run(viewer, d);
        q(
          `INSERT INTO follow_lists (viewer, fetched_at, follows, truncated) VALUES (?, ?, ?, ?)
           ON CONFLICT (viewer) DO UPDATE SET fetched_at = excluded.fetched_at,
             follows = excluded.follows, truncated = excluded.truncated`,
        ).run(viewer, now, dids.length, truncated ? 1 : 0);
        return true;
      });
    },

    /**
     * The viewer's Bluesky follows (bsky_follows: only stored while they
     * have Bluesky suggestions on) that are on tvlog: the account has signed
     * in here (accounts) or was seen with tvlog records (network_accounts,
     * logs_seen), the members directory's rule. No
     * crawl: only what the server already knows. Up to `limit`.
     */
    blueskyFollowsOnTvlog(viewer: string, limit: number): string[] {
      return didsOf(
        q(
          `SELECT f.did FROM bsky_follows f
           WHERE f.viewer = ? AND f.did != ?
             AND (EXISTS (SELECT 1 FROM accounts a WHERE a.did = f.did)
               OR EXISTS (SELECT 1 FROM network_accounts n WHERE n.did = f.did AND n.logs_seen = 1))
           LIMIT ?`,
        ).all(viewer, viewer, limit),
      );
    },

    /**
     * The viewer's suggestion tiles just rendered: their first-shown time
     * (kept; a later render doesn't move it). At most `cap` people per
     * viewer, the oldest dropped.
     */
    markSuggestionsShown(viewer: string, dids: string[], now: number, cap = 2000): void {
      if (dids.length === 0) return;
      tx(() => {
        const ins = q("INSERT OR IGNORE INTO suggest_dismissed (viewer, did, shown_at) VALUES (?, ?, ?)");
        for (const d of dids) ins.run(viewer, d, now);
        q(
          `DELETE FROM suggest_dismissed WHERE viewer = ?1 AND did IN (
             SELECT did FROM suggest_dismissed WHERE viewer = ?1 ORDER BY shown_at DESC, did LIMIT -1 OFFSET ?2)`,
        ).run(viewer, cap);
      });
    },

    /** The viewer opened `did`'s tile: never shown again. */
    dismissSuggestion(viewer: string, did: string, now: number): void {
      q(
        `INSERT INTO suggest_dismissed (viewer, did, shown_at, dismissed_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (viewer, did) DO UPDATE SET dismissed_at = excluded.dismissed_at`,
      ).run(viewer, did, now, now);
    },

    /** People whose tile is done for the viewer: pressed, or first shown at or before `shownBefore`. */
    dismissedSuggestions(viewer: string, shownBefore: number = -Infinity): Set<string> {
      return new Set(
        didsOf(
          q("SELECT did FROM suggest_dismissed WHERE viewer = ? AND (dismissed_at IS NOT NULL OR shown_at <= ?)").all(
            viewer,
            Number.isFinite(shownBefore) ? shownBefore : -1,
          ),
        ),
      );
    },
  };
}
