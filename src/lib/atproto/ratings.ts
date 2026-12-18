/**
 * Ratings on the PDS (record shape and keys: src/lib/ratings.ts). Always the
 * signed-in account's PUBLIC repo, whatever its diary mode: a rating is a
 * public record, as a favorite is (src/lib/atproto/favorites.ts). One record
 * per subject, so a write is one putRecord and a removal one deleteRecord.
 *
 * A session granted before ratings existed can't write the collection:
 * ReauthRequiredError before anything is written (the sheet asks for the
 * sign-in itself).
 *
 * Writes go through ./write (budget, metrics, appview write-through).
 */
import type { Agent } from "@atproto/api";
import { PUBLIC_REPO, deleteRecord, getRecord, listRecords, putRecord } from "./write.ts";
import { rkeyFromUri } from "./writeObserver.ts";
import { grantedScope } from "./listCopy.ts";
import { ReauthRequiredError, scopeCanRate } from "./scopes.ts";
import {
  RATING_COLLECTION,
  buildRatingRecord,
  ratingRkey,
  toRating,
  type Rating,
  type RatingInput,
  type RatingSubject,
} from "../ratings.ts";

// The PDS walk (readers' fallback before the index holds the account's
// ratings): 50 pages of 100 bounds a hostile repo.
const MAX_PAGES = 50;

/**
 * Whether this session may write ratings. App-password sessions can write
 * anything; a token whose scope can't be read is let through (the PDS
 * decides; its scope refusal gets the same answer).
 */
export async function sessionCanRate(agent: Agent): Promise<boolean> {
  const scope = await grantedScope(agent);
  if (scope === undefined || scope === null) return true;
  return scopeCanRate(scope);
}

/** The account's rating of one subject, straight from the PDS (null: none, or unusable). */
export async function getRatingRecord(
  agent: Agent,
  did: string,
  subject: RatingSubject,
): Promise<{ rating: Rating; value: Record<string, unknown> } | null> {
  const rkey = ratingRkey(subject);
  const rec = await getRecord(agent, PUBLIC_REPO, { repo: did, collection: RATING_COLLECTION, rkey });
  if (!rec) return null;
  const rating = toRating(rkey, rec.value);
  return rating ? { rating, value: rec.value } : null;
}

/**
 * Rates the subject (idempotent: same key, putRecord). `previous` is the
 * stored value when the caller already read it (its createdAt is kept);
 * undefined reads it here.
 */
export async function putRating(
  agent: Agent,
  did: string,
  subject: RatingSubject,
  input: RatingInput,
  previous?: Record<string, unknown> | null,
): Promise<{ rkey: string; record: Record<string, unknown> }> {
  if (!(await sessionCanRate(agent))) throw new ReauthRequiredError();
  const rkey = ratingRkey(subject);
  const prev = previous === undefined ? ((await getRatingRecord(agent, did, subject))?.value ?? null) : previous;
  const record = buildRatingRecord(subject, input, prev);
  await putRecord(agent, PUBLIC_REPO, { repo: did, collection: RATING_COLLECTION, rkey, record });
  return { rkey, record };
}

/** Clears the subject's rating (a no-op on the PDS when there is none). */
export async function deleteRating(agent: Agent, did: string, subject: RatingSubject): Promise<{ rkey: string }> {
  if (!(await sessionCanRate(agent))) throw new ReauthRequiredError();
  const rkey = ratingRkey(subject);
  await deleteRecord(agent, PUBLIC_REPO, { repo: did, collection: RATING_COLLECTION, rkey });
  return { rkey };
}

/** Every usable rating in the account's public repo (unordered). */
export async function listRatings(agent: Agent, did: string): Promise<Rating[]> {
  const out: Rating[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await listRecords(agent, PUBLIC_REPO, { repo: did, collection: RATING_COLLECTION, limit: 100, cursor });
    for (const r of res.records) {
      const rating = toRating(rkeyFromUri(r.uri), r.value);
      if (rating) out.push(rating);
    }
    cursor = res.cursor;
    if (!cursor || res.records.length === 0) break;
  }
  return out;
}
