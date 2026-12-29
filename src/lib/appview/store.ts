/**
 * The appview's SQL: the connection, the schema ladder (MIGRATIONS, the one
 * ordered list) and the Store, composed from one module per area. Every
 * statement the appview runs lives in these modules behind a typed function,
 * so a later move to Postgres (or another driver) is contained to them. No
 * ORM.
 *
 *   ./accountsStore.ts       accounts, account_migrations, ingest_state
 *   ./recordsStore.ts        records + derived rows (the only writer), backfill staging, diagnostics
 *   ./watchesStore.ts        diary reads (watches)
 *   ./listsStore.ts          list reads (lists, list_items, list_item_episodes)
 *   ./favoritesStore.ts      favorite reads
 *   ./ratingsStore.ts        rating reads (show and season ratings)
 *   ./privateNotesStore.ts   private notes (owner-only)
 *   ./friendNotesStore.ts    friends-note metadata, friend_spaces
 *   ./peopleHereStore.ts     mutuals' public notes and who watched, per page
 *   ./followsStore.ts        tvlog follows (tv_follows)
 *   ./suggestionsStore.ts    Bluesky suggestions (suggest_*, bsky_follows, follow_lists)
 *   ./networkStore.ts        the Activity row's network index (network_*, follows)
 *   ./discoverStore.ts       the home's Discover row (its reads, dismissals)
 *   ./membersStore.ts        profiles and the members directory (network_profiles)
 *   ./socialStore.ts         likes on notes, notifications
 *   ./popfeedStore.ts        Popfeed TV notes and dated logs, every account (pf_notes, pf_logs)
 *   ./storeRows.ts           what they share: the q/tx types, the row mappers
 *
 * Each module is a function of the cached prepare (`q`) and, when it
 * writes several rows at once, the transaction helper (`tx`); makeStore
 * spreads them into one object, so the Store's methods are exactly the
 * modules' (no two modules define the same name).
 *
 * Driver: Node's built-in `node:sqlite` (DatabaseSync). Loaded through
 * process.getBuiltinModule so neither the Next bundler nor the importer CLI has
 * to know about it, and nothing native has to build in the Docker image (see
 * docs/appview.md for the comparison with better-sqlite3).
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
import { WATCH } from "./derive.ts";
import { count, msStart, peak, type TxKind } from "../metrics/counters.ts";
import type { Tx } from "./storeRows.ts";
import { createCheckpointer, type Checkpointer } from "../sqliteCheckpointer.ts";
import { TABLE_COUNT_SQL, type TableCounts } from "./recordsStore.ts";
import { accountsStore } from "./accountsStore.ts";
import { favoritesStore } from "./favoritesStore.ts";
import { followsStore } from "./followsStore.ts";
import { friendNotesStore } from "./friendNotesStore.ts";
import { peopleHereStore } from "./peopleHereStore.ts";
import { listsStore } from "./listsStore.ts";
import { membersStore } from "./membersStore.ts";
import { networkStore } from "./networkStore.ts";
import { discoverStore } from "./discoverStore.ts";
import { privateNotesStore } from "./privateNotesStore.ts";
import { recordsStore } from "./recordsStore.ts";
import { suggestionsStore } from "./suggestionsStore.ts";
import { watchesStore } from "./watchesStore.ts";
import { REPLIES_MIGRATION, repliesStore } from "./repliesStore.ts";
import { SHOW_META_MIGRATION, showMetaStore } from "./showMetaStore.ts";
import { SOCIAL_MIGRATION, socialStore } from "./socialStore.ts";
import { RATINGS_MIGRATION, RATINGS_OPTIONAL_MIGRATION, ratingsStore } from "./ratingsStore.ts";
import { POPFEED_MIGRATION, popfeedStore } from "./popfeedStore.ts";

export type { AccountRow, BackfillState, RoutingKind } from "./accountsStore.ts";
export type { ListItemWithEpisodes } from "./listsStore.ts";
export type { MemberRow } from "./membersStore.ts";
export type { ApplyResult, Source, StagedRecord } from "./recordsStore.ts";
export type { RawRecord } from "./storeRows.ts";
export type { ShowAggregate, ShowSummary } from "./watchesStore.ts";

export const DRIVER = "node:sqlite";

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
  // logs the row can show (TV, not an import/backfill, under 30 days; see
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
  // 15: replies on notes (./repliesStore.ts): note_replies (DIDs, keys,
  // times; text only for a public reply, which is a public record).
  REPLIES_MIGRATION,
  // 16: the Notes section of show / season / episode pages (All | Following
  // | You, ./peopleHereStore.ts): everyone's public notes on one show, or one
  // episode, newest first, read along an index in watch order with a LIMIT
  // (the existing ones all lead with the account).
  `
  CREATE INDEX IF NOT EXISTS watches_notes_by_show ON watches (tmdb_id, watched_ms) WHERE has_note = 1;
  CREATE INDEX IF NOT EXISTS watches_notes_by_episode ON watches (tmdb_id, season, episode, watched_ms) WHERE has_note = 1;
  CREATE INDEX IF NOT EXISTS network_logs_by_show ON network_logs (tmdb_id, season, episode, watched_ms);
  `,
  // 17: show metadata for History's genre filter (./showMetaStore.ts):
  // show_meta, show_genres (genre key -> show), genre_names. Shared across
  // accounts; filled from TMDB show details as they are read.
  SHOW_META_MIGRATION,
  // 18: ratings of shows and seasons (./ratingsStore.ts): ratings, and
  // accounts.ratings_indexed_at.
  RATINGS_MIGRATION,
  // 19: a rating without stars (a review or a finished date alone):
  // ratings.rating may be NULL (./ratingsStore.ts; the table is rebuilt).
  RATINGS_OPTIONAL_MIGRATION,
  // 20: Popfeed TV reviews/notes with text and dated TV logs, from every
  // account on the network (./popfeedStore.ts): pf_notes, pf_logs. New
  // tables only; filled by the network socket and the operator's backfill.
  POPFEED_MIGRATION,
];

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

export type Store = ReturnType<typeof openStore>;

/**
 * Opens (creating 0600 if needed) and migrates the database at `file`.
 * Throws on any failure; the caller decides to run without an appview.
 */
