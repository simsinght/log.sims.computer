/**
 * Custom lists on the PDS (src/lib/lists.ts has the model and the pure
 * transforms; src/lib/listHomes.ts where a list lives): the owner's view
 * across every home, and the writes (create, rename, delete a list; add or
 * remove a show; move a list between homes).
 *
 * Every write goes through ensureOwnLists first (./listCopy: a session
 * that can't write at.stim.tv.list* is asked to sign in again, and the
 * account's three shelf list records are made before its first list write), then the
 * write seam (src/lib/atproto/write.ts), so the account's write budget
 * applies (a guest's included). A public list's writes reach the appview
 * index at once (write-through); a Friends or Private list's go to the
 * owner's in-memory copy only (src/lib/ownLists.ts), never the index.
 *
 * Item keys are derived from (list, show) ("<listRkey>-<tmdbId>",
 * customItemRkey), the same in every home, so "is this show on the list" is
 * one getRecord, an add is idempotent, a remove deletes that one key, and a
 * move is a copy at the same keys (./listMove.ts).
 */
import type { Agent } from "@atproto/api";
import { getWorkDetail } from "@/lib/tmdb";
import { TV } from "@/lib/mediaType";
import {
  applyWrites,
  createRecord as writeCreate,
  putRecord as writePut,
  deleteRecord as writeDelete,
  getRecord as seamGetRecord,
  listRecords,
  type BatchWrite,
} from "@/lib/atproto/write";
import { invalidateListItems } from "@/lib/atproto/records";
import { ensureOwnLists, grantedScope, readListRecords } from "@/lib/atproto/listCopy";
import { nextTid } from "@/lib/atproto/privateNotes";
import { allMemberDids, diarySpaceUri, ensureDiarySpace } from "@/lib/atproto/spaces";
import { scopeCanKeepListsIn } from "@/lib/atproto/scopes";
import { RateLimitedError, bulkAllowance } from "@/lib/atproto/writeBudget";
import { ensureFriendsSpaceFor } from "@/lib/friendsNotes/server";
import {
  homeDest,
  listHomeAccess,
  recordSpaceListWrite,
  spaceHomeRecords,
  type HomeAccess,
  type SpaceHome,
} from "@/lib/ownLists";
import { ListMoveError, moveList, movePoints, repairList, type HomeIO, type MoveProgress } from "@/lib/atproto/listMove";
import type { AppSession } from "@/lib/session";
import {
  LIST_COLLECTION,
  LIST_ITEM_COLLECTION,
  MAX_CUSTOM_LISTS,
  MAX_LIST_ITEMS,
  customItemRkey,
  customListItemRecord,
  customListRecord,
  isShelfListType,
  itemTmdbId,
  listShowsOf,
  listUriFor,
  rkeyOf,
  validateListName,
} from "@/lib/lists";
import { writeMove } from "@/lib/atproto/order";
import {
  canAddList,
  canAddShow,
  itemListRkey,
  resolveHomes,
  type HomeRecords,
  type ListAnomaly,
  type ListHome,
  type ResolvedList,
} from "@/lib/listHomes";
import { inRoot } from "@/lib/rootContext";
import { singleton } from "@/lib/singleton";
import { errName } from "@/lib/errors";

/** A refusal the routes answer with its status (400 bad input, 404, 409). */
export class ListError extends Error {
  readonly status: number;
  // Set when signing in again would let this through (Friends / Private on
  // a token without the list grants): the route says so in its body,
  // without the global reauth header, and the control offers the sign-in.
  readonly reauth?: "lists";
  constructor(message: string, status: number, reauth?: "lists") {
    super(message);
    this.name = "ListError";
    this.status = status;
    if (reauth) this.reauth = reauth;
  }
}

// rkeys are TIDs (13 base32 chars); anything else is not one of ours.
const RKEY = /^[a-z2-7]{13}$/;

export function isListRkey(raw: string): boolean {
  return RKEY.test(raw);
}

// --- the owner's view, every home ------------------------------------------------

