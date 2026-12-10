/**
 * Favorites on the PDS (record shapes, keys and collections:
 * src/lib/favorites.ts). Always the signed-in account's PUBLIC repo,
 * whatever its diary mode: a favorite is a public record in v1, also for an
 * account whose diary is in a space.
 *
 * Shows go to at.stim.tv.favorite, seasons and episodes to their own
 * collections (December 2026). A session granted before the split can still
 * favorite shows; a season or episode needs the new grant (scopes.ts
 * scopeCanFavoriteKinds), else ReauthRequiredError (the heart asks for the
 * sign-in itself).
 *
 * Writes go through ./write (budget, metrics, appview write-through).
 */
import type { Agent } from "@atproto/api";
import { PUBLIC_REPO, applyWrites, deleteRecord, listRecords, putRecord, type BatchWrite } from "./write.ts";
import { rkeyFromUri } from "./writeObserver.ts";
import { grantedScope } from "./listCopy.ts";
import { ReauthRequiredError, scopeCanFavoriteKinds } from "./scopes.ts";
import {
  FAVORITE_COLLECTION,
  FAVORITE_COLLECTIONS,
  buildFavoriteRecord,
  byOrder,
  dedupeFavorites,
  favoriteCollection,
  favoriteKind,
  favoriteRkey,
  isLegacyFavorite,
  toFavorite,
  type Favorite,
  type FavoriteKind,
  type FavoriteSubject,
} from "../favorites.ts";

// The PDS walk (the reader's fallback until the index has the account, and
// the order route's fallback), per collection: favorite episodes can run to
// thousands; 50 pages of 100 bounds a hostile repo.
const MAX_PAGES = 50;

/**
 * Whether this session may write season and episode favorites. App-password
 * sessions can write anything; a token whose scope can't be read is let
 * through (the PDS decides; its scope refusal gets the same answer).
 */
export async function sessionCanFavoriteKinds(agent: Agent): Promise<boolean> {
  const scope = await grantedScope(agent);
  if (scope === undefined || scope === null) return true;
  return scopeCanFavoriteKinds(scope);
}

/** Marks the subject a favorite (idempotent: same key, putRecord), in its kind's collection. */
export async function putFavorite(
  agent: Agent,
  did: string,
  subject: FavoriteSubject,
  meta: { title?: string | null; posterUrl?: string | null },
): Promise<{ rkey: string }> {
  const kind = favoriteKind(subject);
  if (kind !== "show" && !(await sessionCanFavoriteKinds(agent))) throw new ReauthRequiredError();
  const rkey = favoriteRkey(subject);
  await putRecord(agent, PUBLIC_REPO, {
    repo: did,
    collection: favoriteCollection(kind),
    rkey,
    record: buildFavoriteRecord(subject, meta),
  });
  return { rkey };
}

/**
 * Removes the favorite: its record in its kind's collection and, for a
 * season or episode, a legacy copy in at.stim.tv.favorite (each a no-op on
 * the PDS when absent). A session without the season/episode grant can
 * still remove a legacy one.
 */
export async function deleteFavorite(
  agent: Agent,
  did: string,
  subject: FavoriteSubject,
): Promise<{ rkey: string }> {
  const kind = favoriteKind(subject);
  const rkey = favoriteRkey(subject);
  if (kind !== "show") {
    await deleteRecord(agent, PUBLIC_REPO, { repo: did, collection: FAVORITE_COLLECTION, rkey });
    if (!(await sessionCanFavoriteKinds(agent))) return { rkey };
  }
  await deleteRecord(agent, PUBLIC_REPO, { repo: did, collection: favoriteCollection(kind), rkey });
  return { rkey };
}

export interface FavoriteRecord {
  favorite: Favorite;
  value: Record<string, unknown>;
}

async function walk(agent: Agent, did: string, collection: string): Promise<FavoriteRecord[]> {
  const out: FavoriteRecord[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await listRecords(agent, PUBLIC_REPO, { repo: did, collection, limit: 100, cursor });
    for (const r of res.records) {
      const f = toFavorite(rkeyFromUri(r.uri), r.value, collection);
      if (f) out.push({ favorite: f, value: r.value });
    }
    cursor = res.cursor;
    if (!cursor || res.records.length === 0) break;
  }
  return out;
}

