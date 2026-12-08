/**
 * Favorites on the PDS (record shape and keys: src/lib/favorites.ts). Always
 * the signed-in account's PUBLIC repo, whatever its diary mode: a favorite is
 * a public record in v1, also for an account whose diary is in a space.
 *
 * Writes go through ./write (budget, metrics, appview write-through).
 */
import type { Agent } from "@atproto/api";
import { PUBLIC_REPO, deleteRecord, listRecords, putRecord } from "./write.ts";
import { rkeyFromUri } from "./writeObserver.ts";
import {
  FAVORITE_COLLECTION,
  buildFavoriteRecord,
  byNewest,
  favoriteRkey,
  toFavorite,
  type Favorite,
  type FavoriteSubject,
} from "../favorites.ts";

// Favorites are few; 10 pages of 100 is far more than anyone keeps, and
// stops a hostile repo from turning a page render into a long walk.
const MAX_PAGES = 10;

/** Marks the subject a favorite (idempotent: same key, putRecord). */
export async function putFavorite(
  agent: Agent,
  did: string,
  subject: FavoriteSubject,
  meta: { title?: string | null; posterUrl?: string | null },
): Promise<{ rkey: string }> {
  const rkey = favoriteRkey(subject);
  await putRecord(agent, PUBLIC_REPO, {
    repo: did,
    collection: FAVORITE_COLLECTION,
    rkey,
    record: buildFavoriteRecord(subject, meta),
  });
  return { rkey };
}

/** Removes the favorite (a no-op on the PDS when there is none). */
export async function deleteFavorite(
  agent: Agent,
  did: string,
  subject: FavoriteSubject,
): Promise<{ rkey: string }> {
  const rkey = favoriteRkey(subject);
  await deleteRecord(agent, PUBLIC_REPO, { repo: did, collection: FAVORITE_COLLECTION, rkey });
  return { rkey };
}

/** Every usable favorite in the account's repo, newest first. */
export async function listFavorites(agent: Agent, did: string): Promise<Favorite[]> {
  const out: Favorite[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await listRecords(agent, PUBLIC_REPO, {
      repo: did,
      collection: FAVORITE_COLLECTION,
      limit: 100,
      cursor,
    });
    for (const r of res.records) {
      const f = toFavorite(rkeyFromUri(r.uri), r.value);
      if (f) out.push(f);
    }
    cursor = res.cursor;
    if (!cursor || res.records.length === 0) break;
  }
  return out.sort(byNewest);
}
