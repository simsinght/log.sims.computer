/**
 * Custom lists on the PDS (src/lib/lists.ts has the model and the pure
 * transforms): the PDS read paths the appview readers fall back to, and the
 * writes (create, rename, delete a list; add or remove a show).
 *
 * Every write goes through ensureOwnLists first (./listCopy: a session
 * that can't write at.stim.tv.list* is asked to sign in again, and an
 * account's copy from Popfeed runs before its first list write), then the
 * write seam (src/lib/atproto/write.ts), so the account's write budget
 * applies (a guest's included) and the appview index is written through at
 * once. Lists and their items live in the public repo only, like the shelves.
 *
 * Item keys are derived from (list, show) ("<listRkey>-<tmdbId>",
 * customItemRkey), so "is this show on the list" is one getRecord, an add is
 * idempotent, and a remove deletes that one key.
 */
import type { Agent } from "@atproto/api";
import { getWorkDetail } from "@/lib/tmdb";
import { TV } from "@/lib/mediaType";
import {
  PUBLIC_REPO,
  createRecord as writeCreate,
  putRecord as writePut,
  deleteRecord as writeDelete,
  getRecord as seamGetRecord,
} from "@/lib/atproto/write";
import { invalidateListItems } from "@/lib/atproto/records";
import { ensureOwnLists, readListRecords } from "@/lib/atproto/listCopy";
import { noteIndexReadFailure, readyListStore } from "@/lib/appview/service";
import {
  LIST_COLLECTION,
  LIST_ITEM_COLLECTION,
  MAX_CUSTOM_LISTS,
  MAX_LIST_ITEMS,
  customItemRkey,
  customListItemRecord,
  customListRecord,
  isCustomListRecord,
  isShelfListType,
  itemTmdbId,
  listShowsOf,
  listUriFor,
  rkeyOf,
  toCustomListDetail,
  toCustomLists,
  toMemberships,
  validateListName,
  type CustomList,
  type CustomListDetail,
  type ListMembership,
  type ListRecordIn,
} from "@/lib/lists";

/** A refusal the routes answer with its status (400 bad input, 404, 409). */
export class ListError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "ListError";
    this.status = status;
  }
}

// rkeys are TIDs (13 base32 chars); anything else is not one of ours.
const RKEY = /^[a-z2-7]{13}$/;

export function isListRkey(raw: string): boolean {
  return RKEY.test(raw);
}

// --- PDS reads (the readers' fallback) ---------------------------------------
// The account's own records, or what its copy from Popfeed would write until
// that has run (./listCopy readListRecords).

async function pdsListsAndItems(agent: Agent, did: string): Promise<{ lists: ListRecordIn[]; items: ListRecordIn[] }> {
  const r = await readListRecords(agent, did);
  return { lists: r.lists, items: r.items.filter((it) => !isShelfListType(it.value.listType)) };
}

export async function getCustomLists(agent: Agent, did: string): Promise<CustomList[]> {
  const { lists, items } = await pdsListsAndItems(agent, did);
  return toCustomLists(lists, items);
}

export async function getCustomList(
  agent: Agent,
  did: string,
  rkey: string,
): Promise<CustomListDetail | null> {
  const { lists, items } = await pdsListsAndItems(agent, did);
  const list = lists.find((l) => rkeyOf(l.uri) === rkey) ?? null;
  return toCustomListDetail(list, items);
}

export async function getMemberships(
  agent: Agent,
  did: string,
  tmdbId: number,
): Promise<ListMembership[]> {
  const { lists, items } = await pdsListsAndItems(agent, did);
  return toMemberships(lists, items, tmdbId);
}

// The account's own records (after ensureOwnLists), for the writes' checks.
async function ownLists(agent: Agent, did: string): Promise<ListRecordIn[]> {
  return (await readListRecords(agent, did)).lists;
}

// --- writes --------------------------------------------------------------------

/** The list record, refused unless it is one of the account's custom lists. */
async function requireCustomList(agent: Agent, did: string, rkey: string) {
  if (!isListRkey(rkey)) throw new ListError("No such list.", 404);
  await ensureOwnLists(agent, did);
  const list = await seamGetRecord(agent, PUBLIC_REPO, {
    repo: did,
    collection: LIST_COLLECTION,
    rkey,
  });
  if (!list || !isCustomListRecord(list.value)) throw new ListError("No such list.", 404);
  return list;
}

function namesOf(lists: ListRecordIn[], except?: string): string[] {
  return lists
    .filter((l) => isCustomListRecord(l.value) && l.uri !== except)
    .map((l) => (typeof l.value.name === "string" ? l.value.name : ""));
}

export async function createList(
  agent: Agent,
  did: string,
  rawName: unknown,
): Promise<{ rkey: string; uri: string; name: string }> {
  await ensureOwnLists(agent, did);
  const lists = await ownLists(agent, did);
  const custom = lists.filter((l) => isCustomListRecord(l.value));
  const check = validateListName(rawName, namesOf(lists));
  if (!check.ok) throw new ListError(check.error, 400);
  if (custom.length >= MAX_CUSTOM_LISTS) {
    throw new ListError(`You have ${MAX_CUSTOM_LISTS} lists, the most tvlog keeps.`, 409);
  }
  const created = await writeCreate(agent, PUBLIC_REPO, {
    repo: did,
    collection: LIST_COLLECTION,
    record: customListRecord(check.name, new Date().toISOString()),
    validate: false,
  });
  return { rkey: rkeyOf(created.uri), uri: created.uri, name: check.name };
}