/** The public repo's lists and custom items, from the PDS (or the copy plan until the copy has run). */
export async function pdsPublicRecords(agent: Agent, did: string): Promise<HomeRecords> {
  const r = await readListRecords(agent, did);
  return { home: "public", lists: r.lists, items: r.items.filter((it) => !isShelfListType(it.value.listType)) };
}

export interface OwnListView {
  resolved: ResolvedList[];
  anomalies: ListAnomaly[];
  /** Whether each space home could be read (false: its lists are missing from this view). */
  read: Record<SpaceHome, boolean>;
}

/**
 * The owner's custom lists across every home: `pub` (the public repo, from
 * the index or the PDS) plus the space homes (src/lib/ownLists.ts). A list
 * left in two homes by a cut-short move shows once, in the narrower home,
 * and is settled in the background (repair).
 */
export async function ownListView(agent: Agent, did: string, pub: HomeRecords): Promise<OwnListView> {
  const [friends, priv] = await Promise.all([
    spaceHomeRecords(agent, did, "friends"),
    spaceHomeRecords(agent, did, "private"),
  ]);
  const { lists, anomalies } = resolveHomes([
    pub,
    { home: "friends", lists: friends.lists, items: friends.items },
    { home: "private", lists: priv.lists, items: priv.items },
  ]);
  if (anomalies.length > 0) scheduleRepair(agent, did, anomalies);
  return { resolved: lists, anomalies, read: { friends: friends.ok, private: priv.ok } };
}

async function viewForWrite(agent: Agent, did: string): Promise<OwnListView> {
  await ensureOwnLists(agent, did);
  return ownListView(agent, did, await pdsPublicRecords(agent, did));
}

// --- moves in progress, and repairs ---------------------------------------------

interface MoveJob {
  to: ListHome;
  from: ListHome;
  state: "running" | "done" | "failed";
  progress: MoveProgress | null;
  error: string | null;
  finishedAt: number | null;
  promise: Promise<void>;
}

interface Globals {
  jobs: Map<string, MoveJob>;
  repairing: Map<string, Promise<void>>;
}
const S: Globals = singleton("__tvlogListMoves", (): Globals => ({ jobs: new Map(), repairing: new Map() }));

const JOB_KEEP_MS = 5 * 60_000;

function jobKey(did: string, rkey: string): string {
  return `${did} ${rkey}`;
}

function moving(did: string, rkey: string): boolean {
  return S.jobs.get(jobKey(did, rkey))?.state === "running";
}

function assertNotMoving(did: string, rkey: string): void {
  if (moving(did, rkey)) throw new ListError("This list is moving. Try again in a moment.", 409);
}

/** The move/repair I/O over the write seam, for `did`'s own repo and spaces. */
export function homeIO(agent: Agent, did: string): HomeIO {
  const after = (home: ListHome, writes: { collection: string; rkey: string; value?: Record<string, unknown> }[]) => {
    if (home === "public") invalidateListItems(did);
    else for (const w of writes) recordSpaceListWrite(did, home, w.collection, w.rkey, w.value ?? null);
  };
  return {
    async getList(home, rkey) {
      const r = await seamGetRecord(agent, homeDest(did, home), { repo: did, collection: LIST_COLLECTION, rkey });
      return r?.value ?? null;
    },
    async items(home, listRkey) {
      const out: { rkey: string; value: Record<string, unknown> }[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 500; page++) {
        let res;
        try {
          res = await listRecords(agent, homeDest(did, home), {
            repo: did,
            collection: LIST_ITEM_COLLECTION,
            limit: 100,
            cursor,
          });
        } catch (err) {
          // A space never written to holds nothing.
          if (home !== "public" && /SpaceNotFound|RepoNotFound/i.test(String((err as { error?: string })?.error ?? ""))) {
            return out;
          }
          throw err;
        }
        for (const r of res.records) {
          if (itemListRkey(r.value) === listRkey) out.push({ rkey: rkeyOf(r.uri), value: r.value });
        }
        cursor = res.cursor;
        if (!cursor || res.records.length === 0) break;
      }
      return out;
    },
    async create(home, writes) {
      if (writes.length === 0) return;
      const batch: BatchWrite[] = writes.map((w) => ({ op: "create", ...w }));
      await applyWrites(agent, homeDest(did, home), { repo: did, writes: batch, validate: false });
      after(home, writes);
    },
    async remove(home, writes) {
      if (writes.length === 0) return;
      const batch: BatchWrite[] = writes.map((w) => ({ op: "delete", ...w }));
      await applyWrites(agent, homeDest(did, home), { repo: did, writes: batch, validate: false });
      after(home, writes);
    },
  };
}

