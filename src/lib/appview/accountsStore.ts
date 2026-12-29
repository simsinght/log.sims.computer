/**
 * The appview's signed-in accounts (accounts: routing, backfill state, when
 * each optional collection was last read), their one-time data migrations
 * (account_migrations) and the small ingest key/value state (ingest_state:
 * the Jetstream cursor). Mixed into the Store by ./store.ts.
 *
 * Relative imports only (with .ts), for Node's strip-types.
 */
import { countOf, type Q, type Row } from "./storeRows.ts";

export type RoutingKind = "public" | "space";
export type BackfillState = "never" | "running" | "complete" | "failed";

export interface AccountRow {
  did: string;
  handle: string | null;
  pds: string | null;
  routing: RoutingKind;
  diarySpace: string | null;
  watchlistSpace: string | null;
  addedAt: number;
  backfillState: BackfillState;
  backfillStartedAt: number | null;
  backfillCompletedAt: number | null;
  backfillError: string | null;
  backfillPages: number | null;
  backfillMs: number | null;
  lastReconcileAt: number | null;
  // When a backfill that read at.stim.tv.favorite last completed (schema v6);
  // null: this account's favorites have never been read into the index.
  favoritesIndexedAt: number | null;
  // When a backfill that read at.stim.tv.follow last completed (schema v8);
  // null: this account's follows have never been read into the index.
  followsIndexedAt: number | null;
  // When a backfill that read at.stim.tv.settings last completed (schema
  // v10); null: the tvlog name isn't from the index yet.
  settingsIndexedAt: number | null;
  // When a backfill that read at.stim.tv.rating last completed (schema
  // v18); null: the account's ratings are read from the PDS until then.
  ratingsIndexedAt: number | null;
}

export function accountsStore(q: Q) {
  return {
    upsertAccount(a: {
      did: string;
      handle: string | null;
      pds: string | null;
      routing: RoutingKind;
      diarySpace: string | null;
      watchlistSpace: string | null;
    }): void {
      q(
        `INSERT INTO accounts (did, handle, pds, routing, diary_space, watchlist_space, added_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (did) DO UPDATE SET
           handle = COALESCE(excluded.handle, accounts.handle),
           pds = COALESCE(excluded.pds, accounts.pds),
           routing = excluded.routing,
           diary_space = excluded.diary_space,
           watchlist_space = excluded.watchlist_space`,
      ).run(a.did, a.handle, a.pds, a.routing, a.diarySpace, a.watchlistSpace, Date.now());
    },

    getAccount(did: string): AccountRow | null {
      const r = q("SELECT * FROM accounts WHERE did = ?").get(did);
      return r ? toAccount(r) : null;
    },

    /** The indexed account with this handle (lower case), or null. Signed-out pages resolve handles only here. */
    accountByHandle(handle: string): AccountRow | null {
      const r = q("SELECT * FROM accounts WHERE handle = ? LIMIT 1").get(handle);
      return r ? toAccount(r) : null;
    },

    listAccounts(): AccountRow[] {
      return q("SELECT * FROM accounts ORDER BY did").all().map(toAccount);
    },

    countAccounts(): number {
      return countOf(q("SELECT COUNT(*) AS n FROM accounts").get());
    },

    markBackfillStarted(did: string, at: number): void {
      q(
        `UPDATE accounts SET backfill_state = 'running', backfill_started_at = ?,
           backfill_error = NULL WHERE did = ?`,
      ).run(at, did);
    },

    markBackfillFailed(did: string, error: string): void {
      // Keep a previous completion: the index is still as good as it was.
      q(
        `UPDATE accounts SET backfill_state =
           CASE WHEN backfill_completed_at IS NULL THEN 'failed' ELSE 'complete' END,
           backfill_error = ? WHERE did = ?`,
      ).run(error, did);
    },

    // --- one-time account migrations ---------------------------------------

    migrationCompletedAt(did: string, name: string): number | null {
      const r = q("SELECT completed_at FROM account_migrations WHERE did = ? AND name = ?").get(
        did,
        name,
      ) as { completed_at: number } | undefined;
      return r?.completed_at ?? null;
    },

    migrationDetail(did: string, name: string): { completedAt: number; detail: string | null } | null {
      const r = q("SELECT completed_at, detail FROM account_migrations WHERE did = ? AND name = ?").get(did, name) as
        | { completed_at: number; detail: string | null }
        | undefined;
      return r ? { completedAt: r.completed_at, detail: r.detail } : null;
    },

    deleteMigration(did: string, name: string): void {
      q("DELETE FROM account_migrations WHERE did = ? AND name = ?").run(did, name);
    },

    markMigrationDone(did: string, name: string, at: number, detail: string | null): void {
      q(
        `INSERT INTO account_migrations (did, name, completed_at, detail) VALUES (?, ?, ?, ?)
         ON CONFLICT (did, name) DO UPDATE SET
           completed_at = excluded.completed_at, detail = excluded.detail`,
      ).run(did, name, at, detail);
    },

    // --- ingest state ------------------------------------------------------

    getState(key: string): string | null {
      const r = q("SELECT value FROM ingest_state WHERE key = ?").get(key) as
        | { value: string }
        | undefined;
      return r?.value ?? null;
    },

    setState(key: string, value: string): void {
      q(
        `INSERT INTO ingest_state (key, value) VALUES (?, ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      ).run(key, value);
    },
  };
}

function toAccount(r: Row): AccountRow {
  return {
    did: r.did as string,
    handle: (r.handle as string | null) ?? null,
    pds: (r.pds as string | null) ?? null,
    routing: r.routing === "space" ? "space" : "public",
    diarySpace: (r.diary_space as string | null) ?? null,
    watchlistSpace: (r.watchlist_space as string | null) ?? null,
    addedAt: r.added_at as number,
    backfillState: r.backfill_state as BackfillState,
    backfillStartedAt: (r.backfill_started_at as number | null) ?? null,
    backfillCompletedAt: (r.backfill_completed_at as number | null) ?? null,
    backfillError: (r.backfill_error as string | null) ?? null,
    backfillPages: (r.backfill_pages as number | null) ?? null,
    backfillMs: (r.backfill_ms as number | null) ?? null,
    lastReconcileAt: (r.last_reconcile_at as number | null) ?? null,
    favoritesIndexedAt: (r.favorites_indexed_at as number | null) ?? null,
    followsIndexedAt: (r.follows_indexed_at as number | null) ?? null,
    settingsIndexedAt: (r.settings_indexed_at as number | null) ?? null,
    ratingsIndexedAt: (r.ratings_indexed_at as number | null) ?? null,
  };
}
