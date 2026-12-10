/**
 * The appview's ONE SQL module. Every statement the appview runs lives here
 * behind a typed function, so a later move to Postgres (or another driver) is
 * contained to this file. No ORM.
 *
 * Driver: Node's built-in `node:sqlite` (DatabaseSync). Loaded through
 * process.getBuiltinModule so neither the Next bundler nor the importer CLI has
 * to know about it, and nothing native has to build in the Docker image (see
 * docs/architecture.md → Appview for the comparison with better-sqlite3).
 * Synchronous: every call is short and the app is a single process.
 *
 * The file holds users' record contents, including private diary notes. It is
 * created 0600 inside the 0700 data dir, and nothing here logs values.
 *
 * Only relative imports (with .ts extensions), so scripts/appview-check.ts can
 * load it under Node's native TS strip-types.
 */
import fs from "node:fs";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import {
  FOLLOW,
  LIST,
  LIST_ITEM,
  SETTINGS,
  SETTINGS_KEY,
  WATCH,
  WATCHLIST_ITEM,
  deriveFavorite,
  deriveFollow,
  deriveList,
  deriveListItem,
  deriveSettingsName,
  deriveWatch,
  deriveWatchlistItem,
  type ListItemRow,
  type WatchRow,
} from "./derive.ts";
import { addMsSince, count } from "../metrics/counters.ts";
import {
  FAVORITE_COLLECTIONS,
  favoriteKind,
  isFavoriteCollection,
  type Favorite,
  type FavoriteKind,
} from "../favorites.ts";
import type { FriendLog, FriendProfile, NetworkEvent, NetworkLog } from "../friends/feed.ts";
import { searchFold } from "../displayName.ts";
import { SOCIAL_MIGRATION, socialStore } from "./socialStore.ts";

export const DRIVER = "node:sqlite";

export type Source = "repo" | "space";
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
}

export interface StagedRecord {
  collection: string;
  rkey: string;
  cid: string;
  source: Source;
  value: unknown;
}

export type ApplyResult = "inserted" | "updated" | "unchanged" | "skipped";

// ---------------------------------------------------------------------------
// Schema (user_version ladder). Append a step; never edit a shipped one.