/** Whether this token may write every home `homes` names (app passwords: the PDS decides). */
async function mayWriteHomes(agent: Agent, did: string, homes: readonly ListHome[]): Promise<boolean> {
  const scope = await grantedScope(agent);
  if (typeof scope !== "string") return true;
  return homes.every((h) => h === "public" || scopeCanKeepListsIn(scope, did, h));
}

/** Settles lists a cut-short move left in two homes, in the background (one run per owner). */
function scheduleRepair(agent: Agent, did: string, anomalies: ListAnomaly[]): void {
  if (S.repairing.has(did)) return;
  const p = inRoot(async () => {
    for (const a of anomalies) {
      if (moving(did, a.rkey)) continue;
      if (!(await mayWriteHomes(agent, did, [a.home, ...a.extraLists, ...a.strayItems]))) continue;
      try {
        const r = await repairList(homeIO(agent, did), a);
        console.info("[lists] repaired a list left in two homes", { copied: r.copied, removed: r.removed });
      } catch (err) {
        console.warn("[lists] repair failed; next visit tries again", { error: errName(err) });
      }
    }
  });
  const tracked = p.catch(() => {}).finally(() => S.repairing.delete(did));
  S.repairing.set(did, tracked);
}

// --- writes --------------------------------------------------------------------

/** The list, refused unless it is one of the account's custom lists (in any home). */
async function requireCustomList(agent: Agent, did: string, rkey: string): Promise<{ view: OwnListView; list: ResolvedList }> {
  if (!isListRkey(rkey)) throw new ListError("No such list.", 404);
  const view = await viewForWrite(agent, did);
  const list = view.resolved.find((l) => l.rkey === rkey);
  if (!list) throw new ListError("No such list.", 404);
  return { view, list };
}

function namesOf(resolved: readonly ResolvedList[], exceptRkey?: string): string[] {
  return resolved
    .filter((l) => l.rkey !== exceptRkey)
    .map((l) => (typeof l.list.value.name === "string" ? l.list.value.name : ""));
}

const REFUSALS: Record<SpaceHome, Record<Exclude<HomeAccess, "ok">, string>> = {
  friends: {
    reauth: "Friends lists need a new sign-in. Nothing was changed.",
    unavailable: "Friends lists aren't available with this sign-in. Nothing was changed.",
  },
  private: {
    reauth: "Private lists need a new sign-in. Nothing was changed.",
    unavailable: "Private lists aren't available with this sign-in. Nothing was changed.",
  },
};

export const DIARY_HAS_MEMBERS =
  "Your diary space has members, who could read a private list there. Nothing was changed.";

/**
 * Before writing a list into a space home: this session may (else a 409
 * ListError, with `reauth` when a new sign-in would help), and the space
 * exists. Private also needs a diary space nobody else reads.
 */
async function prepareHome(agent: Agent, did: string, home: ListHome, session: AppSession): Promise<void> {
  if (home === "public") return;
  const access = (await listHomeAccess(agent, session))[home];
  if (access !== "ok") throw new ListError(REFUSALS[home][access], 409, access === "reauth" ? "lists" : undefined);
  if (home === "friends") {
    await ensureFriendsSpaceFor(agent, did);
    return;
  }
  await ensureDiarySpace(agent, did);
  const { dids } = await allMemberDids(agent, diarySpaceUri(did), 200);
  if (dids.some((d) => d !== did)) throw new ListError(DIARY_HAS_MEMBERS, 409);
}