export async function renameList(
  agent: Agent,
  did: string,
  rkey: string,
  rawName: unknown,
): Promise<{ name: string }> {
  const list = await requireCustomList(agent, did, rkey);
  const lists = await ownLists(agent, did);
  const check = validateListName(rawName, namesOf(lists, list.uri));
  if (!check.ok) throw new ListError(check.error, 400);
  if (list.value.name === check.name) return { name: check.name };
  // Everything else the record holds (another client's fields) is kept.
  await writePut(agent, PUBLIC_REPO, {
    repo: did,
    collection: LIST_COLLECTION,
    rkey,
    record: { ...list.value, name: check.name },
    validate: false,
  });
  return { name: check.name };
}

/**
 * Deletes a custom list and every item on it: the items first (found by a
 * PDS scan, the authority, so none is left pointing at nothing), then the
 * list. A failure part way leaves the list with fewer items, never orphans;
 * deleting again finishes the job.
 */
export async function deleteList(
  agent: Agent,
  did: string,
  rkey: string,
): Promise<{ itemsDeleted: number }> {
  const list = await requireCustomList(agent, did, rkey);
  const items = (await readListRecords(agent, did)).items.filter((r) => r.value.listUri === list.uri);
  let itemsDeleted = 0;
  try {
    for (const it of items) {
      await writeDelete(agent, PUBLIC_REPO, {
        repo: did,
        collection: LIST_ITEM_COLLECTION,
        rkey: rkeyOf(it.uri),
      });
      itemsDeleted++;
    }
  } finally {
    invalidateListItems(did);
  }
  await writeDelete(agent, PUBLIC_REPO, { repo: did, collection: LIST_COLLECTION, rkey });
  return { itemsDeleted };
}

/** How many shows are on the list: the index when it is ready, else the PDS. */
async function itemsOnList(agent: Agent, did: string, listUri: string): Promise<ListRecordIn[]> {
  const store = readyListStore(did);
  if (store) {
    try {
      return store
        .customListItemRecords(did, listUri)
        .map((r) => ({ uri: `at://${did}/${LIST_ITEM_COLLECTION}/${r.rkey}`, value: r.value }));
    } catch (err) {
      noteIndexReadFailure(err);
    }
  }
  return (await readListRecords(agent, did)).items.filter((r) => r.value.listUri === listUri);
}

/** Adds a TV show to a custom list; nothing is written when it is already on it. */
export async function addShowToList(
  agent: Agent,
  did: string,
  rkey: string,
  show: { tmdbId: number; title: string },
): Promise<{ added: boolean }> {
  const list = await requireCustomList(agent, did, rkey);
  const itemRkey = customItemRkey(rkey, show.tmdbId);
  const already = await seamGetRecord(agent, PUBLIC_REPO, {
    repo: did,
    collection: LIST_ITEM_COLLECTION,
    rkey: itemRkey,
  });
  if (already && itemTmdbId(already.value) === show.tmdbId) return { added: false };
  const items = await itemsOnList(agent, did, list.uri);
  if (listShowsOf(items, list.uri).length >= MAX_LIST_ITEMS) {
    throw new ListError(`A list holds up to ${MAX_LIST_ITEMS} shows.`, 409);
  }

  // Display copies from TMDB (cached by the page the control is on). Without
  // TMDB (down, or a guest out of lookups) the show still goes on the list,
  // with the title the client sent.
  let display: Parameters<typeof customListItemRecord>[1] = {
    tmdbId: show.tmdbId,
    title: show.title,
  };
  try {
    const d = await getWorkDetail(TV, show.tmdbId);
    display = {
      tmdbId: show.tmdbId,
      title: d.title || show.title,
      imdbId: d.imdbId,
      posterUrl: d.posterUrl("w500"),
      backdropUrl: d.backdropUrl,
      releaseDate: d.releaseDate,
      genres: d.genres,
      mainCredit: d.mainCredit,
      mainCreditRole: d.mainCreditRole,
    };
  } catch {
    // keep the client's title
  }
  if (!display.title) throw new ListError("Missing title", 400);

  try {
    await writeCreate(agent, PUBLIC_REPO, {
      repo: did,
      collection: LIST_ITEM_COLLECTION,
      rkey: itemRkey,
      record: customListItemRecord(list.uri, display, new Date().toISOString()),
      validate: false,
    });
  } finally {
    invalidateListItems(did);
  }
  return { added: true };
}

/** Takes a show off a custom list (its one item there, at its key). */
export async function removeShowFromList(
  agent: Agent,
  did: string,
  rkey: string,
  tmdbId: number,
): Promise<{ removed: number }> {
  const listUri = listUriFor(did, rkey);
  await requireCustomList(agent, did, rkey);
  const itemRkey = customItemRkey(rkey, tmdbId);
  const fresh = await seamGetRecord(agent, PUBLIC_REPO, {
    repo: did,
    collection: LIST_ITEM_COLLECTION,
    rkey: itemRkey,
  });
  if (!fresh || fresh.value.listUri !== listUri || itemTmdbId(fresh.value) !== tmdbId) {
    return { removed: 0 };
  }
  try {
    await writeDelete(agent, PUBLIC_REPO, {
      repo: did,
      collection: LIST_ITEM_COLLECTION,
      rkey: itemRkey,
    });
  } finally {
    invalidateListItems(did);
  }
  return { removed: 1 };
}