const MIGRATIONS: string[] = [
  // 1: initial schema
  `
  CREATE TABLE accounts (
    did TEXT PRIMARY KEY,
    handle TEXT,
    pds TEXT,
    routing TEXT NOT NULL DEFAULT 'public',
    diary_space TEXT,
    watchlist_space TEXT,
    added_at INTEGER NOT NULL,
    backfill_state TEXT NOT NULL DEFAULT 'never',
    backfill_started_at INTEGER,
    backfill_completed_at INTEGER,
    backfill_error TEXT,
    backfill_pages INTEGER,
    backfill_ms INTEGER,
    last_reconcile_at INTEGER
  );

  -- Raw copy of every indexed record (the source for re-deriving rows).
  CREATE TABLE records (
    did TEXT NOT NULL,
    collection TEXT NOT NULL,
    rkey TEXT NOT NULL,
    cid TEXT NOT NULL,
    source TEXT NOT NULL,
    json TEXT NOT NULL,
    indexed_at INTEGER NOT NULL,
    PRIMARY KEY (did, collection, rkey)
  ) WITHOUT ROWID;

  -- computer.sims.log.watch, one row per play.
  CREATE TABLE watches (
    did TEXT NOT NULL,
    rkey TEXT NOT NULL,
    tmdb_id TEXT NOT NULL,
    media_type TEXT NOT NULL,
    season INTEGER,
    episode INTEGER,
    watched_at TEXT NOT NULL,
    watched_ms INTEGER NOT NULL,
    rewatch INTEGER NOT NULL,
    tags TEXT NOT NULL,
    note TEXT,
    has_note INTEGER NOT NULL,
    subject_uri TEXT,
    created_at TEXT,
    PRIMARY KEY (did, rkey)
  ) WITHOUT ROWID;
  CREATE INDEX watches_by_time ON watches (did, watched_ms DESC, rkey DESC);
  CREATE INDEX watches_by_show ON watches (did, tmdb_id, watched_ms);
  CREATE INDEX watches_by_episode ON watches (did, tmdb_id, season, episode, watched_ms);
  CREATE INDEX watches_with_note ON watches (did, tmdb_id) WHERE has_note = 1;

  CREATE TABLE watch_tags (
    did TEXT NOT NULL,
    rkey TEXT NOT NULL,
    tag TEXT NOT NULL,
    PRIMARY KEY (did, rkey, tag)
  ) WITHOUT ROWID;
  CREATE INDEX watch_tags_by_tag ON watch_tags (did, tag);

  -- list items: at.stim.tv.listItem (was social.popfeed.feed.listItem until
  -- migration 7) + the shared watchlist's at.stim.tv.watchlistItem.
  CREATE TABLE list_items (
    did TEXT NOT NULL,
    collection TEXT NOT NULL,
    rkey TEXT NOT NULL,
    kind TEXT NOT NULL,
    list_type TEXT NOT NULL,
    list_uri TEXT,
    creative_work_type TEXT NOT NULL,
    tmdb_id TEXT NOT NULL,
    imdb_id TEXT,
    title TEXT,
    poster_url TEXT,
    release_date TEXT,
    added_at TEXT NOT NULL,
    added_ms INTEGER NOT NULL,
    episode_count INTEGER NOT NULL,
    PRIMARY KEY (did, collection, rkey)
  ) WITHOUT ROWID;
  CREATE INDEX list_items_by_list ON list_items (did, list_type, added_ms DESC);
  CREATE INDEX list_items_by_show ON list_items (did, tmdb_id);

  -- listItem.watchedEpisodes, one row per (season, episode).
  CREATE TABLE list_item_episodes (
    did TEXT NOT NULL,
    rkey TEXT NOT NULL,
    season INTEGER NOT NULL,
    episode INTEGER NOT NULL,
    episode_tmdb_id TEXT,
    PRIMARY KEY (did, rkey, season, episode)
  ) WITHOUT ROWID;

  CREATE TABLE lists (
    did TEXT NOT NULL,
    rkey TEXT NOT NULL,
    list_type TEXT NOT NULL,
    name TEXT NOT NULL,
    created_at TEXT,
    PRIMARY KEY (did, rkey)
  ) WITHOUT ROWID;
  CREATE INDEX lists_by_type ON lists (did, list_type);

  -- Pages read by a running backfill, swapped in atomically at its end.
  CREATE TABLE backfill_stage (
    did TEXT NOT NULL,
    collection TEXT NOT NULL,
    rkey TEXT NOT NULL,
    cid TEXT NOT NULL,
    source TEXT NOT NULL,
    json TEXT NOT NULL,
    PRIMARY KEY (did, collection, rkey)
  ) WITHOUT ROWID;

  -- Small key/value state (the Jetstream cursor).
  CREATE TABLE ingest_state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
  // 2: one-time per-account data migrations (the 2026-12-01 lexicon rename).
  `
  CREATE TABLE account_migrations (
    did TEXT NOT NULL,
    name TEXT NOT NULL,
    completed_at INTEGER NOT NULL,
    detail TEXT,
    PRIMARY KEY (did, name)
  ) WITHOUT ROWID;
  `,
  // 3: watches.watched_precision — at.stim.tv.log#watchedAtPrecision
  // (2026-12-06; "year" / "month" / "day", NULL = exact or undated). Filled
  // here from the stored raw records (derive.ts's rule), so no re-index.
  `
  ALTER TABLE watches ADD COLUMN watched_precision TEXT;
  UPDATE watches SET watched_precision = (
    SELECT CASE WHEN json_extract(r.json, '$.watchedAtPrecision') IN ('year', 'month', 'day')
      THEN json_extract(r.json, '$.watchedAtPrecision') END
    FROM records r
    WHERE r.did = watches.did AND r.collection = '${WATCH}' AND r.rkey = watches.rkey
  )
  WHERE watched_ms != 0;
  `,
  // 4: private notes (at.stim.tv.note in the owner's diary space), kept apart
  // from watches.note on purpose: only privateNotes()/privateNoteSync() read
  // them, for the signed-in owner's own pages (src/lib/privateNotesIndex.ts).
  // No reader that could answer for another viewer touches this table, and
  // backfill/commitStage never do either.
  `
  CREATE TABLE private_notes (
    did TEXT NOT NULL,
    rkey TEXT NOT NULL,
    text TEXT NOT NULL,
    indexed_at INTEGER NOT NULL,
    PRIMARY KEY (did, rkey)
  ) WITHOUT ROWID;

  -- When the account's private notes were last read in full, and from which
  -- space (a different space means the rows are not this space's).
  CREATE TABLE private_note_sync (
    did TEXT PRIMARY KEY,
    space TEXT NOT NULL,
    synced_at INTEGER NOT NULL
  ) WITHOUT ROWID;
  `,
  // 5: the Friends row (src/lib/friends). Public at.stim.tv.log records of
  // ANY account, from a collection-only Jetstream feed plus small PDS
  // catch-ups — lean rows only (no note, no tags, no raw JSON), and only the
  // logs the row can show (TV, not an import/backfill, under 180 days; see
  // src/lib/friends/feed.ts). Kept apart from records/watches, which hold
  // signed-in accounts' full diaries; nothing here is read by those readers.
  `
  CREATE TABLE network_logs (
    did TEXT NOT NULL,
    rkey TEXT NOT NULL,
    tmdb_id INTEGER NOT NULL,
    season INTEGER NOT NULL,
    episode INTEGER NOT NULL,
    watched_ms INTEGER NOT NULL,
    watched_precision TEXT,
    created_ms INTEGER NOT NULL,
    indexed_at INTEGER NOT NULL,
    PRIMARY KEY (did, rkey)
  ) WITHOUT ROWID;
  CREATE INDEX network_logs_by_did_time ON network_logs (did, created_ms DESC);
  CREATE INDEX network_logs_by_time ON network_logs (created_ms);

  -- Accounts seen with at.stim.tv.log records, and their one-time catch-up.
  CREATE TABLE network_accounts (
    did TEXT PRIMARY KEY,
    first_seen_at INTEGER NOT NULL,
    -- idle: known, nobody here follows it (nothing stored); pending/done/
    -- failed: its catch-up, once some viewer follows it.
    catchup_state TEXT NOT NULL DEFAULT 'idle',
    catchup_at INTEGER,
    catchup_attempts INTEGER NOT NULL DEFAULT 0
  ) WITHOUT ROWID;

  -- Each viewer's public Bluesky follows (DIDs only), refreshed in the background.
  CREATE TABLE follow_lists (
    viewer TEXT PRIMARY KEY,
    fetched_at INTEGER NOT NULL,
    follows INTEGER NOT NULL,
    truncated INTEGER NOT NULL
  ) WITHOUT ROWID;
  CREATE TABLE follows (
    viewer TEXT NOT NULL,
    did TEXT NOT NULL,
    PRIMARY KEY (viewer, did)
  ) WITHOUT ROWID;
  CREATE INDEX follows_by_did ON follows (did);

  -- Public Bluesky profiles of accounts shown in some viewer's row (name + avatar only).
  CREATE TABLE network_profiles (
    did TEXT PRIMARY KEY,
    handle TEXT,
    display_name TEXT,
    avatar TEXT,
    fetched_at INTEGER NOT NULL
  ) WITHOUT ROWID;
  `,
  // 6: favorites (at.stim.tv.favorite, public repo only; src/lib/favorites.ts).
  // One row per usable record, keyed like the record (the key IS the subject).
  // Accounts indexed before this read no favorites: clearing
  // last_reconcile_at makes each one re-read on its next request (or the
  // next reconcile tick), and the favorites reader answers from the PDS for
  // an account until that re-read has completed (favorites_indexed_at).
  `
  CREATE TABLE favorites (
    did TEXT NOT NULL,
    rkey TEXT NOT NULL,
    tmdb_id INTEGER NOT NULL,
    season INTEGER,
    episode INTEGER,
    title TEXT,
    poster_url TEXT,
    created_at TEXT NOT NULL,
    created_ms INTEGER NOT NULL,
    PRIMARY KEY (did, rkey)
  ) WITHOUT ROWID;
  CREATE INDEX favorites_by_time ON favorites (did, created_ms DESC);
  ALTER TABLE accounts ADD COLUMN favorites_indexed_at INTEGER;
  UPDATE accounts SET last_reconcile_at = NULL;
  `,
  // 7: the lists moved to tvlog's own at.stim.tv.list / .listItem
  // (src/lib/lists.ts, December 2026). The index stops holding Popfeed's
  // social.popfeed.feed.list / .listItem and the pre-rename diary
  // collections (whose one-time move, and its purge, were retired with
  // this). Every derived list row came from Popfeed (the shared watchlist's
  // rows stay), so lists and list_item_episodes empty out; clearing
  // last_reconcile_at re-reads each account (now the new collections) on its
  // next request or reconcile tick. Until an account has its own lists in
  // the index, list readers answer from the PDS (service.ts readyListStore).
  `
  DELETE FROM records WHERE collection IN (
    'social.popfeed.feed.list', 'social.popfeed.feed.listItem',
    'computer.sims.log.watch', 'at.stim.tv.watch', 'computer.sims.log.watchlistItem');
  DELETE FROM list_items WHERE collection IN (
    'social.popfeed.feed.listItem', 'computer.sims.log.watchlistItem');
  DELETE FROM list_item_episodes;
  DELETE FROM lists;
  DELETE FROM backfill_stage;
  UPDATE accounts SET last_reconcile_at = NULL;
  `,
  // 8: follows on tvlog (at.stim.tv.follow, public repo; src/lib/follows.ts).
  // tv_follows: one row per usable record of an indexed account (the key IS
  // the subject), so "who do I follow", "who follows me" (among indexed
  // accounts) and mutuals are local queries. follows.via: where the Friends
  // row's follow came from, as bits (1 Bluesky, 2 tvlog); every row before
  // this was a Bluesky follow. Accounts indexed before this read no follows:
  // clearing last_reconcile_at re-reads each one (follows_indexed_at says
  // when one has been).
  `
  CREATE TABLE tv_follows (
    did TEXT NOT NULL,
    rkey TEXT NOT NULL,
    subject TEXT NOT NULL,
    created_ms INTEGER NOT NULL,
    PRIMARY KEY (did, rkey)
  ) WITHOUT ROWID;
  CREATE INDEX tv_follows_by_subject ON tv_follows (subject, did);
  ALTER TABLE accounts ADD COLUMN follows_indexed_at INTEGER;
  ALTER TABLE follows ADD COLUMN via INTEGER NOT NULL DEFAULT 1;
  UPDATE accounts SET last_reconcile_at = NULL;
  `,
  // 9: friends-only notes (src/lib/friendsNotes). METADATA ONLY: which of an
  // author's friends-space notes exist and what they are about, so a viewer's
  // show/episode page knows whose notes to fetch (the text itself is fetched
  // from the author's PDS with the viewer's own space credential and held in
  // process memory for minutes, never here). friend_spaces: each author's
  // member-list sync state, counts only.
  `
  CREATE TABLE friend_notes (
    did TEXT NOT NULL,
    rkey TEXT NOT NULL,
    tmdb_id TEXT NOT NULL,
    season INTEGER,
    episode INTEGER,
    updated_ms INTEGER NOT NULL,
    PRIMARY KEY (did, rkey)
  ) WITHOUT ROWID;
  CREATE INDEX friend_notes_by_show ON friend_notes (tmdb_id, season, episode, updated_ms DESC);

  CREATE TABLE friend_spaces (
    did TEXT PRIMARY KEY,
    created_at INTEGER,
    members INTEGER NOT NULL DEFAULT 0,
    synced_at INTEGER,
    pending_since INTEGER,
    notes_listed_at INTEGER
  ) WITHOUT ROWID;
  `,
  // 10: the members directory (src/lib/members; the search's Members scope)
  // and tvlog display names (at.stim.tv.settings#displayName). Every known
  // tvlog account keeps a network_profiles row (public profile fields only):
  // its Bluesky name and avatar as before, plus its tvlog name and when that
  // was last read, and lower-cased copies of both names for the search.
  // network_accounts.logs_seen: 1 when the account was seen WITH tvlog
  // records (the feed, relay discovery, a catch-up), 0 when it is only known
  // because someone here follows it on tvlog (not a member until it logs).
  // Rows from before this that only a tvlog follow explains start at 0;
  // discovery or a catch-up sets them. accounts.settings_indexed_at: when a
  // backfill that read the settings record completed (the tvlog name then
  // comes from the index); clearing last_reconcile_at re-reads everyone.
  `
  ALTER TABLE network_profiles ADD COLUMN tv_display_name TEXT;
  ALTER TABLE network_profiles ADD COLUMN tv_checked_at INTEGER;
  ALTER TABLE network_profiles ADD COLUMN name_lc TEXT;
  ALTER TABLE network_profiles ADD COLUMN tv_name_lc TEXT;
  UPDATE network_profiles SET name_lc = lower(display_name) WHERE display_name IS NOT NULL;
  ALTER TABLE network_accounts ADD COLUMN logs_seen INTEGER NOT NULL DEFAULT 1;
  UPDATE network_accounts SET logs_seen = 0
    WHERE NOT EXISTS (SELECT 1 FROM network_logs l WHERE l.did = network_accounts.did)
      AND EXISTS (SELECT 1 FROM tv_follows t WHERE t.subject = network_accounts.did);
  ALTER TABLE accounts ADD COLUMN settings_indexed_at INTEGER;
  UPDATE accounts SET last_reconcile_at = NULL;
  `,
  // 11: tvlog's own graph (December 2026). The home's row is the viewer's
  // tvlog follows only (follows keeps just those: via = 2). A viewer's
  // Bluesky follow list is read only after they asked ("See who you know
  // on tvlog?" → Check, or Find friends), lives in bsky_follows (DIDs only;
  // follow_lists keeps its fetch time), feeds suggestions only, and is
  // deleted when they stop it. suggest_prefs: each viewer's answer (absent
  // = not asked yet; 'on' / 'off'); suggest_dismissed: each suggested person's
  // tile on their home, when it was first shown and when they opened it
  // (a tile is a one-shot announcement, gone once
  // pressed or 7 days after it was first shown). Nobody had opted in before this: every stored
  // Bluesky follow list goes, and with it the network rows only those lists
  // kept (the next prune would drop them anyway). Not the owner-tier list
  // (src/lib/tiers: friends-cache.json), which is not in this database.
  `
  DELETE FROM follows WHERE (via & 2) = 0;
  UPDATE follows SET via = 2;
  DELETE FROM follow_lists;
  CREATE TABLE bsky_follows (
    viewer TEXT NOT NULL,
    did TEXT NOT NULL,
    PRIMARY KEY (viewer, did)
  ) WITHOUT ROWID;
  CREATE INDEX bsky_follows_by_did ON bsky_follows (did);
  -- /activity shows followed people's public notes: the note of each kept
  -- log (plain text, capped; same retention as the row).
  ALTER TABLE network_logs ADD COLUMN note TEXT;
  CREATE TABLE suggest_prefs (
    viewer TEXT PRIMARY KEY,
    bluesky TEXT NOT NULL,
    answered_at INTEGER NOT NULL
  ) WITHOUT ROWID;
  CREATE TABLE suggest_dismissed (
    viewer TEXT NOT NULL,
    did TEXT NOT NULL,
    shown_at INTEGER NOT NULL,
    dismissed_at INTEGER,
    PRIMARY KEY (viewer, did)
  ) WITHOUT ROWID;
  DELETE FROM network_logs
    WHERE NOT EXISTS (SELECT 1 FROM follows f WHERE f.did = network_logs.did);
  UPDATE network_accounts SET catchup_state = 'idle', catchup_attempts = 0
    WHERE catchup_state != 'idle'
      AND NOT EXISTS (SELECT 1 FROM follows f WHERE f.did = network_accounts.did);
  `,
  // 12: Activity glyphs and kinds (src/lib/friends). network_logs.rewatch:
  // the log's rewatch flag (the rewatch glyph). network_events: followed
  // accounts' recent favorites (at.stim.tv.favorite) and public Watchlist
  // adds (at.stim.tv.listItem, tv_show_watchlist only), as identifiers and
  // dates only, under the same bounds as the logs (30 days, ≤ 30 per
  // account and kind, gone with the record or when nobody follows them).
  `
  ALTER TABLE network_logs ADD COLUMN rewatch INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE network_events (
    did TEXT NOT NULL,
    collection TEXT NOT NULL,
    rkey TEXT NOT NULL,
    kind TEXT NOT NULL,
    tmdb_id INTEGER NOT NULL,
    season INTEGER,
    episode INTEGER,
    created_ms INTEGER NOT NULL,
    indexed_at INTEGER NOT NULL,
    PRIMARY KEY (did, collection, rkey)
  ) WITHOUT ROWID;
  CREATE INDEX network_events_by_did_time ON network_events (did, created_ms DESC);
  CREATE INDEX network_events_by_time ON network_events (created_ms);
  `,
  // 13: favorites split by kind, and user-controlled order (December 2026;
  // src/lib/favorites.ts, src/lib/ordering.ts). favorites is rebuilt keyed
  // by (did, collection, rkey): seasons and episodes now have their own
  // collections (at.stim.tv.favoriteSeason / .favoriteEpisode), and while an
  // account's legacy records move, the old and the new record of one
  // subject can both exist (readers take the new one). kind: 'show' |
  // 'season' | 'episode' (from the key), so a profile's top shows is one
  // small range of favorites_by_kind however many episodes are favorited.
  // position (favorite SHOWS and list_items; seasons/episodes have no manual
  // order): the record's `position` order key when valid
  // (fractionalIndex.ts isOrderKey), else NULL; filled here from
  // the stored JSON. No re-read: the new collections didn't exist before
  // this release, so no account has records there to miss.
  `
  CREATE TABLE favorites_v13 (
    did TEXT NOT NULL,
    collection TEXT NOT NULL,
    rkey TEXT NOT NULL,
    kind TEXT NOT NULL,
    tmdb_id INTEGER NOT NULL,
    season INTEGER,
    episode INTEGER,
    title TEXT,
    poster_url TEXT,
    created_at TEXT NOT NULL,
    created_ms INTEGER NOT NULL,
    position TEXT,
    PRIMARY KEY (did, collection, rkey)
  ) WITHOUT ROWID;
  INSERT INTO favorites_v13 (did, collection, rkey, kind, tmdb_id, season, episode, title, poster_url,
      created_at, created_ms, position)
    SELECT f.did, 'at.stim.tv.favorite', f.rkey,
      CASE WHEN f.episode IS NOT NULL THEN 'episode' WHEN f.season IS NOT NULL THEN 'season' ELSE 'show' END,
      f.tmdb_id, f.season, f.episode, f.title, f.poster_url, f.created_at, f.created_ms,
      (SELECT json_extract(r.json, '$.position') FROM records r
        WHERE r.did = f.did AND r.collection = 'at.stim.tv.favorite' AND r.rkey = f.rkey)
    FROM favorites f;
  DROP TABLE favorites;
  ALTER TABLE favorites_v13 RENAME TO favorites;
  UPDATE favorites SET position = NULL WHERE position IS NOT NULL AND (
    kind != 'show' OR typeof(position) != 'text' OR length(position) < 1 OR length(position) > 64
    OR position GLOB '*[^0-9A-Za-z]*');
  CREATE INDEX favorites_by_kind ON favorites (did, kind, position, created_ms DESC);
  CREATE INDEX favorites_by_rkey ON favorites (did, rkey);
  ALTER TABLE list_items ADD COLUMN position TEXT;
  UPDATE list_items SET position = (
    SELECT json_extract(r.json, '$.position') FROM records r
    WHERE r.did = list_items.did AND r.collection = list_items.collection AND r.rkey = list_items.rkey)
    WHERE collection = 'at.stim.tv.listItem';
  UPDATE list_items SET position = NULL WHERE position IS NOT NULL AND (
    typeof(position) != 'text' OR length(position) < 1 OR length(position) > 64
    OR position GLOB '*[^0-9A-Za-z]*');
  CREATE INDEX list_items_by_position ON list_items (did, list_uri, position);
  `,
  // 14: likes on notes and in-app notifications (./socialStore.ts):
  // note_likes (DIDs, keys and times; no text, whatever the visibility),
  // notifications (+ notifications_seen) for accounts signed in here.
  SOCIAL_MIGRATION,
];

/**
 * Accounts whose public logs the network index keeps (`col` names the DID
 * column): those some viewer here follows on tvlog (the `follows` table, the
 * Activity row's set). Suggestions ("people you know") show no activity, so
 * they add nothing here.
 */
/**
 * A favorites row (alias f) that isn't a legacy record whose moved copy is
 * already indexed (mid-migration both exist; the new one is shown).
 */
const NOT_SUPERSEDED = `NOT (f.collection = 'at.stim.tv.favorite' AND f.kind != 'show' AND EXISTS (
  SELECT 1 FROM favorites n WHERE n.did = f.did AND n.rkey = f.rkey AND n.collection != 'at.stim.tv.favorite'))`;

/** account_migrations name holding each account's Discover dismissals (see discoverDismissed). */
export const DISCOVER_DISMISSED = "discover.dismissed";
const DISCOVER_DISMISSED_MAX = 500;

const TRACKED = (col: string) => `EXISTS (SELECT 1 FROM follows f WHERE f.did = ${col})`;

export const SCHEMA_VERSION = MIGRATIONS.length;

// ---------------------------------------------------------------------------

type SqliteModule = typeof import("node:sqlite");

function loadSqlite(): SqliteModule {
  const mod = process.getBuiltinModule?.("node:sqlite") as SqliteModule | undefined;
  if (!mod?.DatabaseSync) {
    throw new Error(`node:sqlite is not available in Node ${process.version}`);
  }
  return mod;
}

// CIDs from the SDK serialize as {"/": "..."}; listRecords/Jetstream JSON uses
// {"$link": "..."}. Store one form so raw JSON is comparable across sources.
function toJson(value: unknown): string {
  return JSON.stringify(value, (_k, v) => {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const keys = Object.keys(v);
      if (keys.length === 1 && keys[0] === "/" && typeof v["/"] === "string") {
        return { $link: v["/"] };
      }
    }
    return v;
  });
}

export type Store = ReturnType<typeof openStore>;

/**
 * Opens (creating 0600 if needed) and migrates the database at `file`.
 * Throws on any failure; the caller decides to run without an appview.
 */
export function openStore(file: string) {
  const { DatabaseSync } = loadSqlite();
  if (file !== ":memory:") {
    // Create the file ourselves so it is 0600 from the first byte; SQLite
    // creates the -wal/-shm files with the database file's permissions.
    const fd = fs.openSync(file, "a", 0o600);
    fs.closeSync(fd);
    fs.chmodSync(file, 0o600);
  }
  const db: DatabaseSync = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA synchronous = NORMAL");
  // The app is the only writer, on one connection, so a lock can only come
  // from outside (e.g. a sqlite3 shell). Calls are synchronous and block the
  // event loop while they wait: give up fast and let the caller log it.
  db.exec("PRAGMA busy_timeout = 250");
  db.exec("PRAGMA foreign_keys = OFF");
  migrate(db);
  return makeStore(db, file);
}

function userVersion(db: DatabaseSync): number {
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number };
  return row.user_version;
}

function migrate(db: DatabaseSync): void {
  let v = userVersion(db);
  if (v > MIGRATIONS.length) {
    throw new Error(`appview schema v${v} is newer than this build (v${MIGRATIONS.length})`);
  }
  while (v < MIGRATIONS.length) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(MIGRATIONS[v]);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    v++;
  }
}

function makeStore(db: DatabaseSync, file: string) {
  const cache = new Map<string, StatementSync>();
  const q = (sql: string): StatementSync => {
    let s = cache.get(sql);
    if (!s) {
      s = db.prepare(sql);
      cache.set(sql, s);
    }
    return s;
  };

  // `q` under another name, for methods whose parameter is called q.
  const q_ = q;

  // Per account, a counter bumped by every record write in this process
  // (live, backfill, purge), so in-process caches over an account's rows
  // (src/lib/historySearch.ts) can tell they are stale without a query.
  // Not persisted: a new process starts every account at 0 with empty caches.
  const generations = new Map<string, number>();
  const bump = (did: string) => generations.set(did, (generations.get(did) ?? 0) + 1);

  const bskyOn = (viewer: string) =>
    q("SELECT 1 FROM suggest_prefs WHERE viewer = ? AND bluesky = 'on'").get(viewer) !== undefined;

  let depth = 0;
  function tx<T>(fn: () => T): T {
    if (depth > 0) return fn();
    const started = performance.now();
    db.exec("BEGIN IMMEDIATE");
    depth++;
    try {
      const out = fn();
      db.exec("COMMIT");
      count("appview.writeTx");
      return out;
    } catch (err) {
      db.exec("ROLLBACK");
      count("appview.writeTxFailed");
      throw err;
    } finally {
      depth--;
      addMsSince("appview.writeTxMs", started);
    }
  }

  // --- derived rows --------------------------------------------------------

  function readDiscoverDismissed(did: string): number[] {
    const r = q("SELECT detail FROM account_migrations WHERE did = ? AND name = ?").get(did, DISCOVER_DISMISSED) as
      | { detail: string | null }
      | undefined;
    if (!r?.detail) return [];
    try {
      const v = JSON.parse(r.detail) as unknown;
      return Array.isArray(v) ? v.filter((n): n is number => Number.isInteger(n) && n > 0) : [];
    } catch {
      return [];
    }
  }

  function deleteDerived(did: string, collection: string, rkey: string): void {
    if (collection === WATCH) {
      q("DELETE FROM watches WHERE did = ? AND rkey = ?").run(did, rkey);
      q("DELETE FROM watch_tags WHERE did = ? AND rkey = ?").run(did, rkey);
    } else if (collection === LIST_ITEM || collection === WATCHLIST_ITEM) {
      q("DELETE FROM list_items WHERE did = ? AND collection = ? AND rkey = ?").run(
        did,
        collection,
        rkey,
      );
      if (collection === LIST_ITEM) {
        q("DELETE FROM list_item_episodes WHERE did = ? AND rkey = ?").run(did, rkey);
      }
    } else if (collection === LIST) {
      q("DELETE FROM lists WHERE did = ? AND rkey = ?").run(did, rkey);
    } else if (isFavoriteCollection(collection)) {
      q("DELETE FROM favorites WHERE did = ? AND collection = ? AND rkey = ?").run(did, collection, rkey);
    } else if (collection === FOLLOW) {
      q("DELETE FROM tv_follows WHERE did = ? AND rkey = ?").run(did, rkey);
    } else if (collection === SETTINGS) {
      if (rkey === SETTINGS_KEY) setTvName(did, null, Date.now());
    }
  }

  /**
   * The account's tvlog name in its directory row (created empty when there
   * is none yet: fetched_at 0, so its Bluesky profile is fetched soon).
   */
  function setTvName(did: string, name: string | null, now: number): void {
    q(
      `INSERT INTO network_profiles (did, fetched_at, tv_display_name, tv_name_lc, tv_checked_at)
       VALUES (?, 0, ?, ?, ?)
       ON CONFLICT (did) DO UPDATE SET tv_display_name = excluded.tv_display_name,
         tv_name_lc = excluded.tv_name_lc, tv_checked_at = excluded.tv_checked_at`,
    ).run(did, name, name ? searchFold(name) : null, now);
  }

  function insertWatch(did: string, w: WatchRow): void {
    q(
      `INSERT INTO watches (did, rkey, tmdb_id, media_type, season, episode,
         watched_at, watched_ms, watched_precision, rewatch, tags, note, has_note,
         subject_uri, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      did,
      w.rkey,
      w.tmdbId,
      w.mediaType,
      w.season,
      w.episode,
      w.watchedAt,
      w.watchedMs,
      w.watchedAtPrecision,
      w.rewatch ? 1 : 0,
      JSON.stringify(w.tags),
      w.note,
      w.note ? 1 : 0,
      w.subjectUri,
      w.createdAt,
    );
    const tagStmt = q("INSERT OR IGNORE INTO watch_tags (did, rkey, tag) VALUES (?, ?, ?)");
    for (const t of w.tags) tagStmt.run(did, w.rkey, t);
  }

  function insertListItem(did: string, collection: string, r: ListItemRow): void {
    q(
      `INSERT INTO list_items (did, collection, rkey, kind, list_type, list_uri,
         creative_work_type, tmdb_id, imdb_id, title, poster_url, release_date,
         added_at, added_ms, episode_count, position)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      did,
      collection,
      r.rkey,
      r.kind,
      r.listType,
      r.listUri,
      r.creativeWorkType,
      r.tmdbId,
      r.imdbId,
      r.title,
      r.posterUrl,
      r.releaseDate,
      r.addedAt,
      r.addedMs,
      r.episodes.length,
      r.position,
    );
    const ep = q(
      `INSERT OR IGNORE INTO list_item_episodes (did, rkey, season, episode, episode_tmdb_id)
       VALUES (?, ?, ?, ?, ?)`,
    );
    for (const e of r.episodes) ep.run(did, r.rkey, e.season, e.episode, e.tmdbId);
  }

  function insertDerived(did: string, collection: string, rkey: string, value: unknown): void {
    if (collection === WATCH) {
      const w = deriveWatch(rkey, value);
      if (w) insertWatch(did, w);
    } else if (collection === LIST_ITEM) {
      const r = deriveListItem(rkey, value);
      if (r) insertListItem(did, collection, r);
    } else if (collection === WATCHLIST_ITEM) {
      const r = deriveWatchlistItem(rkey, value);
      if (r) insertListItem(did, collection, r);
    } else if (isFavoriteCollection(collection)) {
      const f = deriveFavorite(rkey, value, collection);
      if (f) {
        q(
          `INSERT INTO favorites (did, rkey, tmdb_id, season, episode, title, poster_url,
             created_at, created_ms, position, kind, collection)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          did,
          f.rkey,
          f.tmdbId,
          f.season,
          f.episode,
          f.title,
          f.posterUrl,
          f.createdAt,
          f.createdMs,
          f.position,
          favoriteKind(f),
          collection,
        );
      }
    } else if (collection === FOLLOW) {
      const f = deriveFollow(rkey, value);
      if (f && f.subject !== did) {
        q("INSERT INTO tv_follows (did, rkey, subject, created_ms) VALUES (?, ?, ?, ?)").run(
          did,
          f.rkey,
          f.subject,
          f.createdMs,
        );
      }
    } else if (collection === SETTINGS) {
      const name = deriveSettingsName(rkey, value);
      if (name !== undefined) setTvName(did, name, Date.now());
    } else if (collection === LIST) {
      const l = deriveList(rkey, value);
      if (l) {
        q(
          "INSERT INTO lists (did, rkey, list_type, name, created_at) VALUES (?, ?, ?, ?, ?)",
        ).run(did, l.rkey, l.listType, l.name, l.createdAt);
      }
    }
  }

  // --- record writes -------------------------------------------------------

  function upsertRecordRaw(
    did: string,
    collection: string,
    rkey: string,
    cid: string,
    source: Source,
    json: string,
    value: unknown,
  ): ApplyResult {
    const prev = q(
      "SELECT cid, source FROM records WHERE did = ? AND collection = ? AND rkey = ?",
    ).get(did, collection, rkey) as { cid: string; source: string } | undefined;
    if (prev && prev.cid === cid && prev.source === source) return "unchanged";
    bump(did);
    q(
      `INSERT INTO records (did, collection, rkey, cid, source, json, indexed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (did, collection, rkey) DO UPDATE SET
         cid = excluded.cid, source = excluded.source, json = excluded.json,
         indexed_at = excluded.indexed_at`,
    ).run(did, collection, rkey, cid, source, json, Date.now());
    deleteDerived(did, collection, rkey);
    insertDerived(did, collection, rkey, value);
    return prev ? "updated" : "inserted";
  }

  function deleteRecordRaw(did: string, collection: string, rkey: string): boolean {
    const res = q("DELETE FROM records WHERE did = ? AND collection = ? AND rkey = ?").run(
      did,
      collection,
      rkey,
    );
    deleteDerived(did, collection, rkey);
    if (Number(res.changes) > 0) bump(did);
    return Number(res.changes) > 0;
  }

  return {
    file,

    // Likes on notes and notifications (schema v13).
    ...socialStore(q, tx),

    schemaVersion(): number {
      return userVersion(db);
    },

    sqliteVersion(): string {
      return (db.prepare("SELECT sqlite_version() AS v").get() as { v: string }).v;
    },

    close(): void {
      db.close();
    },

    // --- accounts ----------------------------------------------------------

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
      const r = q("SELECT * FROM accounts WHERE did = ?").get(did) as
        | Record<string, unknown>
        | undefined;
      return r ? toAccount(r) : null;
    },

    listAccounts(): AccountRow[] {
      return (q("SELECT * FROM accounts ORDER BY did").all() as Record<string, unknown>[]).map(
        toAccount,
      );
    },

    countAccounts(): number {
      return countOf(q("SELECT COUNT(*) AS n FROM accounts").get());
    },

    /** Row counts of the main tables, for the resource metrics (src/lib/metrics). */
    tableCounts(): Record<"accounts" | "records" | "watches" | "listItems" | "lists" | "privateNotes" | "favorites" | "follows", number> {
      const n = (sql: string) => countOf(q(sql).get());
      return {
        accounts: n("SELECT COUNT(*) AS n FROM accounts"),
        records: n("SELECT COUNT(*) AS n FROM records"),
        watches: n("SELECT COUNT(*) AS n FROM watches"),
        listItems: n("SELECT COUNT(*) AS n FROM list_items"),
        lists: n("SELECT COUNT(*) AS n FROM lists"),
        privateNotes: n("SELECT COUNT(*) AS n FROM private_notes"),
        favorites: n("SELECT COUNT(*) AS n FROM favorites"),
        follows: n("SELECT COUNT(*) AS n FROM tv_follows"),
      };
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

    // --- live writes (Jetstream, write-through) ----------------------------

    applyUpsert(
      did: string,
      collection: string,
      rkey: string,
      cid: string,
      source: Source,
      value: unknown,
    ): ApplyResult {
      return tx(() => upsertRecordRaw(did, collection, rkey, cid, source, toJson(value), value));
    },

    applyDelete(did: string, collection: string, rkey: string): boolean {
      return tx(() => deleteRecordRaw(did, collection, rkey));
    },

    // --- backfill staging --------------------------------------------------

    clearStage(did: string): void {
      q("DELETE FROM backfill_stage WHERE did = ?").run(did);
    },

    stagePage(did: string, rows: StagedRecord[]): void {
      tx(() => {
        const s = q(
          `INSERT OR REPLACE INTO backfill_stage (did, collection, rkey, cid, source, json)
           VALUES (?, ?, ?, ?, ?, ?)`,
        );
        for (const r of rows) s.run(did, r.collection, r.rkey, r.cid, r.source, toJson(r.value));
      });
    },

    /**
     * Replaces the account's rows for `collections` with what was staged, in
     * one transaction: staged records are upserted (re-derived only when the
     * cid changed), indexed records that weren't staged are deleted. Keys in
     * `skip` (touched by a live write while the backfill ran) are left as
     * the live write put them.
     */
    commitStage(
      did: string,
      collections: string[],
      skip: Set<string>,
      stats: { pages: number; ms: number; at: number },
    ): { inserted: number; updated: number; unchanged: number; deleted: number } {
      return tx(() => {
        const out = { inserted: 0, updated: 0, unchanged: 0, deleted: 0 };
        const staged = q(
          "SELECT collection, rkey, cid, source, json FROM backfill_stage WHERE did = ?",
        ).all(did) as { collection: string; rkey: string; cid: string; source: Source; json: string }[];
        const keep = new Set<string>();
        for (const r of staged) {
          const key = `${r.collection}/${r.rkey}`;
          keep.add(key);
          if (skip.has(key)) continue;
          const res = upsertRecordRaw(did, r.collection, r.rkey, r.cid, r.source, r.json, JSON.parse(r.json));
          out[res === "skipped" ? "unchanged" : res]++;
        }
        for (const c of collections) {
          const existing = q("SELECT rkey FROM records WHERE did = ? AND collection = ?").all(
            did,
            c,
          ) as { rkey: string }[];
          for (const { rkey } of existing) {
            const key = `${c}/${rkey}`;
            if (keep.has(key) || skip.has(key)) continue;
            deleteRecordRaw(did, c, rkey);
            out.deleted++;
          }
        }
        q("DELETE FROM backfill_stage WHERE did = ?").run(did);
        if (FAVORITE_COLLECTIONS.every((c) => collections.includes(c))) {
          q("UPDATE accounts SET favorites_indexed_at = ? WHERE did = ?").run(stats.at, did);
        }
        if (collections.includes(FOLLOW)) {
          q("UPDATE accounts SET follows_indexed_at = ? WHERE did = ?").run(stats.at, did);
        }
        if (collections.includes(SETTINGS)) {
          // No settings record at all: no tvlog name (whatever was read before).
          const has = q("SELECT 1 FROM records WHERE did = ? AND collection = ? LIMIT 1").get(did, SETTINGS);
          if (!has) q("UPDATE network_profiles SET tv_display_name = NULL, tv_name_lc = NULL, tv_checked_at = ? WHERE did = ?").run(stats.at, did);
          q("UPDATE accounts SET settings_indexed_at = ? WHERE did = ?").run(stats.at, did);
        }
        q(
          `UPDATE accounts SET backfill_state = 'complete', backfill_completed_at = ?,
             last_reconcile_at = ?, backfill_error = NULL, backfill_pages = ?, backfill_ms = ?
           WHERE did = ?`,
        ).run(stats.at, stats.at, stats.pages, stats.ms, did);
        return out;
      });
    },

    // --- one-time account migrations ---------------------------------------

    migrationCompletedAt(did: string, name: string): number | null {
      const r = q("SELECT completed_at FROM account_migrations WHERE did = ? AND name = ?").get(
        did,
        name,
      ) as { completed_at: number } | undefined;
      return r?.completed_at ?? null;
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

    // --- private notes (owner-only; see migration 3) -----------------------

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

    // --- friends-only notes (metadata only; migration 9) -------------------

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

    /** The rkeys of `did`'s own friends-only notes (metadata only; /profile/notes). */
    friendNoteKeys(did: string): string[] {
      return (q("SELECT rkey FROM friend_notes WHERE did = ?").all(did) as { rkey: string }[]).map((r) => r.rkey);
    },

    /** Whether the index holds `did`'s diary log `rkey` (a friends note is shown only while its log exists). */
    hasWatch(did: string, rkey: string): boolean {
      return q("SELECT 1 FROM watches WHERE did = ? AND rkey = ? LIMIT 1").get(did, rkey) !== undefined;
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

    // --- diagnostics -------------------------------------------------------

    recordCounts(did: string): Record<string, number> {
      const rows = q(
        "SELECT collection, COUNT(*) AS n FROM records WHERE did = ? GROUP BY collection",
      ).all(did) as { collection: string; n: number }[];
      return Object.fromEntries(rows.map((r) => [r.collection, r.n]));
    },

    derivedCounts(did: string): { watches: number; tvEpisodeWatches: number; notes: number; listItems: number; lists: number } {
      const one = (sql: string) => countOf(q(sql).get(did));
      return {
        watches: one("SELECT COUNT(*) AS n FROM watches WHERE did = ?"),
        tvEpisodeWatches: one(
          `SELECT COUNT(*) AS n FROM watches WHERE did = ? AND media_type = 'tv'
             AND season IS NOT NULL AND episode IS NOT NULL AND tmdb_id != ''`,
        ),
        notes: one("SELECT COUNT(*) AS n FROM watches WHERE did = ? AND has_note = 1"),
        listItems: one("SELECT COUNT(*) AS n FROM list_items WHERE did = ?"),
        lists: one("SELECT COUNT(*) AS n FROM lists WHERE did = ?"),
      };
    },

    /** rkey + cid of every indexed record in one collection, rkey-sorted. */
    recordKeys(did: string, collection: string): { rkey: string; cid: string }[] {
      return q(
        "SELECT rkey, cid FROM records WHERE did = ? AND collection = ? ORDER BY rkey",
      ).all(did, collection) as { rkey: string; cid: string }[];
    },

    /** The rkeys the in-memory watch index would hold (TV episode watches). */
    tvEpisodeWatchRkeys(did: string): string[] {
      return (
        q(
          `SELECT rkey FROM watches WHERE did = ? AND media_type = 'tv'
             AND season IS NOT NULL AND episode IS NOT NULL AND tmdb_id != ''
           ORDER BY rkey`,
        ).all(did) as { rkey: string }[]
      ).map((r) => r.rkey);
    },

    fileBytes(): number {
      let n = 0;
      for (const f of [file, `${file}-wal`]) {
        try {
          n += fs.statSync(f).size;
        } catch {
          // absent
        }
      }
      return n;
    },

    // --- favorites -----------------------------------------------------------

    /**
     * The account's favorites in display order (src/lib/favorites.ts byOrder:
     * positioned first by position, then newest first), optionally of one
     * kind and/or only the first `limit` (favorites_by_kind).
     */
    favorites(did: string, opts: { kind?: FavoriteKind; limit?: number } = {}): Favorite[] {
      const where = opts.kind ? "f.did = ? AND f.kind = ?" : "f.did = ?";
      const args: (string | number)[] = opts.kind ? [did, opts.kind] : [did];
      const limit = opts.limit === undefined || !Number.isFinite(opts.limit) ? -1 : Math.max(0, Math.trunc(opts.limit));
      const rows = q(
        `SELECT f.collection, f.rkey, f.tmdb_id, f.season, f.episode, f.title, f.poster_url, f.created_at,
           f.created_ms, f.position
         FROM favorites f WHERE ${where} AND ${NOT_SUPERSEDED}
         ORDER BY f.position IS NULL, f.position, f.created_ms DESC, f.rkey LIMIT ?`,
      ).all(...args, limit) as Record<string, unknown>[];
      return rows.map((r) => ({
        collection: r.collection as string,
        rkey: r.rkey as string,
        tmdbId: Number(r.tmdb_id),
        season: (r.season as number | null) ?? null,
        episode: (r.episode as number | null) ?? null,
        title: (r.title as string | null) ?? null,
        posterUrl: (r.poster_url as string | null) ?? null,
        createdAt: r.created_at as string,
        createdMs: Number(r.created_ms),
        position: (r.position as string | null) ?? null,
      }));
    },

    /** How many favorites of each kind the account has. */
    favoriteCounts(did: string): Record<FavoriteKind, number> {
      const out: Record<FavoriteKind, number> = { show: 0, season: 0, episode: 0 };
      for (const r of q(`SELECT f.kind, COUNT(*) AS n FROM favorites f WHERE f.did = ? AND ${NOT_SUPERSEDED} GROUP BY f.kind`).all(did) as {
        kind: string;
        n: number;
      }[]) {
        if (r.kind === "show" || r.kind === "season" || r.kind === "episode") out[r.kind] = Number(r.n);
      }
      return out;
    },

    /** Whether the account has legacy season/episode favorites in at.stim.tv.favorite (not yet moved). */
    hasLegacyFavorites(did: string): boolean {
      return !!q("SELECT 1 FROM favorites WHERE did = ? AND collection = 'at.stim.tv.favorite' AND kind != 'show' LIMIT 1").get(did);
    },

    /** One stored record's value and CID, or null (the order routes rewrite records from it). */
    recordValue(did: string, collection: string, rkey: string): { cid: string; value: Record<string, unknown> } | null {
      const r = q("SELECT cid, json FROM records WHERE did = ? AND collection = ? AND rkey = ?").get(did, collection, rkey) as
        | { cid: string; json: string }
        | undefined;
      if (!r) return null;
      try {
        const value = JSON.parse(r.json) as unknown;
        return value && typeof value === "object" && !Array.isArray(value) ? { cid: r.cid, value: value as Record<string, unknown> } : null;
      } catch {
        return null;
      }
    },

    // --- read API (not yet used by pages) ----------------------------------

    /**
     * One page of the diary in true watched order (newest first), keyset-
     * paginated on (watched_ms, rkey) so a page boundary never skips or
     * repeats a row. Pass the returned cursor back for the next page.
     */
    watchesPage(did: string, opts: { limit: number; cursor?: string | null }): {
      watches: WatchRow[];
      cursor: string | null;
    } {
      const limit = Math.min(Math.max(Math.trunc(opts.limit) || 1, 1), 500);
      const c = decodeCursor(opts.cursor);
      const rows = (
        c
          ? q(
              `SELECT * FROM watches WHERE did = ? AND (watched_ms, rkey) < (?, ?)
               ORDER BY watched_ms DESC, rkey DESC LIMIT ?`,
            ).all(did, c.ms, c.rkey, limit + 1)
          : q(
              `SELECT * FROM watches WHERE did = ?
               ORDER BY watched_ms DESC, rkey DESC LIMIT ?`,
            ).all(did, limit + 1)
      ) as Record<string, unknown>[];
      const page = rows.slice(0, limit).map(toWatch);
      const last = page[page.length - 1];
      return {
        watches: page,
        cursor: rows.length > limit && last ? `${last.watchedMs}:${last.rkey}` : null,
      };
    },

    /** All of one show's watches, in episode order then watched order. */
    showWatches(did: string, tmdbId: number | string): WatchRow[] {
      return (
        q(
          `SELECT * FROM watches WHERE did = ? AND tmdb_id = ?
           ORDER BY season, episode, watched_ms, rkey`,
        ).all(did, String(tmdbId)) as Record<string, unknown>[]
      ).map(toWatch);
    },

    /** Per-show totals and per-season first/last watch for one show. */
    showAggregate(did: string, tmdbId: number | string): ShowAggregate | null {
      const id = String(tmdbId);
      const total = q(
        `SELECT COUNT(*) AS plays,
           COUNT(DISTINCT CASE WHEN season IS NOT NULL AND episode IS NOT NULL
             THEN season || '-' || episode END) AS episodes,
           MIN(NULLIF(watched_ms, 0)) AS first_ms, MAX(watched_ms) AS last_ms
         FROM watches WHERE did = ? AND tmdb_id = ?`,
      ).get(did, id) as { plays: number; episodes: number; first_ms: number | null; last_ms: number | null };
      if (!total.plays) return null;
      const seasons = q(
        `SELECT season, COUNT(*) AS plays, COUNT(DISTINCT episode) AS episodes,
           MIN(NULLIF(watched_ms, 0)) AS first_ms, MAX(watched_ms) AS last_ms
         FROM watches WHERE did = ? AND tmdb_id = ? AND season IS NOT NULL AND episode IS NOT NULL
         GROUP BY season ORDER BY season`,
      ).all(did, id) as { season: number; plays: number; episodes: number; first_ms: number | null; last_ms: number | null }[];
      return {
        tmdbId: id,
        plays: total.plays,
        distinctEpisodes: total.episodes,
        firstWatchedMs: total.first_ms,
        lastWatchedMs: total.last_ms || null,
        seasons: seasons.map((s) => ({
          season: s.season,
          plays: s.plays,
          distinctEpisodes: s.episodes,
          firstWatchedMs: s.first_ms,
          lastWatchedMs: s.last_ms || null,
        })),
      };
    },

    /** Every show the account has watched, most recently watched first. */
    showsByLastWatched(did: string, opts: { limit: number; offset?: number }): ShowSummary[] {
      return (
        q(
          `SELECT tmdb_id, media_type, COUNT(*) AS plays,
             COUNT(DISTINCT CASE WHEN season IS NOT NULL AND episode IS NOT NULL
               THEN season || '-' || episode END) AS episodes,
             MIN(NULLIF(watched_ms, 0)) AS first_ms, MAX(watched_ms) AS last_ms
           FROM watches WHERE did = ? AND tmdb_id != ''
           GROUP BY tmdb_id, media_type
           ORDER BY last_ms DESC, tmdb_id LIMIT ? OFFSET ?`,
        ).all(did, opts.limit, opts.offset ?? 0) as {
          tmdb_id: string;
          media_type: string;
          plays: number;
          episodes: number;
          first_ms: number | null;
          last_ms: number;
        }[]
      ).map((r) => ({
        tmdbId: r.tmdb_id,
        mediaType: r.media_type,
        plays: r.plays,
        distinctEpisodes: r.episodes,
        firstWatchedMs: r.first_ms,
        lastWatchedMs: r.last_ms || null,
      }));
    },

    /**
     * The home Watching grid's ranking input: each TV show's newest DATED
     * watch at or after `sinceMs`, newest first, ties by id. Undated watches
     * (watched_ms 0) never qualify, nor do coarse ones (a record whose
     * watched_precision is "month" or "year"; an unknown value is NULL there,
     * i.e. exact, as watchDate.ts reads it). A range scan of watches_by_time over the window, so
     * the cost follows recent activity, not the size of the history.
     */
    /**
     * Every TV show the account has logged (any watch, dated or not) or has
     * on any list, as tmdbIds — what the home's Discover row leaves out. Two
     * index-only scans (watches_by_show, list_items_by_show).
     */
    /**
     * For the home's empty Next up line: whether the account has any TV log,
     * and any TV show on its watchlist (the TV Watchlist shelf, or its own
     * entries in a shared one). Index-only lookups, LIMIT 1 each.
     */
    homeFlags(did: string): { hasLogs: boolean; hasWatchlist: boolean } {
      const hasLogs = !!q(
        `SELECT 1 FROM watches WHERE did = ? AND media_type = 'tv' AND tmdb_id != '' LIMIT 1`,
      ).get(did);
      const hasWatchlist = !!q(
        `SELECT 1 FROM list_items
           WHERE did = ? AND list_type IN ('tv_show_watchlist', 'shared_watchlist')
             AND creative_work_type = 'tv_show' LIMIT 1`,
      ).get(did);
      return { hasLogs, hasWatchlist };
    },

    knownTvIds(did: string): string[] {
      return (
        q(
          `SELECT DISTINCT tmdb_id FROM watches
             WHERE did = ? AND media_type = 'tv' AND tmdb_id != ''
           UNION
           SELECT DISTINCT tmdb_id FROM list_items
             WHERE did = ? AND creative_work_type = 'tv_show' AND tmdb_id != ''`,
        ).all(did, did) as { tmdb_id: string }[]
      ).map((r) => r.tmdb_id);
    },

    // --- the home's Discover row (src/lib/discoverServer.ts) ------------------

    /**
     * What the Discover row needs from one viewer's own index, in one read:
     * the TV shows they logged, have on a watchlist, or on any other list
     * (shelves and custom lists); their `recentLimit` most recently watched
     * shows with the distinct episodes logged per season (diary plus the
     * listItem's watched episodes); and their favorite shows (manual order).
     * Index scans only (watches_by_show, list_items_by_show, favorites_by_kind).
     */
    discoverViewer(
      did: string,
      recentLimit: number,
    ): {
      logged: number[];
      watchlist: number[];
      listed: number[];
      recent: { tmdbId: number; lastMs: number; watched: Map<number, number> }[];
      favorites: { tmdbId: number; title: string | null }[];
    } {
      const ids = (rows: { tmdb_id: string | number }[]) =>
        rows.map((r) => Number(r.tmdb_id)).filter((n) => Number.isInteger(n) && n > 0);
      const logged = ids(
        q(`SELECT DISTINCT tmdb_id FROM watches WHERE did = ? AND media_type = 'tv' AND tmdb_id != ''`).all(did) as {
          tmdb_id: string;
        }[],
      );
      const items = q(
        `SELECT DISTINCT tmdb_id, list_type IN ('tv_show_watchlist', 'shared_watchlist') AS wl FROM list_items
           WHERE did = ? AND creative_work_type = 'tv_show' AND tmdb_id != ''`,
      ).all(did) as { tmdb_id: string; wl: number }[];
      const recentRows = q(
        `SELECT tmdb_id, MAX(watched_ms) AS last_ms FROM watches
           WHERE did = ? AND media_type = 'tv' AND tmdb_id != ''
           GROUP BY tmdb_id ORDER BY last_ms DESC, tmdb_id LIMIT ?`,
      ).all(did, recentLimit) as { tmdb_id: string; last_ms: number }[];
      const recentIds = JSON.stringify(recentRows.map((r) => r.tmdb_id));
      const perSeason = q(
        `SELECT tmdb_id, season, COUNT(*) AS n FROM (
           SELECT tmdb_id, season, episode FROM watches
             WHERE did = ?1 AND media_type = 'tv' AND season IS NOT NULL AND episode IS NOT NULL
               AND tmdb_id IN (SELECT value FROM json_each(?2))
           UNION
           SELECT li.tmdb_id, e.season, e.episode FROM list_items li
             JOIN list_item_episodes e ON e.did = li.did AND e.rkey = li.rkey
             WHERE li.did = ?1 AND li.tmdb_id IN (SELECT value FROM json_each(?2)))
         GROUP BY tmdb_id, season`,
      ).all(did, recentIds) as { tmdb_id: string; season: number; n: number }[];
      const watched = new Map<string, Map<number, number>>();
      for (const r of perSeason) {
        let m = watched.get(r.tmdb_id);
        if (!m) watched.set(r.tmdb_id, (m = new Map()));
        m.set(r.season, r.n);
      }
      const favorites = (
        q(
          `SELECT f.tmdb_id, f.title FROM favorites f
             WHERE f.did = ? AND f.kind = 'show' AND ${NOT_SUPERSEDED}
             ORDER BY f.position IS NULL, f.position, f.created_ms DESC LIMIT 30`,
        ).all(did) as { tmdb_id: number; title: string | null }[]
      ).map((r) => ({ tmdbId: Number(r.tmdb_id), title: r.title }));
      return {
        logged,
        watchlist: ids(items.filter((r) => r.wl)),
        listed: ids(items.filter((r) => !r.wl)),
        recent: recentRows
          .map((r) => ({ tmdbId: Number(r.tmdb_id), lastMs: r.last_ms, watched: watched.get(r.tmdb_id) ?? new Map() }))
          .filter((r) => Number.isInteger(r.tmdbId) && r.tmdbId > 0),
        favorites: favorites.filter((f) => Number.isInteger(f.tmdbId) && f.tmdbId > 0),
      };
    },

    /**
     * A cheap stamp of the viewer's own data the Discover row depends on
     * (logs, list items, favorites, dismissals): the row's cache is
     * recomputed when it changes, whichever client wrote. Counts and
     * maxima over index-only ranges.
     */
    discoverFingerprint(did: string): string {
      const r = q(
        `SELECT
           (SELECT COUNT(*) FROM watches WHERE did = ?1) AS w,
           (SELECT COALESCE(MAX(watched_ms), 0) FROM watches WHERE did = ?1) AS wm,
           (SELECT COUNT(*) FROM list_items WHERE did = ?1) AS l,
           (SELECT COALESCE(MAX(added_ms), 0) FROM list_items WHERE did = ?1) AS lm,
           (SELECT COUNT(*) FROM favorites WHERE did = ?1) AS f,
           (SELECT completed_at FROM account_migrations WHERE did = ?1 AND name = '${DISCOVER_DISMISSED}') AS d`,
      ).get(did) as { w: number; wm: number; l: number; lm: number; f: number; d: number | null };
      return `${r.w}.${r.wm}.${r.l}.${r.lm}.${r.f}.${r.d ?? 0}`;
    },

    /**
     * Shows accounts `viewer` follows on tvlog logged (network_logs) or
     * favorited (network_events, kind favorite) since `sinceMs`: one row per
     * show and person, with that person's latest time. Local SQL only.
     */
    friendShowRows(viewer: string, sinceMs: number, limit: number): { tmdbId: number; did: string; atMs: number }[] {
      return (
        q(
          `SELECT tmdb_id, did, MAX(at) AS at FROM (
             SELECT l.tmdb_id, l.did, l.created_ms AS at
               FROM follows f CROSS JOIN network_logs l ON l.did = f.did
               WHERE f.viewer = ?1 AND f.did != ?1 AND l.created_ms >= ?2
             UNION ALL
             SELECT e.tmdb_id, e.did, e.created_ms AS at
               FROM follows f CROSS JOIN network_events e ON e.did = f.did
               WHERE f.viewer = ?1 AND f.did != ?1 AND e.created_ms >= ?2 AND e.kind = 'favorite')
           GROUP BY tmdb_id, did ORDER BY at DESC LIMIT ?3`,
        ).all(viewer, sinceMs, limit) as { tmdb_id: number; did: string; at: number }[]
      ).map((r) => ({ tmdbId: Number(r.tmdb_id), did: r.did, atMs: r.at }));
    },

    /**
     * Shows the viewer hid from their Discover row (newest first). Kept as
     * one JSON list per account in account_migrations (name
     * DISCOVER_DISMISSED, detail = the ids, completed_at = last change):
     * an existing per-account key/value row, so no schema step. Local to
     * this server, never in a record.
     */
    discoverDismissed(did: string): number[] {
      return readDiscoverDismissed(did);
    },

    /** Hides a show from the viewer's Discover row for good (at most DISCOVER_DISMISSED_MAX kept). */
    dismissDiscover(did: string, tmdbId: number, now: number): void {
      tx(() => {
        const ids = readDiscoverDismissed(did).filter((n) => n !== tmdbId);
        ids.unshift(tmdbId);
        q(
          `INSERT INTO account_migrations (did, name, completed_at, detail) VALUES (?, ?, ?, ?)
           ON CONFLICT (did, name) DO UPDATE SET completed_at = excluded.completed_at, detail = excluded.detail`,
        ).run(did, DISCOVER_DISMISSED, now, JSON.stringify(ids.slice(0, DISCOVER_DISMISSED_MAX)));
      });
    },

    lastDatedTvWatchesSince(did: string, sinceMs: number): { tmdbId: string; lastMs: number }[] {
      return (
        q(
          `SELECT w.tmdb_id, MAX(w.watched_ms) AS last_ms
           FROM watches w
           WHERE w.did = ? AND w.watched_ms >= ? AND w.media_type = 'tv' AND w.tmdb_id != ''
             AND COALESCE(w.watched_precision, '') NOT IN ('month', 'year')
           GROUP BY w.tmdb_id
           ORDER BY last_ms DESC, w.tmdb_id`,
        ).all(did, Math.max(1, sinceMs)) as { tmdb_id: string; last_ms: number }[]
      ).map((r) => ({ tmdbId: r.tmdb_id, lastMs: r.last_ms }));
    },

    /**
     * When each episode of a show was first watched, keyed "<season>-<episode>"
     * (watchIndex.firstWatchedAt's key, rule and shape): an undated watch
     * (watched_ms 0) is earlier than any dated one, so such an episode maps
     * to watchedAt "" (first watched, date unknown); a coarse first watch
     * carries its precision.
     */
    firstWatchPerEpisode(
      did: string,
      tmdbId: number | string,
    ): Record<string, { watchedAt: string; watchedAtPrecision?: "year" | "month" | "day" }> {
      // SQLite: the bare watched_at / watched_precision come from the
      // MIN(watched_ms) row.
      const rows = q(
        `SELECT season, episode, MIN(watched_ms) AS first_ms, watched_at, watched_precision,
           SUM(watched_ms = 0) AS undated
         FROM watches
         WHERE did = ? AND tmdb_id = ? AND season IS NOT NULL AND episode IS NOT NULL
         GROUP BY season, episode ORDER BY season, episode`,
      ).all(did, String(tmdbId)) as {
        season: number;
        episode: number;
        watched_at: string;
        watched_precision: string | null;
        undated: number;
      }[];
      const out: Record<string, { watchedAt: string; watchedAtPrecision?: "year" | "month" | "day" }> = {};
      for (const r of rows) {
        const p = precisionOf(r.watched_precision);
        out[`${r.season}-${r.episode}`] =
          r.undated > 0
            ? { watchedAt: "" }
            : { watchedAt: r.watched_at, ...(p ? { watchedAtPrecision: p } : {}) };
      }
      return out;
    },

    /** Notes for a show, optionally narrowed to a season or one episode. */
    notes(
      did: string,
      tmdbId: number | string,
      at?: { season?: number; episode?: number },
    ): WatchRow[] {
      const args: (string | number)[] = [did, String(tmdbId)];
      let where = "did = ? AND tmdb_id = ? AND has_note = 1";
      if (at?.season !== undefined) {
        where += " AND season = ?";
        args.push(at.season);
        if (at.episode !== undefined) {
          where += " AND episode = ?";
          args.push(at.episode);
        }
      }
      return (
        q(`SELECT * FROM watches WHERE ${where} ORDER BY season, episode, watched_ms, rkey`).all(
          ...args,
        ) as Record<string, unknown>[]
      ).map(toWatch);
    },

    /** The account's list entries for one work, across every list. */
    listItemsForShow(did: string, tmdbId: number | string): ListItemWithEpisodes[] {
      const rows = q(
        "SELECT * FROM list_items WHERE did = ? AND tmdb_id = ? ORDER BY added_ms DESC, rkey",
      ).all(did, String(tmdbId)) as Record<string, unknown>[];
      return rows.map((r) => withEpisodes(r));
    },

    /**
     * Entries on one list type (e.g. "tv_show_watchlist",
     * "currently_watching_tv_shows", "shared_watchlist"), newest first.
     */
    listItemsByType(did: string, listType: string): ListItemWithEpisodes[] {
      const rows = q(
        "SELECT * FROM list_items WHERE did = ? AND list_type = ? ORDER BY added_ms DESC, rkey",
      ).all(did, listType) as Record<string, unknown>[];
      return rows.map((r) => withEpisodes(r));
    },

    // --- reader queries (src/lib/appview/readers.ts) -----------------------
    // Each returns the RAW record values where a page's existing transform
    // (records.ts, watchIndex.ts) should run over them unchanged, so the
    // index path and the PDS path produce the same objects.

    /**
     * One page of TV diary records in true watched order (newest first), as
     * raw values: watchesPage's keyset over (watched_ms, rkey), joined to the
     * stored JSON. Records of any other mediaType (movie logs an earlier
     * import wrote) stay in the index but are never on a page
     * (src/lib/mediaType.ts), so a page is full of rows the reader shows.
     */
    watchRecordsPage(did: string, opts: { limit: number; cursor?: string | null }): {
      records: RawRecord[];
      cursor: string | null;
    } {
      const limit = Math.min(Math.max(Math.trunc(opts.limit) || 1, 1), 500);
      const c = decodeCursor(opts.cursor);
      const cols = `w.rkey AS rkey, w.watched_ms AS watched_ms, r.cid AS cid, r.json AS json
        FROM watches w JOIN records r
          ON r.did = w.did AND r.collection = '${WATCH}' AND r.rkey = w.rkey`;
      const rows = (
        c
          ? q(
              `SELECT ${cols} WHERE w.did = ? AND w.media_type = 'tv' AND (w.watched_ms, w.rkey) < (?, ?)
               ORDER BY w.watched_ms DESC, w.rkey DESC LIMIT ?`,
            ).all(did, c.ms, c.rkey, limit + 1)
          : q(
              `SELECT ${cols} WHERE w.did = ? AND w.media_type = 'tv'
               ORDER BY w.watched_ms DESC, w.rkey DESC LIMIT ?`,
            ).all(did, limit + 1)
      ) as { rkey: string; watched_ms: number; cid: string; json: string }[];
      const page = rows.slice(0, limit);
      const last = page[page.length - 1];
      return {
        records: page.map(toRaw),
        cursor: rows.length > limit && last ? `${last.watched_ms}:${last.rkey}` : null,
      };
    },

    /**
     * The newest `limit` diary records by rkey, as raw values: exactly the
     * window one listRecords page (newest rkey first) returns.
     */
    watchRecordsByRkey(did: string, limit: number): RawRecord[] {
      return (
        q(
          `SELECT rkey, cid, json FROM records WHERE did = ? AND collection = '${WATCH}'
           ORDER BY rkey DESC LIMIT ?`,
        ).all(did, limit)
      ).map(toRaw);
    },

    /** One show's diary records (any media type with that tmdbId), newest rkey first. */
    watchRecordsForShow(did: string, tmdbId: number | string): RawRecord[] {
      return (
        q(
          `SELECT w.rkey AS rkey, r.cid AS cid, r.json AS json
           FROM watches w CROSS JOIN records r
             ON r.did = w.did AND r.collection = '${WATCH}' AND r.rkey = w.rkey
           WHERE w.did = ? AND w.tmdb_id = ?`,
        ).all(did, String(tmdbId)) as { rkey: string; cid: string; json: string }[]
      )
        .sort(byRkeyDesc)
        .map(toRaw);
    },

    /**
     * List items (at.stim.tv.listItem only, never the shared watchlist's),
     * by list type and/or work id, newest rkey first —
     * the order a listRecords scan meets them in.
     */
    listItemRecords(did: string, by: { listType?: string; tmdbId?: number | string }): RawRecord[] {
      const args: (string | number)[] = [did];
      let where = `li.did = ? AND li.collection = '${LIST_ITEM}'`;
      if (by.listType !== undefined) {
        where += " AND li.list_type = ?";
        args.push(by.listType);
      }
      if (by.tmdbId !== undefined) {
        where += " AND li.tmdb_id = ?";
        args.push(String(by.tmdbId));
      }
      return (
        q(
          `SELECT li.rkey AS rkey, r.cid AS cid, r.json AS json
           FROM list_items li CROSS JOIN records r
             ON r.did = li.did AND r.collection = li.collection AND r.rkey = li.rkey
           WHERE ${where}`,
        ).all(...args)
      )
        .map(toRaw)
        .sort(byRkeyDesc);
    },

    /**
     * List items that are NOT on a built-in shelf (custom-list items:
     * src/lib/lists.ts), optionally only those on one list (its at:// URI),
     * newest rkey first. Custom items carry no listType (list_type ''), so
     * this is a range of list_items_by_list in practice; the NOT IN keeps an
     * item another client gave some other listType.
     */
    customListItemRecords(did: string, listUri?: string): RawRecord[] {
      const args: string[] = [did];
      let where = `li.did = ? AND li.collection = '${LIST_ITEM}'
        AND li.list_type NOT IN ('currently_watching_tv_shows', 'watched_tv_shows', 'tv_show_watchlist')`;
      if (listUri !== undefined) {
        where += " AND li.list_uri = ?";
        args.push(listUri);
      }
      return (
        q(
          `SELECT li.rkey AS rkey, r.cid AS cid, r.json AS json
           FROM list_items li CROSS JOIN records r
             ON r.did = li.did AND r.collection = li.collection AND r.rkey = li.rkey
           WHERE ${where}`,
        ).all(...args)
      )
        .map(toRaw)
        .sort(byRkeyDesc);
    },

    /**
     * Whether the account has any at.stim.tv.list record in the index: its
     * copy from Popfeed has finished (src/lib/atproto/listCopy.ts writes the
     * list records last), so list readers may answer from the index.
     */
    hasOwnLists(did: string): boolean {
      return !!q("SELECT 1 FROM lists WHERE did = ? LIMIT 1").get(did);
    },

    /** The account's list containers (at.stim.tv.list) as raw values, newest rkey first. */
    listRecordsRaw(did: string): RawRecord[] {
      return (
        q(
          `SELECT rkey, cid, json FROM records WHERE did = ? AND collection = '${LIST}'
           ORDER BY rkey DESC`,
        ).all(did)
      ).map(toRaw);
    },

    /**
     * The /history Shows view's ordering, as a keyset page: every show with a
     * TV episode watch (positive numeric tmdbId), by its newest dated watch
     * (undated shows last), ties by numeric id. `after` is the last show of
     * the previous page. Returns up to `limit` rows.
     */
    showsByLastEpisodeWatch(
      did: string,
      opts: { limit: number; after?: { lastMs: number | null; tmdbId: number } | null },
    ): {
      tmdbId: number;
      lastMs: number | null;
      lastAt: string;
      lastPrecision: WatchRow["watchedAtPrecision"];
    }[] {
      const base = `SELECT tmdb_id, MAX(NULLIF(watched_ms, 0)) AS last_ms, watched_at AS last_at,
          watched_precision AS last_precision
        FROM watches
        WHERE did = ? AND media_type = 'tv' AND season IS NOT NULL AND episode IS NOT NULL
          AND tmdb_id GLOB '[1-9]*' AND tmdb_id NOT GLOB '*[^0-9]*'
        GROUP BY tmdb_id`;
      const order = "ORDER BY last_ms IS NULL, last_ms DESC, CAST(tmdb_id AS INTEGER) LIMIT ?";
      const a = opts.after;
      const rows = (
        !a
          ? q(`${base} ${order}`).all(did, opts.limit)
          : a.lastMs === null
            ? q(`${base} HAVING last_ms IS NULL AND CAST(tmdb_id AS INTEGER) > ? ${order}`).all(
                did,
                a.tmdbId,
                opts.limit,
              )
            : q(
                `${base} HAVING last_ms IS NULL OR last_ms < ?
                   OR (last_ms = ? AND CAST(tmdb_id AS INTEGER) > ?) ${order}`,
              ).all(did, a.lastMs, a.lastMs, a.tmdbId, opts.limit)
      ) as { tmdb_id: string; last_ms: number | null; last_at: string; last_precision: string | null }[];
      return rows.map((r) => ({
        tmdbId: Number(r.tmdb_id),
        lastMs: r.last_ms ?? null,
        lastAt: r.last_ms === null || r.last_ms === undefined ? "" : r.last_at,
        lastPrecision: r.last_ms === null || r.last_ms === undefined ? null : precisionOf(r.last_precision),
      }));
    },

    /**
     * /history Seasons: one row per (show, season) with TV episode watches,
     * newest watch first (undated last), ties by show id then season; keyset
     * paged on (last_ms, tmdb_id, season).
     */
    seasonsByLastEpisodeWatch(
      did: string,
      opts: {
        limit: number;
        after?: { lastMs: number | null; tmdbId: number; season: number } | null;
      },
    ): {
      tmdbId: number;
      season: number;
      lastMs: number | null;
      lastAt: string;
      lastPrecision: WatchRow["watchedAtPrecision"];
    }[] {
      const base = `SELECT tmdb_id, season, MAX(NULLIF(watched_ms, 0)) AS last_ms, watched_at AS last_at,
          watched_precision AS last_precision
        FROM watches
        WHERE did = ? AND media_type = 'tv' AND season IS NOT NULL AND episode IS NOT NULL
          AND season >= 0
          AND tmdb_id GLOB '[1-9]*' AND tmdb_id NOT GLOB '*[^0-9]*'
        GROUP BY tmdb_id, season`;
      const order =
        "ORDER BY last_ms IS NULL, last_ms DESC, CAST(tmdb_id AS INTEGER), season LIMIT ?";
      const later = "(CAST(tmdb_id AS INTEGER) > ? OR (CAST(tmdb_id AS INTEGER) = ? AND season > ?))";
      const a = opts.after;
      const rows = (
        !a
          ? q(`${base} ${order}`).all(did, opts.limit)
          : a.lastMs === null
            ? q(`${base} HAVING last_ms IS NULL AND ${later} ${order}`).all(
                did,
                a.tmdbId,
                a.tmdbId,
                a.season,
                opts.limit,
              )
            : q(
                `${base} HAVING last_ms IS NULL OR last_ms < ?
                   OR (last_ms = ? AND ${later}) ${order}`,
              ).all(did, a.lastMs, a.lastMs, a.tmdbId, a.tmdbId, a.season, opts.limit)
      ) as {
        tmdb_id: string;
        season: number;
        last_ms: number | null;
        last_at: string;
        last_precision: string | null;
      }[];
      return rows.map((r) => ({
        tmdbId: Number(r.tmdb_id),
        season: r.season,
        lastMs: r.last_ms ?? null,
        lastAt: r.last_ms === null || r.last_ms === undefined ? "" : r.last_at,
        lastPrecision: r.last_ms === null || r.last_ms === undefined ? null : precisionOf(r.last_precision),
      }));
    },

    /**
     * Each watched episode's first watch for a set of shows (TV episode
     * watches only), one row per (show, season, episode); firstMs null when
     * that first watch has no time — an undated watch (watched_ms 0) counts
     * as earlier than any dated one (showStats' firstWatches rule).
     * firstPrecision is that first watch's watchedAtPrecision (null = exact).
     */
    firstEpisodeWatches(
      did: string,
      tmdbIds: (number | string)[],
    ): {
      tmdbId: string;
      season: number;
      episode: number;
      firstMs: number | null;
      firstPrecision: WatchRow["watchedAtPrecision"];
    }[] {
      if (tmdbIds.length === 0) return [];
      return (
        q(
          // SQLite: the bare watched_precision comes from the MIN(watched_ms) row.
          `SELECT tmdb_id, season, episode,
             CASE WHEN SUM(watched_ms = 0) > 0 THEN NULL ELSE MIN(watched_ms) END AS first_ms,
             watched_precision
           FROM watches
           WHERE did = ? AND tmdb_id IN (SELECT value FROM json_each(?))
             AND media_type = 'tv' AND season IS NOT NULL AND episode IS NOT NULL
           GROUP BY tmdb_id, season, episode`,
        ).all(did, JSON.stringify(tmdbIds.map(String))) as {
          tmdb_id: string;
          season: number;
          episode: number;
          first_ms: number | null;
          watched_precision: string | null;
        }[]
      ).map((r) => ({
        tmdbId: r.tmdb_id,
        season: r.season,
        episode: r.episode,
        firstMs: r.first_ms ?? null,
        firstPrecision: r.first_ms === null || r.first_ms === undefined ? null : precisionOf(r.watched_precision),
      }));
    },

    /**
     * TV episode watches in true watched order (newest first), lightweight
     * columns only, read lazily: the caller stops when it has enough.
     */
    *episodeWatchesByTime(did: string): Generator<{
      tmdbId: string;
      season: number;
      episode: number;
      watchedAt: string;
      watchedAtPrecision: WatchRow["watchedAtPrecision"];
    }> {
      const it = q(
        `SELECT tmdb_id, season, episode, watched_at, watched_precision FROM watches
         WHERE did = ? AND media_type = 'tv' AND season IS NOT NULL AND episode IS NOT NULL
         ORDER BY watched_ms DESC, rkey DESC`,
      ).iterate(did) as Iterable<{
        tmdb_id: string;
        season: number;
        episode: number;
        watched_at: string;
        watched_precision: string | null;
      }>;
      for (const r of it) {
        yield {
          tmdbId: r.tmdb_id,
          season: r.season,
          episode: r.episode,
          watchedAt: r.watched_at,
          watchedAtPrecision: precisionOf(r.watched_precision),
        };
      }
    },

    /** See `generations` above: changes whenever any of the account's records does. */
    changeGeneration(did: string): number {
      return generations.get(did) ?? 0;
    },

    /**
     * Every TV episode watch of the account (rewatches too), light columns
     * plus note and tags, in /history's Episodes order (newest first, undated
     * last). What /history's search and filters match over
     * (src/lib/historySearch.ts); ~5,000 rows for the largest account.
     */
    episodeWatchFacts(did: string): {
      rkey: string;
      tmdbId: string;
      season: number;
      episode: number;
      watchedAt: string;
      watchedAtPrecision: WatchRow["watchedAtPrecision"];
      note: string | null;
      tags: string[];
    }[] {
      return (
        q(
          `SELECT rkey, tmdb_id, season, episode, watched_at, watched_ms, watched_precision, note, tags
           FROM watches
           WHERE did = ? AND media_type = 'tv' AND season IS NOT NULL AND episode IS NOT NULL
           ORDER BY watched_ms DESC, rkey DESC`,
        ).all(did) as {
          rkey: string;
          tmdb_id: string;
          season: number;
          episode: number;
          watched_at: string;
          watched_ms: number;
          watched_precision: string | null;
          note: string | null;
          tags: string;
        }[]
      ).map((r) => ({
        rkey: r.rkey,
        tmdbId: r.tmdb_id,
        season: r.season,
        episode: r.episode,
        watchedAt: r.watched_ms === 0 ? "" : r.watched_at,
        watchedAtPrecision: r.watched_ms === 0 ? null : precisionOf(r.watched_precision),
        note: r.note,
        tags: JSON.parse(r.tags || "[]") as string[],
      }));
    },

    /** EXPLAIN QUERY PLAN for a statement (diagnostics/checks only). */
    explain(sql: string, ...args: (string | number | null)[]): string[] {
      return (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args) as { detail: string }[]).map(
        (r) => r.detail,
      );
    },

    /** The account's list containers (at.stim.tv.list). */
    lists(did: string): { rkey: string; listType: string; name: string; createdAt: string | null }[] {
      return (
        q("SELECT rkey, list_type, name, created_at FROM lists WHERE did = ? ORDER BY list_type, rkey").all(
          did,
        ) as { rkey: string; list_type: string; name: string; created_at: string | null }[]
      ).map((r) => ({ rkey: r.rkey, listType: r.list_type, name: r.name, createdAt: r.created_at }));
    },

    // --- the Friends row's network index (schema v5; src/lib/friends) -------

    /**
     * Registers an account seen with tvlog logs (`logs`, the default: the
     * feed, discovery, a catch-up that found records), or only followed on
     * tvlog by someone here (`logs` false: tracked, but not a member of the
     * directory until it is seen with records). True when it is new.
     */
    networkAccountSeen(did: string, now: number, logs = true): boolean {
      const r = q(
        "INSERT OR IGNORE INTO network_accounts (did, first_seen_at, logs_seen) VALUES (?, ?, ?)",
      ).run(did, now, logs ? 1 : 0);
      if (Number(r.changes) > 0) return true;
      if (logs) q("UPDATE network_accounts SET logs_seen = 1 WHERE did = ? AND logs_seen = 0").run(did);
      return false;
    },

    /** Accounts whose catch-up is due: pending, or failed and past the retry delay. */
    networkCatchupsDue(now: number, retryMs: number, maxAttempts: number, limit: number): string[] {
      return didsOf(
        q(
          `SELECT did FROM network_accounts
           WHERE catchup_state = 'pending'
              OR (catchup_state = 'failed' AND catchup_attempts < ? AND COALESCE(catchup_at, 0) <= ?)
           ORDER BY first_seen_at LIMIT ?`,
        ).all(maxAttempts, now - retryMs, limit),
      );
    },

    markNetworkCatchup(did: string, ok: boolean, now: number): void {
      q(
        `UPDATE network_accounts SET catchup_state = ?, catchup_at = ?,
           catchup_attempts = CASE WHEN ? THEN 0 ELSE catchup_attempts + 1 END
         WHERE did = ?`,
      ).run(ok ? "done" : "failed", now, ok ? 1 : 0, did);
    },

    /** After a stream gap: the followed accounts' recent logs are re-read (rate-limited by the caller). */
    requeueNetworkCatchups(): number {
      return Number(
        q(
          `UPDATE network_accounts SET catchup_state = 'pending', catchup_attempts = 0
           WHERE catchup_state != 'idle'
             AND ${TRACKED("network_accounts.did")}`,
        ).run().changes,
      );
    },

    /** Is `did` tracked (TRACKED: some viewer here follows it on tvlog)? Only those accounts' logs are stored. */
    isFollowed(did: string): boolean {
      return q(`SELECT 1 WHERE ${TRACKED("?1")}`).get(did) !== undefined;
    },

    /** Known accounts this viewer follows that were never caught up: queue them. */
    queueFollowedCatchups(viewer: string): number {
      return Number(
        q(
          `UPDATE network_accounts SET catchup_state = 'pending', catchup_attempts = 0
           WHERE catchup_state = 'idle'
             AND did IN (SELECT did FROM follows WHERE viewer = ?)`,
        ).run(viewer).changes,
      );
    },

    /** Every known, never-caught-up tracked account: queue it. */
    queueAllFollowedCatchups(): number {
      return Number(
        q(
          `UPDATE network_accounts SET catchup_state = 'pending', catchup_attempts = 0
           WHERE catchup_state = 'idle'
             AND ${TRACKED("network_accounts.did")}`,
        ).run().changes,
      );
    },

    /** Marks a followed account seen live but never caught up as due for its catch-up. */
    queueCatchup(did: string): boolean {
      return (
        Number(
          q(
            "UPDATE network_accounts SET catchup_state = 'pending', catchup_attempts = 0 WHERE did = ? AND catchup_state = 'idle'",
          ).run(did).changes,
        ) > 0
      );
    },

    /**
     * Inserts or replaces one log (a create or update on the stream). Trims the
     * account back to `cap` rows once it is `slack` over, so a burst costs one
     * prune per `slack` inserts.
     */
    networkUpsert(did: string, row: NetworkLog, now: number, cap: number, slack = 20): "inserted" | "updated" | "unchanged" {
      return tx(() => {
        const prev = q(
          `SELECT tmdb_id, season, episode, watched_ms, watched_precision, created_ms, note, rewatch
           FROM network_logs WHERE did = ? AND rkey = ?`,
        ).get(did, row.rkey) as Record<string, unknown> | undefined;
        if (
          prev &&
          prev.tmdb_id === row.tmdbId &&
          prev.season === row.season &&
          prev.episode === row.episode &&
          prev.watched_ms === row.watchedMs &&
          (prev.watched_precision ?? null) === row.watchedAtPrecision &&
          prev.created_ms === row.createdMs &&
          (prev.note ?? null) === (row.note ?? null) &&
          prev.rewatch === (row.rewatch ? 1 : 0)
        ) {
          return "unchanged";
        }
        upsertNetworkRow(did, row, now);
        if (!prev) trimNetworkAccount(did, cap, slack);
        return prev ? "updated" : "inserted";
      });
    },

    networkDelete(did: string, rkey: string): boolean {
      return Number(q("DELETE FROM network_logs WHERE did = ? AND rkey = ?").run(did, rkey).changes) > 0;
    },

    /**
     * A catch-up read of the account's newest records (`seen`: every rkey the
     * read returned, kept or not; `rows`: the ones to keep). Rows the read
     * should have returned but didn't were deleted on the PDS: everything when
     * the read reached the end of the collection (`complete`), else everything
     * from its oldest rkey up. rkeys compare as strings, like the PDS's order.
     */
    networkCatchUp(
      did: string,
      rows: NetworkLog[],
      seen: string[],
      complete: boolean,
      now: number,
      cap: number,
    ): { kept: number; removed: number } {
      return tx(() => {
        const seenSet = new Set(seen);
        const oldest = seen.reduce<string | null>((m, k) => (m === null || k < m ? k : m), null);
        let removed = 0;
        const existing = q("SELECT rkey FROM network_logs WHERE did = ?").all(did) as { rkey: string }[];
        const del = q("DELETE FROM network_logs WHERE did = ? AND rkey = ?");
        for (const { rkey } of existing) {
          if (seenSet.has(rkey)) continue;
          if (complete || (oldest !== null && rkey >= oldest)) {
            removed += Number(del.run(did, rkey).changes);
          }
        }
        for (const r of rows) upsertNetworkRow(did, r, now);
        trimNetworkAccount(did, cap, 0);
        return { kept: rows.length, removed };
      });
    },

    /**
     * Retention: rows older than `minCreatedMs`, each account past its newest
     * `cap`, and every row of an account no longer TRACKED (it goes back to
     * idle, so a later follow catches it up again).
     */
    pruneNetwork(minCreatedMs: number, cap: number): number {
      return tx(() => {
        let n = Number(q("DELETE FROM network_logs WHERE created_ms < ?").run(minCreatedMs).changes);
        n += Number(
          q(
            `DELETE FROM network_logs
             WHERE NOT ${TRACKED("network_logs.did")}`,
          ).run().changes,
        );
        q(
          `UPDATE network_accounts SET catchup_state = 'idle', catchup_attempts = 0
           WHERE catchup_state != 'idle'
             AND NOT ${TRACKED("network_accounts.did")}`,
        ).run();
        n += Number(
          q(
            `DELETE FROM network_logs WHERE (did, rkey) IN (
               SELECT did, rkey FROM (
                 SELECT did, rkey, ROW_NUMBER() OVER (PARTITION BY did ORDER BY created_ms DESC, rkey DESC) AS rn
                 FROM network_logs)
               WHERE rn > ?)`,
          ).run(cap).changes,
        );
        // Favorites and Watchlist adds: the same window, tracking and cap (per kind).
        n += Number(q("DELETE FROM network_events WHERE created_ms < ?").run(minCreatedMs).changes);
        n += Number(q(`DELETE FROM network_events WHERE NOT ${TRACKED("network_events.did")}`).run().changes);
        n += Number(
          q(
            `DELETE FROM network_events WHERE (did, collection, rkey) IN (
               SELECT did, collection, rkey FROM (
                 SELECT did, collection, rkey, ROW_NUMBER() OVER (PARTITION BY did, kind ORDER BY created_ms DESC, rkey DESC) AS rn
                 FROM network_events)
               WHERE rn > ?)`,
          ).run(cap).changes,
        );
        return n;
      });
    },

    /**
     * Drops Bluesky follow lists not refreshed since `before` (an opted-in
     * viewer who hasn't visited: read again on their next visit), and
     * profiles of accounts with no rows left. tvlog follows stay.
     */
    pruneFriendsCaches(followsBefore: number, profilesBefore: number): { followLists: number; profiles: number } {
      return tx(() => {
        const stale = (q("SELECT viewer FROM follow_lists WHERE fetched_at < ?").all(followsBefore) as { viewer: string }[]).map(
          (r) => r.viewer,
        );
        for (const v of stale) {
          q("DELETE FROM bsky_follows WHERE viewer = ?").run(v);
          q("DELETE FROM follow_lists WHERE viewer = ?").run(v);
        }
        // Members of the directory (signed in here, or seen with tvlog
        // records) keep their row: it is the search's whole source.
        const profiles = Number(
          q(
            `DELETE FROM network_profiles
             WHERE NOT EXISTS (SELECT 1 FROM accounts a WHERE a.did = network_profiles.did)
               AND NOT EXISTS (SELECT 1 FROM network_accounts n WHERE n.did = network_profiles.did AND n.logs_seen = 1)
               AND (fetched_at < ?
                 OR (NOT EXISTS (SELECT 1 FROM network_logs l WHERE l.did = network_profiles.did)
                   AND NOT EXISTS (SELECT 1 FROM tv_follows t WHERE t.subject = network_profiles.did OR t.did = network_profiles.did)))`,
          ).run(profilesBefore).changes,
        );
        return { followLists: stale.length, profiles };
      });
    },

    networkCounts(): {
      accounts: number;
      rows: number;
      profiles: number;
      followLists: number;
      catchupsPending: number;
      bskySuggestOn: number;
      dismissed: number;
    } {
      const n = (sql: string) => countOf(q(sql).get());
      return {
        accounts: n("SELECT COUNT(*) AS n FROM network_accounts"),
        rows: n("SELECT COUNT(*) AS n FROM network_logs"),
        profiles: n("SELECT COUNT(*) AS n FROM network_profiles"),
        followLists: n("SELECT COUNT(*) AS n FROM follow_lists"),
        catchupsPending: n("SELECT COUNT(*) AS n FROM network_accounts WHERE catchup_state = 'pending'"),
        bskySuggestOn: n("SELECT COUNT(*) AS n FROM suggest_prefs WHERE bluesky = 'on'"),
        dismissed: n("SELECT COUNT(*) AS n FROM suggest_dismissed WHERE dismissed_at IS NOT NULL"),
      };
    },

    /** Accounts in network_logs (to know whose profile is worth fetching). */
    networkHasRows(did: string): boolean {
      return q("SELECT 1 FROM network_logs WHERE did = ? LIMIT 1").get(did) !== undefined;
    },

    // --- follows ---------------------------------------------------------------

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

    // --- suggestions (schema v11) ----------------------------------------------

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

    /** Back to "never answered": the answer and any stored Bluesky list deleted (the welcome's discard). */
    clearBskySuggest(viewer: string): void {
      tx(() => {
        q("DELETE FROM suggest_prefs WHERE viewer = ?").run(viewer);
        q("DELETE FROM bsky_follows WHERE viewer = ?").run(viewer);
        q("DELETE FROM follow_lists WHERE viewer = ?").run(viewer);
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
        (
          q("SELECT did FROM suggest_dismissed WHERE viewer = ? AND (dismissed_at IS NOT NULL OR shown_at <= ?)").all(
            viewer,
            Number.isFinite(shownBefore) ? shownBefore : -1,
          ) as { did: string }[]
        ).map((r) => r.did),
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

    /**
     * Sets the viewer's tvlog follows in the Activity row's follow set
     * (via = 2; since v11 the set holds nothing else) to exactly `dids`.
     * Returns how many rows changed.
     */
    setTvlogRowFollows(viewer: string, dids: string[]): number {
      return tx(() => {
        const want = new Set(dids);
        let n = 0;
        const have = didsOf(q("SELECT did FROM follows WHERE viewer = ? AND (via & 2) != 0").all(viewer));
        for (const did of have) {
          if (want.has(did)) {
            want.delete(did);
            continue;
          }
          q("UPDATE follows SET via = via & ~2 WHERE viewer = ? AND did = ?").run(viewer, did);
          n++;
        }
        q("DELETE FROM follows WHERE viewer = ? AND via = 0").run(viewer);
        const ins = q(
          `INSERT INTO follows (viewer, did, via) VALUES (?, ?, 2)
           ON CONFLICT (viewer, did) DO UPDATE SET via = via | 2`,
        );
        for (const d of want) {
          ins.run(viewer, d);
          n++;
        }
        return n;
      });
    },

    /** Whether the viewer has any follow in the Activity row's set. */
    hasRowFollows(viewer: string): boolean {
      return q("SELECT 1 FROM follows WHERE viewer = ? LIMIT 1").get(viewer) !== undefined;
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

    // --- follows on tvlog (at.stim.tv.follow; schema v8) ----------------------------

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

    /** One favorite / Watchlist add of a followed account (a create or an update). */
    networkEventUpsert(did: string, collection: string, row: NetworkEvent, now: number): void {
      q(
        `INSERT INTO network_events (did, collection, rkey, kind, tmdb_id, season, episode, created_ms, indexed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (did, collection, rkey) DO UPDATE SET kind = excluded.kind, tmdb_id = excluded.tmdb_id,
           season = excluded.season, episode = excluded.episode, created_ms = excluded.created_ms, indexed_at = excluded.indexed_at`,
      ).run(did, collection, row.rkey, row.kind, row.tmdbId, row.season, row.episode, row.createdMs, now);
    },

    networkEventHas(did: string, collection: string, rkey: string): boolean {
      return q("SELECT 1 FROM network_events WHERE did = ? AND collection = ? AND rkey = ?").get(did, collection, rkey) !== undefined;
    },

    networkEventDelete(did: string, collection: string, rkey: string): boolean {
      return Number(q("DELETE FROM network_events WHERE did = ? AND collection = ? AND rkey = ?").run(did, collection, rkey).changes) > 0;
    },

    /** A catch-up page of one collection: exactly these events kept for it (recent, not a burst). */
    networkEventsReplace(did: string, collection: string, rows: NetworkEvent[], now: number): void {
      tx(() => {
        q("DELETE FROM network_events WHERE did = ? AND collection = ?").run(did, collection);
        const ins = q(
          `INSERT OR REPLACE INTO network_events (did, collection, rkey, kind, tmdb_id, season, episode, created_ms, indexed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const r of rows) ins.run(did, collection, r.rkey, r.kind, r.tmdbId, r.season, r.episode, r.createdMs, now);
      });
    },

    /** The events of accounts `viewer` follows (the row's set), newest first. */
    friendsEvents(viewer: string, minCreatedMs: number, limit: number): (NetworkEvent & { did: string })[] {
      return (
        q(
          `SELECT e.did, e.rkey, e.kind, e.tmdb_id, e.season, e.episode, e.created_ms
           FROM follows f CROSS JOIN network_events e ON e.did = f.did
           WHERE f.viewer = ? AND f.did != ? AND e.created_ms >= ?
           ORDER BY e.created_ms DESC, e.rkey DESC LIMIT ?`,
        ).all(viewer, viewer, minCreatedMs, limit) as {
          did: string;
          rkey: string;
          kind: string;
          tmdb_id: number;
          season: number | null;
          episode: number | null;
          created_ms: number;
        }[]
      ).map((r) => ({
        did: r.did,
        rkey: r.rkey,
        kind: r.kind === "watchlist" ? ("watchlist" as const) : ("favorite" as const),
        tmdbId: r.tmdb_id,
        season: r.season,
        episode: r.episode,
        createdMs: r.created_ms,
      }));
    },

    /**
     * Glyphs for an item without fetching any text: has any of these logs a
     * public note, is any a rewatch (network_logs), and has `did` favorited
     * the show, this season, or one of these episodes (their full favorites
     * when the index holds them, else the recent ones on the network feed).
     */
    itemFlags(
      did: string,
      rkeys: string[],
      tmdbId: number,
      episodes: { season: number; episode: number }[],
    ): { note: boolean; rewatch: boolean; heart: boolean } {
      let note = false;
      let rewatch = false;
      const st = q("SELECT note IS NOT NULL AS n, rewatch FROM network_logs WHERE did = ? AND rkey = ?");
      for (const k of rkeys) {
        const r = st.get(did, k) as { n: number; rewatch: number } | undefined;
        if (r?.n) note = true;
        if (r?.rewatch) rewatch = true;
      }
      const fav = (table: string) =>
        (
          q(`SELECT season, episode FROM ${table} WHERE did = ? AND tmdb_id = ?${table === "network_events" ? " AND kind = 'favorite'" : ""}`).all(
            did,
            tmdbId,
          ) as { season: number | null; episode: number | null }[]
        ).some(
          (f) =>
            f.season === null ||
            episodes.some((e) => e.season === f.season && (f.episode === null || f.episode === e.episode)),
        );
      return { note, rewatch, heart: fav("favorites") || fav("network_events") };
    },

    /** Public notes of these kept logs (`did/rkey` → text), those that have one. */
    networkNotes(keys: { did: string; rkey: string }[]): Map<string, string> {
      const out = new Map<string, string>();
      const st = q("SELECT note FROM network_logs WHERE did = ? AND rkey = ? AND note IS NOT NULL");
      for (const k of keys) {
        const r = st.get(k.did, k.rkey) as { note: string } | undefined;
        if (r?.note) out.set(`${k.did}/${k.rkey}`, r.note);
      }
      return out;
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

    /** Has `did` logged this episode (their own diary in the index)? */
    hasWatchedEpisode(did: string, tmdbId: number, season: number, episode: number): boolean {
      return (
        q("SELECT 1 FROM watches WHERE did = ? AND tmdb_id = ? AND season = ? AND episode = ? LIMIT 1").get(
          did,
          String(tmdbId),
          season,
          episode,
        ) !== undefined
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
     * THE friends query: the newest logs (by createdAt) of accounts `viewer`
     * follows, the viewer excluded, newest first. One indexed query: the
     * viewer's follows (primary key range) drive per-account index ranges on
     * network_logs (did, created_ms DESC).
     */
    friendsCandidates(viewer: string, minCreatedMs: number, limit: number): FriendLog[] {
      return (
        q(
          `SELECT l.did, l.rkey, l.tmdb_id, l.season, l.episode, l.created_ms
           FROM follows f CROSS JOIN network_logs l ON l.did = f.did
           WHERE f.viewer = ? AND f.did != ? AND l.created_ms >= ?
           ORDER BY l.created_ms DESC, l.rkey DESC
           LIMIT ?`,
        ).all(viewer, viewer, minCreatedMs, limit) as {
          did: string;
          rkey: string;
          tmdb_id: number;
          season: number;
          episode: number;
          created_ms: number;
        }[]
      ).map((r) => ({
        did: r.did,
        rkey: r.rkey,
        tmdbId: r.tmdb_id,
        season: r.season,
        episode: r.episode,
        createdMs: r.created_ms,
      }));
    },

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

    // --- the members directory (schema v10; src/lib/members.ts) --------------
    //
    // Members: accounts that signed in here (accounts) or were seen with
    // tvlog records (network_accounts.logs_seen). Each has (or will have) a
    // network_profiles row of public fields: handle, Bluesky name, avatar,
    // tvlog name. One local query answers the search; nothing is fetched.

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
        setTvName(did, name, now);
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

  function upsertNetworkRow(did: string, row: NetworkLog, now: number): void {
    q(
      `INSERT INTO network_logs (did, rkey, tmdb_id, season, episode, watched_ms, watched_precision, created_ms, indexed_at, note, rewatch)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (did, rkey) DO UPDATE SET tmdb_id = excluded.tmdb_id, season = excluded.season,
         episode = excluded.episode, watched_ms = excluded.watched_ms,
         watched_precision = excluded.watched_precision, created_ms = excluded.created_ms,
         indexed_at = excluded.indexed_at, note = excluded.note, rewatch = excluded.rewatch`,
    ).run(did, row.rkey, row.tmdbId, row.season, row.episode, row.watchedMs, row.watchedAtPrecision, row.createdMs, now, row.note ?? null, row.rewatch ? 1 : 0);
  }

  // Keeps the account's newest `cap` rows once it is more than `slack` over.
  function trimNetworkAccount(did: string, cap: number, slack: number): void {
    const n = countOf(q("SELECT COUNT(*) AS n FROM network_logs WHERE did = ?").get(did));
    if (n <= cap + slack) return;
    q(
      `DELETE FROM network_logs WHERE did = ? AND rkey IN (
         SELECT rkey FROM network_logs WHERE did = ? ORDER BY created_ms DESC, rkey DESC LIMIT -1 OFFSET ?)`,
    ).run(did, did, cap);
  }

  function withEpisodes(r: Record<string, unknown>): ListItemWithEpisodes {
    const item = toListItem(r);
    const episodes =
      r.collection === LIST_ITEM && item.episodeCount > 0
        ? (
            q(
              `SELECT season, episode, episode_tmdb_id FROM list_item_episodes
               WHERE did = ? AND rkey = ? ORDER BY season, episode`,
            ).all(r.did as string, item.rkey) as { season: number; episode: number; episode_tmdb_id: string | null }[]
          ).map((e) => ({ season: e.season, episode: e.episode, tmdbId: e.episode_tmdb_id }))
        : [];
    return { ...item, episodes };
  }
}

export interface ShowSummary {
  tmdbId: string;
  mediaType: string;
  plays: number;
  distinctEpisodes: number;
  firstWatchedMs: number | null;
  lastWatchedMs: number | null;
}

export interface ShowAggregate {
  tmdbId: string;
  plays: number;
  distinctEpisodes: number;
  firstWatchedMs: number | null;
  lastWatchedMs: number | null;
  seasons: {
    season: number;
    plays: number;
    distinctEpisodes: number;
    firstWatchedMs: number | null;
    lastWatchedMs: number | null;
  }[];
}

export interface ListItemWithEpisodes {
  collection: string;
  rkey: string;
  kind: string;
  listType: string;
  listUri: string | null;
  creativeWorkType: string;
  tmdbId: string;
  imdbId: string | null;
  title: string | null;
  posterUrl: string | null;
  releaseDate: string | null;
  addedAt: string;
  episodeCount: number;
  episodes: { season: number; episode: number; tmdbId: string | null }[];
}

export interface RawRecord {
  rkey: string;
  cid: string;
  value: Record<string, unknown>;
}

// Sorted in JS rather than ORDER BY rkey: with it SQLite walks the account's
// whole primary key instead of the narrow secondary index (CROSS JOIN pins
// the indexed side as the outer loop). Byte order, like the PDS's.
function byRkeyDesc(a: { rkey: string }, b: { rkey: string }): number {
  return a.rkey < b.rkey ? 1 : a.rkey > b.rkey ? -1 : 0;
}

// node:sqlite types every row as Record<string, SQLOutputValue>. The row
// mappers below say what a query's columns are, each in one place
// (scripts/appview-check.ts runs them against a real database).
type Row = Record<string, unknown>;

/** A `SELECT COUNT(*) AS n` row's count. */
function countOf(row: Row | undefined): number {
  return (row as { n: number }).n;
}

/** Each row's `did` column. */
function didsOf(rows: Row[]): string[] {
  return rows.map((r) => r.did as string);
}

/** A `SELECT rkey, cid, json` row as the record it holds. */
function toRaw(r: Row): RawRecord {
  return { rkey: r.rkey as string, cid: r.cid as string, value: JSON.parse(r.json as string) as Record<string, unknown> };
}

function decodeCursor(c: string | null | undefined): { ms: number; rkey: string } | null {
  if (!c) return null;
  const i = c.indexOf(":");
  if (i <= 0) return null;
  const ms = Number(c.slice(0, i));
  const rkey = c.slice(i + 1);
  return Number.isFinite(ms) && rkey ? { ms, rkey } : null;
}

function precisionOf(v: unknown): WatchRow["watchedAtPrecision"] {
  return v === "year" || v === "month" || v === "day" ? v : null;
}

function toWatch(r: Record<string, unknown>): WatchRow {
  return {
    rkey: r.rkey as string,
    tmdbId: r.tmdb_id as string,
    mediaType: r.media_type as string,
    season: (r.season as number | null) ?? null,
    episode: (r.episode as number | null) ?? null,
    watchedAt: r.watched_at as string,
    watchedMs: r.watched_ms as number,
    watchedAtPrecision: precisionOf(r.watched_precision),
    rewatch: r.rewatch === 1,
    tags: JSON.parse((r.tags as string) || "[]") as string[],
    note: (r.note as string | null) ?? null,
    subjectUri: (r.subject_uri as string | null) ?? null,
    createdAt: (r.created_at as string | null) ?? null,
  };
}

function toListItem(r: Record<string, unknown>): Omit<ListItemWithEpisodes, "episodes"> {
  return {
    collection: r.collection as string,
    rkey: r.rkey as string,
    kind: r.kind as string,
    listType: r.list_type as string,
    listUri: (r.list_uri as string | null) ?? null,
    creativeWorkType: r.creative_work_type as string,
    tmdbId: r.tmdb_id as string,
    imdbId: (r.imdb_id as string | null) ?? null,
    title: (r.title as string | null) ?? null,
    posterUrl: (r.poster_url as string | null) ?? null,
    releaseDate: (r.release_date as string | null) ?? null,
    addedAt: r.added_at as string,
    episodeCount: r.episode_count as number,
  };
}

// The members directory's member set (schema v10): signed in here, or seen
// with tvlog records. A CTE so every directory query says it the same way.
const MEMBERS_CTE = `WITH members(did) AS (
  SELECT did FROM accounts
  UNION SELECT did FROM network_accounts WHERE logs_seen = 1
)`;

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

function toAccount(r: Record<string, unknown>): AccountRow {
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
  };
}