/**
 * The account's usable favorites of `kinds` with their raw values, in
 * display order (byOrder; callers split by kind), from every collection
 * those kinds need (legacy records in at.stim.tv.favorite included, deduped).
 */
export async function listFavoriteRecords(
  agent: Agent,
  did: string,
  kinds: readonly FavoriteKind[] = ["show", "season", "episode"],
): Promise<FavoriteRecord[]> {
  // at.stim.tv.favorite is always read: it holds the shows and any legacy kind.
  const collections = FAVORITE_COLLECTIONS.filter(
    (c) => c === FAVORITE_COLLECTION || kinds.some((k) => favoriteCollection(k) === c),
  );
  const all = (await Promise.all(collections.map((c) => walk(agent, did, c)))).flat();
  return dedupeFavorites(all.filter((r) => kinds.includes(favoriteKind(r.favorite)))).sort((a, b) =>
    byOrder(a.favorite, b.favorite),
  );
}

/** Every usable favorite in the account's repo, in display order (byOrder). */
export async function listFavorites(agent: Agent, did: string): Promise<Favorite[]> {
  return (await listFavoriteRecords(agent, did)).map((r) => r.favorite);
}

// --- the one-time move of legacy season/episode favorites ------------------------

/** The appview's name for it (account_migrations). */
export const FAVORITES_SPLIT_MIGRATION = "favorites-split-2026-12";

/** Records one batch moves (a create + a delete each). */
export const SPLIT_BATCH = 50;
/** Records one run moves at most; the rest go on a later run. */
export const SPLIT_MAX_PER_RUN = 1000;

/**
 * Pure: the writes that move `legacy` (season/episode favorites found in
 * at.stim.tv.favorite) to their new collections: for each, a create in the
 * new collection (unless `existing` already has that key there, from an
 * earlier cut-short run) and the delete of the old record, in batches of
 * SPLIT_BATCH records (a record's create and delete in the same batch, so
 * on the public repo it moves whole or not at all).
 */
export function planFavoritesSplit(
  legacy: readonly FavoriteRecord[],
  existing: ReadonlySet<string>,
): BatchWrite[][] {
  const batches: BatchWrite[][] = [];
  for (let i = 0; i < legacy.length; i += SPLIT_BATCH) {
    const batch: BatchWrite[] = [];
    for (const r of legacy.slice(i, i + SPLIT_BATCH)) {
      const collection = favoriteCollection(favoriteKind(r.favorite));
      if (!existing.has(`${collection}/${r.favorite.rkey}`)) {
        batch.push({ op: "create", collection, rkey: r.favorite.rkey, value: { ...r.value, $type: collection } });
      }
      batch.push({ op: "delete", collection: FAVORITE_COLLECTION, rkey: r.favorite.rkey });
    }
    batches.push(batch);
  }
  return batches;
}

/**
 * Moves the account's legacy season/episode favorites (in
 * at.stim.tv.favorite) to at.stim.tv.favoriteSeason / .favoriteEpisode:
 * copy (same key, same fields), then delete the old record. Idempotent: a
 * run cut short leaves some moved and some not, and the next run finishes
 * (a copy already there is not written again). Needs the new grant (else
 * "no-grant", nothing written). Bounded to SPLIT_MAX_PER_RUN per run
 * ("partial": run again).
 */
export async function migrateLegacyFavorites(
  agent: Agent,
  did: string,
): Promise<{ status: "done" | "no-grant" | "partial"; moved: number }> {
  if (!(await sessionCanFavoriteKinds(agent))) return { status: "no-grant", moved: 0 };
  const [legacyAll, seasons, episodes] = await Promise.all(FAVORITE_COLLECTIONS.map((c) => walk(agent, did, c)));
  const legacy = legacyAll.filter((r) => isLegacyFavorite(r.favorite));
  const existing = new Set([...seasons, ...episodes].map((r) => `${r.favorite.collection}/${r.favorite.rkey}`));
  const now = legacy.slice(0, SPLIT_MAX_PER_RUN);
  let moved = 0;
  for (const batch of planFavoritesSplit(now, existing)) {
    await applyWrites(agent, PUBLIC_REPO, { repo: did, writes: batch, validate: false });
    moved += batch.filter((w) => w.op === "delete").length;
  }
  return { status: legacy.length > now.length ? "partial" : "done", moved };
}