export async function createList(
  agent: Agent,
  did: string,
  rawName: unknown,
  home: ListHome = "public",
  session?: AppSession,
): Promise<{ rkey: string; uri: string; name: string; home: ListHome }> {
  const view = await viewForWrite(agent, did);
  const check = validateListName(rawName, namesOf(view.resolved));
  if (!check.ok) throw new ListError(check.error, 400);
  if (!canAddList(view.resolved)) {
    throw new ListError(`You have ${MAX_CUSTOM_LISTS} lists, the most tvlog keeps.`, 409);
  }
  if (home !== "public") {
    if (!session) throw new ListError(REFUSALS[home].unavailable, 409);
    await prepareHome(agent, did, home, session);
  }
  const record = customListRecord(check.name, new Date().toISOString());
  // A public list keeps the PDS's own TID; a space one gets ours (the
  // space API is given the key).
  const created = await writeCreate(agent, homeDest(did, home), {
    repo: did,
    collection: LIST_COLLECTION,
    record,
    validate: false,
    ...(home === "public" ? {} : { rkey: nextTid() }),
  });
  const rkey = rkeyOf(created.uri);
  if (home !== "public") recordSpaceListWrite(did, home, LIST_COLLECTION, rkey, record);
  return { rkey, uri: listUriFor(did, rkey), name: check.name, home };
}

export async function renameList(
  agent: Agent,
  did: string,
  rkey: string,
  rawName: unknown,
): Promise<{ name: string }> {
  const { view, list } = await requireCustomList(agent, did, rkey);
  assertNotMoving(did, rkey);
  const check = validateListName(rawName, namesOf(view.resolved, rkey));
  if (!check.ok) throw new ListError(check.error, 400);
  if (list.list.value.name === check.name) return { name: check.name };
  // Everything else the record holds (another client's fields) is kept.
  const record = { ...list.list.value, name: check.name };
  await writePut(agent, homeDest(did, list.home), {
    repo: did,
    collection: LIST_COLLECTION,
    rkey,
    record,
    validate: false,
  });
  if (list.home !== "public") recordSpaceListWrite(did, list.home, LIST_COLLECTION, rkey, record);
  return { name: check.name };
}

function homesOf(view: OwnListView, list: ResolvedList): ListHome[] {
  const a = view.anomalies.find((x) => x.rkey === list.rkey);
  return [list.home, ...(a?.extraLists ?? []), ...(a?.strayItems ?? [])];
}

/**
 * Deletes a custom list and every item on it, in every home that holds any
 * of it: the items first (found by a PDS scan, the authority, so none is
 * left pointing at nothing), then the list. A failure part way leaves the
 * list with fewer items, never orphans; deleting again finishes the job.
 */
export async function deleteList(
  agent: Agent,
  did: string,
  rkey: string,
): Promise<{ itemsDeleted: number }> {
  const { view, list } = await requireCustomList(agent, did, rkey);
  assertNotMoving(did, rkey);
  const io = homeIO(agent, did);
  let itemsDeleted = 0;
  const homes = homesOf(view, list);
  for (const home of homes) {
    const items = await io.items(home, rkey);
    for (let i = 0; i < items.length; i += 100) {
      const part = items.slice(i, i + 100);
      await io.remove(home, part.map((r) => ({ collection: LIST_ITEM_COLLECTION, rkey: r.rkey })));
      itemsDeleted += part.length;
    }
  }
  for (const home of homes) {
    if (await io.getList(home, rkey)) {
      await writeDelete(agent, homeDest(did, home), { repo: did, collection: LIST_COLLECTION, rkey });
      if (home !== "public") recordSpaceListWrite(did, home, LIST_COLLECTION, rkey, null);
    }
  }
  return { itemsDeleted };
}