// How much of the file the checkpoint worker reads once at open, to warm the
// OS page cache off the event loop (production's file: ~36 MB).
const WARM_BYTES = 256 * 1024 * 1024;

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
  // First, so the pragmas below wait briefly rather than fail if the last
  // connection (a closing checkpoint worker) still holds the file.
  db.exec("PRAGMA busy_timeout = 250");
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA synchronous = NORMAL");
  // The log is checkpointed by a worker while writes go on, so it can grow
  // past SQLite's usual ~4 MB in a burst; cut it back to this when it
  // restarts from the top.
  db.exec("PRAGMA journal_size_limit = 8388608");
  // The app is the only writer, on one connection, so a lock can only come
  // from outside (e.g. a sqlite3 shell). Calls are synchronous and block the
  // event loop while they wait: give up fast and let the caller log it.
  db.exec("PRAGMA busy_timeout = 250");
  db.exec("PRAGMA foreign_keys = OFF");
  migrate(db);
  // WAL checkpoints in a worker thread, not inside a COMMIT on this one
  // (../sqliteCheckpointer.ts).
  const ckpt =
    file === ":memory:"
      ? null
      : createCheckpointer(db, file, { peakName: "appview.checkpointMaxMs", warmBytes: WARM_BYTES, warmPeakName: "appview.warmMs", log: (m, f) => console.warn(`[appview] ${m}`, f ?? {}) });
  return makeStore(db, file, ckpt);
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

function makeStore(db: DatabaseSync, file: string, ckpt: Checkpointer | null = null) {
  const cache = new Map<string, StatementSync>();
  const q = (sql: string): StatementSync => {
    let s = cache.get(sql);
    if (!s) {
      s = db.prepare(sql);
      cache.set(sql, s);
    }
    return s;
  };

  // Per account, a counter bumped by every record write in this process
  // (live, backfill, purge), so in-process caches over an account's rows
  // (src/lib/historySearch.ts) can tell they are stale without a query.
  // Not persisted: a new process starts every account at 0 with empty caches.
  const generations = new Map<string, number>();
  const bump = (did: string) => generations.set(did, (generations.get(did) ?? 0) + 1);

  let lastCounts: TableCounts | null = null;
  let countsInFlight: Promise<void> | null = null;

  let depth = 0;
  function tx<T>(fn: () => T, kind: TxKind = "other"): T {
    if (depth > 0) return fn();
    const started = msStart();
    db.exec("BEGIN IMMEDIATE");
    depth++;
    try {
      const out = fn();
      // Timed apart: an automatic WAL checkpoint (every ~1000 pages) runs
      // inside the COMMIT that crosses the line, and on a slow disk it is
      // the long part.
      const c = performance.now();
      db.exec("COMMIT");
      peak("appview.commitMaxMs", performance.now() - c);
      ckpt?.noteCommit();
      count("appview.writeTx");
      return out;
    } catch (err) {
      db.exec("ROLLBACK");
      count("appview.writeTxFailed");
      throw err;
    } finally {
      depth--;
      const ms = performance.now() - started;
      count("appview.writeTxMs", ms);
      peak("appview.writeTxMaxMs", ms);
      peak(`appview.writeTxMaxMs.${kind}`, ms);
    }
  }
  /** `tx` with a module's own kind as the default. */
  const txAs =
    (kind: TxKind): Tx =>
    <T,>(fn: () => T, k?: TxKind) =>
      tx(fn, k ?? kind);

  return {
    file,

    // Likes on notes and notifications (schema v14).
    ...socialStore(q, txAs("social")),
    // Replies on notes (schema v15).
    ...repliesStore(q, txAs("social")),
    // Show genres for History's genre filter (schema v17).
    ...showMetaStore(q, txAs("meta")),

    ...accountsStore(q),
    ...membersStore(q, txAs("members")),
    ...watchesStore(q),
    ...listsStore(q),
    ...favoritesStore(q),
    ...ratingsStore(q),
    ...privateNotesStore(q, txAs("notes")),
    ...friendNotesStore(q, txAs("friends")),
    ...followsStore(q),
    ...peopleHereStore(q),
    ...suggestionsStore(q, txAs("suggestions")),
    ...networkStore(q, txAs("network")),
    ...discoverStore(q, txAs("discover")),
    ...recordsStore(q, txAs("live"), bump),
    ...popfeedStore(q, txAs("popfeed"), bump),
    // The Popfeed backfill asks for a checkpoint after each transaction; the
    // worker already runs one after every commit, off this thread, so only
    // without it does this checkpoint here.
    popfeedCheckpoint(): void {
      if (ckpt?.state().active) return;
      q("PRAGMA wal_checkpoint(PASSIVE)").get();
    },

    schemaVersion(): number {
      return userVersion(db);
    },

    sqliteVersion(): string {
      return (db.prepare("SELECT sqlite_version() AS v").get() as { v: string }).v;
    },

    close(): void {
      ckpt?.close();
      db.close();
    },

    /**
     * The main tables' row counts for the metrics, without scanning them on
     * this thread: the checkpoint worker counts (a full scan of records is
     * ~5 ms here, ~100 ms on the production server, every sample), and this
     * answers the last result and asks for the next. Null until the first
     * one lands. Without the worker, counted here.
     */
    tableCountsSoon(): TableCounts | null {
      if (!ckpt?.state().active) return this.tableCounts();
      if (!countsInFlight) {
        const keys = Object.keys(TABLE_COUNT_SQL) as (keyof TableCounts)[];
        countsInFlight = ckpt.counts(keys.map((k) => TABLE_COUNT_SQL[k])).then((v) => {
          countsInFlight = null;
          if (v) lastCounts = Object.fromEntries(keys.map((k, i) => [k, v[i]])) as TableCounts;
        });
      }
      return lastCounts;
    },

    /** Resolves when no WAL checkpoint is running or due (checks). */
    checkpointIdle(): Promise<void> {
      return ckpt?.idle() ?? Promise.resolve();
    },

    // --- diagnostics -------------------------------------------------------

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

    /** See `generations` above: changes whenever any of the account's records does. */
    changeGeneration(did: string): number {
      return generations.get(did) ?? 0;
    },

    /** EXPLAIN QUERY PLAN for a statement (diagnostics/checks only). */
    explain(sql: string, ...args: (string | number | null)[]): string[] {
      return (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args) as { detail: string }[]).map(
        (r) => r.detail,
      );
    },
  };
}