/** Adds a TV show to a custom list; nothing is written when it is already on it. */
export async function addShowToList(
  agent: Agent,
  did: string,
  rkey: string,
  show: { tmdbId: number; title: string },
): Promise<{ added: boolean }> {
  const { list } = await requireCustomList(agent, did, rkey);
  assertNotMoving(did, rkey);
  const dest = homeDest(did, list.home);
  const itemRkey = customItemRkey(rkey, show.tmdbId);
  const already = await seamGetRecord(agent, dest, {
    repo: did,
    collection: LIST_ITEM_COLLECTION,
    rkey: itemRkey,
  });
  if (already && itemTmdbId(already.value) === show.tmdbId) return { added: false };
  if (!canAddShow(list)) {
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

  const record = customListItemRecord(listUriFor(did, rkey), display, new Date().toISOString());
  try {
    await writeCreate(agent, dest, {
      repo: did,
      collection: LIST_ITEM_COLLECTION,
      rkey: itemRkey,
      record,
      validate: false,
    });
    if (list.home !== "public") recordSpaceListWrite(did, list.home, LIST_ITEM_COLLECTION, itemRkey, record);
  } finally {
    if (list.home === "public") invalidateListItems(did);
  }
  return { added: true };
}

/** Takes a show off a custom list (its one item there, at its key, in whichever home holds it). */
export async function removeShowFromList(
  agent: Agent,
  did: string,
  rkey: string,
  tmdbId: number,
): Promise<{ removed: number }> {
  const listUri = listUriFor(did, rkey);
  const { view, list } = await requireCustomList(agent, did, rkey);
  assertNotMoving(did, rkey);
  const itemRkey = customItemRkey(rkey, tmdbId);
  let removed = 0;
  for (const home of homesOf(view, list)) {
    const dest = homeDest(did, home);
    const fresh = await seamGetRecord(agent, dest, {
      repo: did,
      collection: LIST_ITEM_COLLECTION,
      rkey: itemRkey,
    });
    if (!fresh || fresh.value.listUri !== listUri || itemTmdbId(fresh.value) !== tmdbId) continue;
    try {
      await writeDelete(agent, dest, { repo: did, collection: LIST_ITEM_COLLECTION, rkey: itemRkey });
      if (home !== "public") recordSpaceListWrite(did, home, LIST_ITEM_COLLECTION, itemRkey, null);
    } finally {
      if (home === "public") invalidateListItems(did);
    }
    removed = 1;
  }
  return { removed };
}

/**
 * Moves one show on a custom list (src/lib/ordering.ts): the list's current
 * order re-read across its homes (as every list write does), the
 * position(s) computed here and written to the list's home.
 */
export async function moveShowInList(
  agent: Agent,
  did: string,
  rkey: string,
  req: { key: string; after: string | null; before: string | null },
): Promise<{ order: string[]; written: number; recomputed: boolean; positioned: number }> {
  const { list } = await requireCustomList(agent, did, rkey);
  assertNotMoving(did, rkey);
  const shows = listShowsOf(list.items, listUriFor(did, rkey));
  const values = new Map(list.items.map((it) => [rkeyOf(it.uri), it.value]));
  const rkeyBy = new Map(shows.map((s) => [String(s.tmdbId), s.rkey ?? customItemRkey(rkey, s.tmdbId)]));
  const dest = homeDest(did, list.home);
  try {
    const r = await writeMove(
      agent,
      dest,
      did,
      LIST_ITEM_COLLECTION,
      {
        entries: shows.map((s) => ({ key: String(s.tmdbId), position: s.position })),
        value: (k) => values.get(rkeyBy.get(k) ?? "") ?? null,
      },
      req,
      (k) => rkeyBy.get(k) ?? customItemRkey(rkey, k),
    );
    if (list.home !== "public") {
      for (const w of r.writes) recordSpaceListWrite(did, list.home, LIST_ITEM_COLLECTION, w.rkey, w.value);
    }
    return { order: r.order, written: r.written, recomputed: r.recomputed, positioned: r.positioned };
  } finally {
    if (list.home === "public") invalidateListItems(did);
  }
}

// --- changing a list's home ---------------------------------------------------

export interface MoveState {
  home: ListHome;
  state: "idle" | "running" | "done" | "failed";
  progress: MoveProgress | null;
  error: string | null;
}

/** Where a move of `rkey` stands (this process), for the list page's progress line. */
export function moveState(did: string, rkey: string): Omit<MoveState, "home"> & { to: ListHome | null; from: ListHome | null } {
  const j = S.jobs.get(jobKey(did, rkey));
  if (!j) return { state: "idle", progress: null, error: null, to: null, from: null };
  return { state: j.state, progress: j.progress, error: j.error, to: j.to, from: j.from };
}

function pruneJobs(): void {
  const now = Date.now();
  for (const [k, j] of S.jobs) if (j.finishedAt !== null && now - j.finishedAt > JOB_KEEP_MS) S.jobs.delete(k);
}

/**
 * Moves list `rkey` to `to` (./listMove.ts). Refuses (ListError) a home
 * this session can't use, with `reauth` when a new sign-in would help, and
 * never makes the list public instead. Starts the move and resolves once it
 * finishes or `waitMs` has passed (then it carries on; moveState reports
 * its progress). A move already running for the list is joined, not
 * started twice.
 */
export async function setListHome(
  agent: Agent,
  did: string,
  rkey: string,
  to: ListHome,
  session: AppSession,
  waitMs = 6_000,
): Promise<MoveState> {
  pruneJobs();
  const k = jobKey(did, rkey);
  const running = S.jobs.get(k);
  if (running?.state === "running") {
    if (running.to !== to) throw new ListError("This list is moving. Try again in a moment.", 409);
  } else {
    let { view, list } = await requireCustomList(agent, did, rkey);
    if (view.anomalies.some((a) => a.rkey === rkey)) {
      // Left in two homes by an earlier move: let the repair settle it
      // first, so the two never write the same list at once.
      await S.repairing.get(did);
      ({ view, list } = await requireCustomList(agent, did, rkey));
      if (view.anomalies.some((a) => a.rkey === rkey)) {
        throw new ListError("This list is still being tidied up from an earlier move. Try again in a moment.", 409);
      }
    }
    if (list.home === to) return { home: to, state: "done", progress: null, error: null };
    if (!(await mayWriteHomes(agent, did, [list.home]))) {
      const h = list.home as SpaceHome;
      throw new ListError(REFUSALS[h].reauth, 409, "lists");
    }
    await prepareHome(agent, did, to, session);
    // Fail before writing anything when the account's write budget can't
    // cover the whole move.
    const points = movePoints(list.items.length);
    const allowance = bulkAllowance(did);
    if (allowance.points < points) throw new RateLimitedError(allowance.until);
    const job: MoveJob = {
      to,
      from: list.home,
      state: "running",
      progress: null,
      error: null,
      finishedAt: null,
      promise: Promise.resolve(),
    };
    S.jobs.set(k, job);
    job.promise = inRoot(async () => {
      try {
        const r = await moveList(homeIO(agent, did), {
          rkey,
          from: list.home,
          to,
          onProgress: (p) => {
            job.progress = p;
          },
        });
        job.state = "done";
        console.info("[lists] list moved", {
          from: job.from,
          to,
          items: r.status === "moved" ? r.items : 0,
          leftovers: r.leftovers,
        });
      } catch (err) {
        job.state = "failed";
        job.error =
          err instanceof ListMoveError
            ? err.message
            : "Couldn't move the list, so it stays where it was. Try again in a moment.";
        console.warn("[lists] list move failed", {
          from: job.from,
          to,
          leftover: err instanceof ListMoveError ? err.leftover : null,
          error: errName((err as { cause?: unknown })?.cause ?? err),
        });
      } finally {
        job.finishedAt = Date.now();
      }
    });
  }
  const job = S.jobs.get(k)!;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([job.promise, new Promise<void>((r) => (timer = setTimeout(r, waitMs)))]);
  clearTimeout(timer);
  const home = job.state === "done" ? job.to : job.from;
  return { home, state: job.state, progress: job.progress, error: job.error };
}
