/**
 * Private notes: the note text of a public-repo log kept in the account's
 * diary space as an at.stim.tv.note under the log's own rkey, while the
 * public at.stim.tv.log carries no `note`. Routing (./routing.ts, NotesRoute)
 * decides when; this module does the writes, in the order that keeps a
 * private note private whatever fails:
 *
 *  - create: the caller picks the log's rkey (nextTid), the space note is
 *    written FIRST, then the public writes, without the note. A failed space
 *    write aborts before anything public is written. A failed public write
 *    removes the just-written note again (best effort; an orphan note is
 *    never shown, readers only overlay notes onto logs that exist).
 *  - edit: the space note is written (or, to clear, deleted) first; only then
 *    is the public log rewritten, and a public `note` it still carried from
 *    before is dropped from it (copies already served can't be recalled).
 *  - delete: the public log goes first, then its note (best effort).
 *  - a note the owner moves (Public / Private on the note itself, LogEdit
 *    visibility): to private, the space note is written first and only then
 *    is the public `note` dropped; to public, the space note is deleted
 *    first and then the text goes on the public log, which, if it fails,
 *    puts the space note back. Either way a failure leaves both homes as
 *    they were.
 *
 * The note never falls back to the public record. A note the account wrote
 * while notes were private stays private when the setting is turned off:
 * editing it keeps it in the space (when this session can reach the space;
 * see editLog).
 *
 * Standalone-loadable (relative .ts imports only) so
 * scripts/private-notes-check.ts can drive it with a fake agent.
 */
import type { Agent } from "@atproto/api";
import {
  deleteRecord,
  getRecord,
  listRecords,
  putRecord,
  type WriteDestination,
} from "./write.ts";
import { rkeyFromUri } from "./writeObserver.ts";
import { isRateLimitedError, now as budgetNow, sleep as budgetSleep } from "./writeBudget.ts";

export const NOTE_COLLECTION = "at.stim.tv.note";
// Duplicated from records.ts (it can't load standalone); the check asserts
// they stay equal.
export const LOG_COLLECTION = "at.stim.tv.log";

const MAX_PAGES = 500;

/** A user-facing failure: nothing (or nothing more) was written. */
export class PrivateNoteError extends Error {
  status: number;
  // Set when signing in again (the spaces client, the newer grant) would let
  // this write through: the route says so in its body, WITHOUT the global
  // reauth header, and the editor offers the sign-in at the point of use.
  reauth?: "friends" | "private";
  constructor(message: string, status = 503) {
    super(message);
    this.name = "PrivateNoteError";
    this.status = status;
  }
}

export const SPACE_WRITE_FAILED =
  "Couldn't save your note to your private space, so nothing was saved. " +
  "Your note was not made public. Try again in a moment; if it keeps " +
  "failing, turn private notes off and on again in Settings.";

// --- routing -------------------------------------------------------------------

export const NOTES_UNAVAILABLE_MESSAGE =
  "Couldn't check where your notes are kept, so the note wasn't saved. " +
  "Try again in a moment.";
export const NOTES_APP_PASSWORD_MESSAGE =
  "Your notes are private, and app passwords can't reach them. Sign in " +
  "with your handle to add or edit notes.";

/**
 * Where a PUBLIC-REPO diary's notes go (routing.ts NotesRoute), from the
 * account's mode and this session. `space` is the account's diary space URI.
 * Null means "refuse the whole diary": the mode couldn't be read, was never
 * read before, and the account's setup called for spaces at sign-in
 * (spacesIntent), so it chose a space for something and we can't tell what.
 */
export function repoNotesRoute(
  mode: { noteVisibility: "public" | "friends" | "private"; verified: boolean },
  session: {
    method?: string;
    oauthClient?: string;
    spacesIntent?: boolean;
    spacesCapable?: boolean;
    spacesUnauthorized?: boolean;
  },
  space: string,
  friends?: FriendsRoute,
  pdsSupport: SpacesSupportAnswer = "unknown",
): NotesRoute | null {
  // Refuse while the mode is unknown only for an account whose own setup
  // calls for spaces (spacesIntent, judged at sign-in; older cookies: the
  // spaces client meant that), not for every full-grant sign-in.
  const intent = session.spacesIntent ?? session.oauthClient === "spaces";
  if (!mode.verified && intent) return null;
  // Whether this session's token reaches the diary space (for reading notes
  // kept private before the setting was turned off).
  const readable =
    session.oauthClient === "spaces" &&
    session.spacesCapable === true &&
    !session.spacesUnauthorized;
  const choice = canChooseNoteVisibility(mode, session);
  const f = {
    ...(friends ? { friends } : {}),
    private: privateNotesAccess(mode, session, pdsSupport),
  };
  if (mode.noteVisibility === "private") {
    // The spaces beta refuses app passwords on every space route.
    if (session.method === "app_password") {
      return { write: "unavailable", spaceUri: null, message: NOTES_APP_PASSWORD_MESSAGE, ...f };
    }
    return { write: "private", spaceUri: space, choice, ...f };
  }
  if (!mode.verified) {
    return {
      write: "unavailable",
      spaceUri: readable ? space : null,
      message: NOTES_UNAVAILABLE_MESSAGE,
      ...f,
    };
  }
  if (mode.noteVisibility === "friends") {
    // New notes default to the friends space. Without access from this
    // sign-in a note with no explicit choice is refused (newNoteSpace),
    // never written public; an explicit Public still goes inline.
    return { write: "friends", spaceUri: readable ? space : null, choice, ...f };
  }
  return { write: "inline", spaceUri: readable ? space : null, choice, ...f };
}

/**
 * Where note text goes and where private notes are read from.
 *  - write "inline": inside the log record, wherever the diary lives (a
 *    public-notes repo diary, or a whole diary in a space).
 *  - write "private": an at.stim.tv.note in `spaceUri` (the diary space),
 *    rkey = the log's rkey; the public log carries no note. Never the public
 *    record, whatever fails.
 *  - write "unavailable": the account's mode couldn't be read and nothing
 *    was known before; note writes are refused with `message`.
 * `spaceUri` is set whenever private notes can be read for a repo diary
 * (always for "private"; for "inline"/"unavailable" when this session's
 * token reaches the diary space, so notes kept private before the setting was
 * turned off still show). Null for a whole diary in a space.
 * `choice` is set when this session can write a note to either home, so the
 * owner may pick Public / Private per note (canChooseNoteVisibility).
 */
export type NotesRoute = (
  | { write: "inline"; spaceUri: string | null; choice?: boolean }
  | { write: "private"; spaceUri: string; choice?: boolean }
  // Friends-only by default (Settings: Friends): new notes go to the
  // friends space, or are refused when this session can't reach it.
  | { write: "friends"; spaceUri: string | null; choice?: boolean }
  | { write: "unavailable"; spaceUri: string | null; message: string; choice?: undefined }
) & {
  // The account's friends space and this session's access to it
  // (src/lib/friendsNotes/access.ts). Absent for a whole diary in a space.
  friends?: FriendsRoute;
  // Whether this session can keep a note Private (privateNotesAccess).
  // Absent for a whole diary in a space.
  private?: PrivateAccess;
};

/** "Does this PDS do spaces at all?" (./spaces-support.ts), as routing hands it over. */
export type SpacesSupportAnswer = "supported" | "unsupported" | "unknown";

/**
 * Whether this session can keep a note Private (in the diary space), the
 * same three answers as Friends (FriendsRoute.access):
 *  "ok"          it can now (canChooseNoteVisibility, or Private is the
 *                default and this sign-in reaches the space);
 *  "reauth"      an OAuth sign-in on a PDS that does (or may do) spaces,
 *                whose token doesn't reach the diary space yet: offered,
 *                and choosing it asks to sign in again, at that point only
 *                (the same "grant" sign-in as Friends: the spaces client's
 *                token carries both spaces);
 *  "unavailable" not from this sign-in: the account's mode couldn't be
 *                read, an app password (the spaces beta refuses them), a
 *                PDS that plainly lacks spaces, or a spaces-client token
 *                the PDS already refused or found not capable (a new
 *                sign-in would get the same answer).
 * Never offered for a whole diary in a space (the caller doesn't ask).
 */
export type PrivateAccess = "ok" | "reauth" | "unavailable";

export function privateNotesAccess(
  mode: { verified: boolean },
  session: {
    method?: string;
    oauthClient?: string;
    spacesCapable?: boolean;
    spacesUnauthorized?: boolean;
  },
  pdsSupport: SpacesSupportAnswer,
): PrivateAccess {
  if (canChooseNoteVisibility(mode, session)) return "ok";
  if (!mode.verified || session.method !== "oauth") return "unavailable";
  if (pdsSupport === "unsupported") return "unavailable";
  if (session.oauthClient === "spaces" && (session.spacesCapable === false || session.spacesUnauthorized)) {
    return "unavailable";
  }
  return "reauth";
}

/**
 * The friends space as routing sees it for this session (src/lib/friendsNotes):
 * the account's own at.stim.tv.friends space, and whether this sign-in can
 * write to it ("ok"), could after signing in again ("reauth"), or can't
 * ("unavailable"). Only for a public-repo diary.
 */
export interface FriendsRoute {
  spaceUri: string;
  access: "ok" | "reauth" | "unavailable";
}

/** The friends space a note can be written to now, or null. */
export function friendsWritable(notes: NotesRoute): string | null {
  return notes.friends?.access === "ok" ? notes.friends.spaceUri : null;
}

/**
 * Whether this session can keep a note in either home, so the note editors
 * offer Public / Private on each note: the account's mode was read, and this
 * sign-in's token came from the spaces client (only Settings' "Private",
 * or a sign-in while notes were private, gets one), on a PDS that answered
 * the authenticated spaces probe with an authorized yes. Nothing here starts
 * an upgrade: without such a token the editors show no choice and notes go
 * where the Settings default says. Only for a public-repo diary (the caller
 * never asks for a whole diary in a space, which has nothing to choose).
 */
export function canChooseNoteVisibility(
  mode: { verified: boolean },
  session: {
    method?: string;
    oauthClient?: string;
    spacesCapable?: boolean;
    spacesUnauthorized?: boolean;
  },
): boolean {
  return (
    mode.verified &&
    session.method === "oauth" &&
    session.oauthClient === "spaces" &&
    session.spacesCapable === true &&
    !session.spacesUnauthorized
  );
}

export type NoteVisibilityChoice = "public" | "friends" | "private";

/** `noteVisibility` from a request body: absent, a choice, or invalid. */
export function parseNoteVisibility(
  raw: unknown,
): { ok: true; value: NoteVisibilityChoice | undefined } | { ok: false } {
  if (raw === undefined || raw === null) return { ok: true, value: undefined };
  if (raw === "public" || raw === "friends" || raw === "private") return { ok: true, value: raw };
  return { ok: false };
}

export const FRIENDS_NOT_AVAILABLE =
  "Couldn't keep this note friends-only: tvlog can't reach your friends " +
  "space with this sign-in, so nothing was saved. Sign in again to allow " +
  "it, or choose Public or Private.";

export const FRIENDS_SPACE_FAILED =
  "Couldn't set up your friends-only space, so nothing was saved. Your " +
  "note was not made public. Try again in a moment.";

export const FRIENDS_UNAVAILABLE_HERE =
  "Friends-only notes aren't available with this sign-in, so nothing was " +
  "saved. Choose Public or Private.";

/** The refusal for a friends choice this session can't write (409; `reauth` when signing in again would help). */
export function friendsRefusal(notes: NotesRoute): PrivateNoteError {
  const reauth = notes.friends?.access === "reauth";
  const e = new PrivateNoteError(reauth ? FRIENDS_NOT_AVAILABLE : FRIENDS_UNAVAILABLE_HERE, 409);
  if (reauth) e.reauth = "friends";
  return e;
}

export const PRIVATE_NOT_AVAILABLE =
  "Couldn't keep this note private: tvlog can't reach your private space " +
  "with this sign-in, so nothing was saved. Sign in again to allow it, or " +
  "choose Public or Friends.";

export const PRIVATE_UNAVAILABLE_HERE =
  "Private notes aren't available with this sign-in, so nothing was " +
  "saved. Choose Public or Friends.";

export const PRIVATE_DIARY_HAS_MEMBERS =
  "Your diary space has members, who could read a private note there. " +
  "Nothing was saved. Choose Public or Friends.";

/**
 * The refusal for a private choice this session can't write (409; `reauth`
 * when signing in again would help: the same grant sign-in as Friends).
 * Never a fallback to another home.
 */
export function privateRefusal(notes: NotesRoute): PrivateNoteError {
  const reauth = notes.private === "reauth";
  // Absent (an older route shape, the checks): as before, the sign-in line.
  const e = new PrivateNoteError(reauth || notes.private === undefined ? PRIVATE_NOT_AVAILABLE : PRIVATE_UNAVAILABLE_HERE, 409);
  if (reauth) e.reauth = "private";
  return e;
}

export const MOVE_TO_PUBLIC_FAILED =
  "Couldn't take your note out of your private space, so nothing changed. " +
  "Try again in a moment.";

/**
 * For a new log: the space to keep its note in, or null for inside the log.
 * `visibility` is the owner's choice for this note (absent: the account's
 * routing decides, as before). Private never falls back to public: a choice
 * of private this session can't write throws PrivateNoteError (409). A whole
 * diary in a space keeps notes inside its (private) logs whatever is asked.
 */
export function newNoteSpace(
  notes: NotesRoute,
  diary: WriteDestination,
  visibility: NoteVisibilityChoice | undefined,
): string | null {
  if (notes.write === "unavailable") throw new PrivateNoteError(notes.message, 503);
  if (diary.kind !== "publicRepo") return null;
  if (visibility === undefined) {
    if (notes.write === "private") return notes.spaceUri;
    if (notes.write === "friends") {
      // Friends by default: the friends space or nothing (never public).
      const f = friendsWritable(notes);
      if (f) return f;
      throw friendsRefusal(notes);
    }
    return null;
  }
  if (visibility === "public") return null;
  if (visibility === "friends") {
    const f = friendsWritable(notes);
    if (f) return f;
    throw friendsRefusal(notes);
  }
  if (notes.write === "private") return notes.spaceUri;
  if (notes.choice && notes.spaceUri) return notes.spaceUri;
  throw privateRefusal(notes);
}

// --- TIDs -----------------------------------------------------------------------

const S32 = "234567abcdefghijklmnopqrstuvwxyz";
let lastTidUs = 0;
const clockId = Math.floor(Math.random() * 1024);

// Base32-sortable digits of a non-negative integer below 2^53 (Number is
// exact there; a microsecond timestamp stays under it until year 2255).
function s32(n: number, width: number): string {
  let out = "";
  for (let i = 0; i < width; i++) {
    out = S32[n % 32] + out;
    n = Math.floor(n / 32);
  }
  return out;
}

/**
 * A fresh record key in atproto's TID format (microseconds since the epoch +
 * a 10-bit clock id, base32-sortable, 13 chars), monotonic per process. The
 * log's rkey is chosen here so its private note can share it.
 */
export function nextTid(now: number = Date.now()): string {
  let us = now * 1000;
  if (us <= lastTidUs) us = lastTidUs + 1;
  lastTidUs = us;
  return s32(us, 11) + s32(clockId, 2);
}

// --- the note record ------------------------------------------------------------

export function logUri(did: string, rkey: string): string {
  return `at://${did}/${LOG_COLLECTION}/${rkey}`;
}

/** The at.stim.tv.note for one log, from the log's own fields. */
export function noteRecord(
  did: string,
  rkey: string,
  text: string,
  log: Record<string, unknown>,
  previous: Record<string, unknown> | null,
  now: string = new Date().toISOString(),
): Record<string, unknown> {
  const record: Record<string, unknown> = {
    $type: NOTE_COLLECTION,
    log: logUri(did, rkey),
    text,
    createdAt:
      typeof previous?.createdAt === "string" ? previous.createdAt : now,
  };
  if (log.tmdbId !== undefined) record.tmdbId = String(log.tmdbId);
  if (typeof log.mediaType === "string") record.mediaType = log.mediaType;
  if (typeof log.season === "number") record.season = log.season;
  if (typeof log.episode === "number") record.episode = log.episode;
  if (previous) record.updatedAt = now;
  return record;
}

function space(spaceUri: string): WriteDestination {
  return { kind: "space", spaceUri };
}

export async function getPrivateNote(
  agent: Agent,
  did: string,
  spaceUri: string,
  rkey: string,
): Promise<Record<string, unknown> | null> {
  const r = await getRecord(agent, space(spaceUri), {
    repo: did,
    collection: NOTE_COLLECTION,
    rkey,
  });
  return r?.value ?? null;
}

/** Every private note's text by rkey (the overlay's source). Throws on failure. */
export async function listPrivateNotes(
  agent: Agent,
  did: string,
  spaceUri: string,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await listRecords(agent, space(spaceUri), {
      repo: did,
      collection: NOTE_COLLECTION,
      limit: 100,
      cursor,
    });
    for (const r of res.records) {
      const text = noteText(r.value);
      if (text) out.set(rkeyFromUri(r.uri), text);
    }
    cursor = res.cursor;
    if (!cursor || res.records.length === 0) return out;
  }
  throw new Error(`more than ${MAX_PAGES} pages of ${NOTE_COLLECTION}`);
}

/** A note record's text, or null when it has none worth showing. */
export function noteText(value: Record<string, unknown>): string | null {
  return typeof value.text === "string" && value.text.trim() ? value.text : null;
}

/**
 * Overlays private notes onto logs by rkey. A log with a private note shows
 * that note (marked notePrivate), whatever its public record says; notes
 * whose log doesn't exist are never shown. Returns new objects; the input is
 * not touched (callers may hand in an index's live array).
 */
export function overlayNotes<T extends { rkey: string; note?: string }>(
  items: readonly T[],
  notes: ReadonlyMap<string, string>,
): (T & { notePrivate?: boolean })[] {
  return items.map((w) => {
    const text = notes.get(w.rkey);
    return text === undefined ? w : { ...w, note: text, notePrivate: true };
  });
}

/**
 * The owner's friends-only notes laid over their own logs by rkey (marked
 * noteFriends), like overlayNotes. Applied before the private overlay, so a
 * note somehow in both spaces shows as private (the narrower home).
 */
export function overlayFriendsNotes<T extends { rkey: string; note?: string }>(
  items: readonly T[],
  notes: ReadonlyMap<string, string>,
): (T & { noteFriends?: boolean })[] {
  if (notes.size === 0) return items as (T & { noteFriends?: boolean })[];
  return items.map((w) => {
    const text = notes.get(w.rkey);
    return text === undefined ? w : { ...w, note: text, noteFriends: true };
  });
}

// --- writes ---------------------------------------------------------------------

/**
 * A failed space write, as the route should see it: the account's server
 * limiting writes stays a RateLimitedError (the route answers 429 with when
 * to try again); anything else is SPACE_WRITE_FAILED. Either way nothing was
 * written.
 */
function spaceWriteFailure(err: unknown, spaceUri?: string): Error {
  if (isRateLimitedError(err)) return err;
  return new PrivateNoteError(spaceUri && isFriendsSpace(spaceUri) ? FRIENDS_WRITE_FAILED : SPACE_WRITE_FAILED);
}

function isFriendsSpace(spaceUri: string): boolean {
  return spaceUri.includes("/at.stim.tv.friends/");
}

export const FRIENDS_WRITE_FAILED =
  "Couldn't save your note to your friends-only space, so nothing was " +
  "saved. Your note was not made public. Try again in a moment.";

/**
 * The note in the author's friends space, or null when there is none, the
 * space included (it is created with the first friends note, so an account
 * that never wrote one has no space to read).
 */
async function friendsNote(agent: Agent, did: string, spaceUri: string, rkey: string): Promise<Record<string, unknown> | null> {
  try {
    return await getPrivateNote(agent, did, spaceUri, rkey);
  } catch (err) {
    const e = err as { error?: unknown; message?: unknown };
    if (/^(RepoNotFound|SpaceNotFound)$/.test(String(e?.error ?? ""))) return null;
    throw err;
  }
}

// Retries of an undo that failed (the server limiting writes, usually): after
// the reset when known, else after a minute; a few times, in the background.
export const UNDO_RETRIES = 3;
const UNDO_RETRY_FALLBACK_MS = 60_000;

/**
 * Undo a space-note write whose public write then failed: `undo` deletes the
 * new note or puts the previous one back. Tried now; if that fails too, the
 * note index is still told the outcome (`onUndone`, so nothing stale is
 * shown from it) and the undo is retried in the background (UNDO_RETRIES).
 * A note left behind belongs to a log that doesn't exist (create) or keeps the
 * edit's text (edit); the former is never shown. Resolves once the first try
 * is done; never throws.
 */
async function undoSpaceNote(
  what: string,
  undo: () => Promise<void>,
  onUndone: () => void,
): Promise<boolean> {
  const attempt = async (): Promise<unknown> => {
    try {
      await undo();
      return null;
    } catch (err) {
      // Already gone is undone.
      if ((err as { error?: unknown })?.error === "RecordNotFound") return null;
      return err ?? new Error("undo failed");
    }
  };
  const first = await attempt();
  onUndone();
  if (first === null) return true;
  logFailure(`${what}: undo failed, retrying later`, first);
  void (async () => {
    let last: unknown = first;
    for (let i = 0; i < UNDO_RETRIES; i++) {
      const resetAt = isRateLimitedError(last) ? last.resetAt : null;
      await budgetSleep(resetAt !== null ? Math.max(1000, resetAt - budgetNow() + 2000) : UNDO_RETRY_FALLBACK_MS);
      last = await attempt();
      if (last === null) return;
    }
    logFailure(`${what}: undo gave up; note left in the space`, last);
  })();
  return false;
}

export type NoteHook = (rkey: string, text: string | null) => void;

/**
 * Create with a private note: the space note first (rkey = the log's), then
 * `writePublic` (the shelf + the log, with no note). Throws PrivateNoteError
 * when the space write fails, before anything public is written.
 */
export async function createWithPrivateNote<T>(opts: {
  agent: Agent;
  did: string;
  spaceUri: string;
  rkey: string;
  text: string;
  log: Record<string, unknown>;
  writePublic: () => Promise<T>;
  onNote?: NoteHook;
  // The written record (and null when it is taken back): the friends-note
  // index keeps its show/season/episode, never its text.
  onRecord?: FriendsNoteHook;
}): Promise<T> {
  const { agent, did, spaceUri, rkey, text } = opts;
  const value = noteRecord(did, rkey, text, opts.log, null);
  try {
    await putRecord(agent, space(spaceUri), {
      repo: did,
      collection: NOTE_COLLECTION,
      rkey,
      record: value,
      validate: false,
    });
  } catch (err) {
    logFailure("space note write failed; nothing saved", err);
    throw spaceWriteFailure(err, spaceUri);
  }
  opts.onNote?.(rkey, text);
  opts.onRecord?.(rkey, value);
  try {
    return await opts.writePublic();
  } catch (err) {
    // Take the orphan back out. Its log was never written, so an orphan is
    // never shown; a failed delete (the server limiting writes) is retried.
    await undoSpaceNote(
      "orphan note cleanup",
      () =>
        deleteRecord(agent, space(spaceUri), {
          repo: did,
          collection: NOTE_COLLECTION,
          rkey,
        }),
      () => {
        opts.onNote?.(rkey, null);
        opts.onRecord?.(rkey, null);
      },
    );
    throw err;
  }
}

export interface LogEdit {
  // Absent: the note is not being changed. "" clears it.
  note?: string;
  // The owner's choice of home for this note (with `note` only). Absent:
  // the routing decides, as before. Ignored for a whole diary in a space.
  visibility?: NoteVisibilityChoice;
  // Other field changes to the log record (watchedAt, tags), applied in place.
  apply?: (record: Record<string, unknown>) => void;
}

export interface LogEditResult {
  record: Record<string, unknown>;
  note: string | null;
  notePrivate: boolean;
  // The note is kept in the friends space (friends-only).
  noteFriends: boolean;
}

/**
 * A friends-space note write, as the friends-note index should see it: the
 * note record (for its show/season/episode; the index keeps no text) or
 * null when it was deleted.
 */
export type FriendsNoteHook = (rkey: string, note: Record<string, unknown> | null) => void;

export const MOVE_FAILED =
  "Couldn't move your note, so nothing changed. Try again in a moment.";

type Home = "public" | "friends" | "private";

/**
 * Edit one log (its note and/or other fields). `diary` is where the log
 * lives; `notes` is the routing's NotesRoute. A public-repo diary's note has
 * one of three homes: inside the public log, the diary space (private), or
 * the friends space (friends-only; notes.friends with access "ok"). Where
 * the note goes:
 *  - with `edit.visibility`, the owner's choice: refused with
 *    PrivateNoteError 409 when this session can't write that home (never
 *    another home instead);
 *  - without it, the home it already has (private before friends), else
 *    the account's default (routing.notes.write); a friends default this
 *    session can't write is refused, never public;
 *  - "unavailable": refused (PrivateNoteError 503), nothing written.
 * Order, so a note is never wider-read than its owner asked, whatever fails:
 * the target space is written first, then a copy in the other space is
 * deleted (a failure there undoes the target write and refuses), then the
 * public log is rewritten (without a note, or with it when the target is
 * public, in which case every space copy is deleted BEFORE the public
 * write). A failed public write puts every space note back as it was. An
 * empty note clears every home. Throws PrivateNoteError(404) when the log
 * doesn't exist.
 */
export async function editLog(opts: {
  agent: Agent;
  did: string;
  diary: WriteDestination;
  notes: NotesRoute;
  rkey: string;
  edit: LogEdit;
  onNote?: NoteHook;
  onFriendsNote?: FriendsNoteHook;
}): Promise<LogEditResult> {
  const { agent, did, diary, notes, rkey, edit } = opts;
  const existing = await getRecord(agent, diary, {
    repo: did,
    collection: LOG_COLLECTION,
    rkey,
  });
  if (!existing) throw new PrivateNoteError("Watch not found", 404);
  const record: Record<string, unknown> = { ...existing.value };
  edit.apply?.(record);
  let changed = edit.apply !== undefined;
  const repoDiary = diary.kind === "publicRepo";
  const privSpace = repoDiary ? notes.spaceUri : null;
  const friendsSpace = repoDiary ? friendsWritable(notes) : null;

  // Every space note changed so far, to undo if a later step fails.
  const undo: { home: "private" | "friends"; spaceUri: string; prior: Record<string, unknown> | null }[] = [];
  const tell = (home: "private" | "friends", value: Record<string, unknown> | null) => {
    if (home === "private") opts.onNote?.(rkey, value ? noteText(value) : null);
    else opts.onFriendsNote?.(rkey, value);
  };
  const putBack = async (what: string) => {
    for (const u of undo.splice(0).reverse()) {
      await undoSpaceNote(
        what,
        () =>
          u.prior
            ? putRecord(agent, space(u.spaceUri), {
                repo: did,
                collection: NOTE_COLLECTION,
                rkey,
                record: u.prior,
                validate: false,
              }).then(() => undefined)
            : deleteRecord(agent, space(u.spaceUri), { repo: did, collection: NOTE_COLLECTION, rkey }),
        () => tell(u.home, u.prior),
      );
    }
  };
  const del = async (home: "private" | "friends", spaceUri: string, prior: Record<string, unknown>) => {
    try {
      await deleteRecord(agent, space(spaceUri), { repo: did, collection: NOTE_COLLECTION, rkey });
    } catch (err) {
      if ((err as { error?: unknown })?.error !== "RecordNotFound") throw err;
    }
    tell(home, null);
    undo.push({ home, spaceUri, prior });
  };

  // Where the note is kept now (for the answer when it isn't being changed).
  let current: { text: string | null; home: Home } = {
    text: typeof record.note === "string" ? record.note : null,
    home: "public",
  };

  if (edit.note !== undefined) {
    if (notes.write === "unavailable") {
      throw new PrivateNoteError(notes.message, 503);
    }
    const want = repoDiary ? edit.visibility : undefined;
    if (want === "private" && !(notes.write === "private" || (notes.choice && privSpace))) {
      throw privateRefusal(notes);
    }
    if (want === "friends" && !friendsSpace) throw friendsRefusal(notes);

    let privPrior: Record<string, unknown> | null = null;
    let friendsPrior: Record<string, unknown> | null = null;
    try {
      if (privSpace) privPrior = await getPrivateNote(agent, did, privSpace, rkey);
      if (friendsSpace) friendsPrior = await friendsNote(agent, did, friendsSpace, rkey);
    } catch (err) {
      logFailure("space note read failed; nothing saved", err);
      throw spaceWriteFailure(err);
    }
    let target: Home;
    if (!repoDiary) target = "public";
    else if (want) target = want;
    else if (privPrior) target = "private";
    else if (friendsPrior) target = "friends";
    else if (notes.write === "private") target = "private";
    else if (notes.write === "friends") {
      // Friends by default. Without access from this sign-in, a note that
      // is already public may still be edited where it is (nothing gets
      // wider-read); a new one is refused below, never made public.
      target = !friendsSpace && typeof record.note === "string" && record.note ? "public" : "friends";
    } else target = "public";
    if (target === "friends" && !friendsSpace) throw friendsRefusal(notes);
    if (target === "private" && !privSpace) throw privateRefusal(notes);

    const homes = [
      { home: "private" as const, spaceUri: privSpace, prior: privPrior },
      { home: "friends" as const, spaceUri: friendsSpace, prior: friendsPrior },
    ];

    if (target !== "public" && edit.note) {
      const t = homes.find((h) => h.home === target)!;
      const spaceUri = t.spaceUri as string;
      const value = noteRecord(did, rkey, edit.note, record, t.prior);
      try {
        await putRecord(agent, space(spaceUri), {
          repo: did,
          collection: NOTE_COLLECTION,
          rkey,
          record: value,
          validate: false,
        });
      } catch (err) {
        logFailure("space note write failed; nothing saved", err);
        throw spaceWriteFailure(err, spaceUri);
      }
      tell(t.home, value);
      undo.push({ home: t.home, spaceUri, prior: t.prior });
      // A copy in the other space goes next; if it can't, the move is undone.
      for (const o of homes) {
        if (o.home === target || !o.prior || !o.spaceUri) continue;
        try {
          await del(o.home, o.spaceUri, o.prior);
        } catch (err) {
          logFailure("other space note delete failed; move undone", err);
          await putBack("space note move undo");
          throw isRateLimitedError(err) ? err : new PrivateNoteError(MOVE_FAILED);
        }
      }
      // The public log keeps no copy (an older public note goes now).
      if ("note" in record) {
        delete record.note;
        changed = true;
      }
      current = { text: edit.note, home: target };
    } else {
      // Public (or clearing): every space copy goes first; the public write
      // below puts them back if it fails.
      for (const o of homes) {
        if (!o.prior || !o.spaceUri) continue;
        try {
          await del(o.home, o.spaceUri, o.prior);
        } catch (err) {
          logFailure("space note delete failed; nothing changed", err);
          await putBack("space note delete undo");
          throw isRateLimitedError(err) ? err : new PrivateNoteError(MOVE_TO_PUBLIC_FAILED);
        }
      }
      if (edit.note && target === "public") {
        record.note = edit.note;
        changed = true;
      } else if ("note" in record) {
        // Clearing: the public log changes only if it carried a note.
        delete record.note;
        changed = true;
      }
      current = { text: edit.note || null, home: "public" };
    }
  } else if (repoDiary && (privSpace || friendsSpace)) {
    // Not changing the note: report the space one if there is one.
    try {
      const p = privSpace ? await getPrivateNote(agent, did, privSpace, rkey) : null;
      const pt = p ? noteText(p) : null;
      if (pt) current = { text: pt, home: "private" };
      else if (friendsSpace) {
        const f = await friendsNote(agent, did, friendsSpace, rkey);
        const ft = f ? noteText(f) : null;
        if (ft) current = { text: ft, home: "friends" };
      }
    } catch {
      // Display only; the edit itself doesn't depend on it.
    }
  }

  if (changed) {
    try {
      await putRecord(agent, diary, {
        repo: did,
        collection: LOG_COLLECTION,
        rkey,
        record,
        validate: false,
      });
    } catch (err) {
      // The public log didn't change: put the space notes back as they
      // were, so the edit is all or nothing.
      await putBack("space note restore");
      throw err;
    }
  }
  return {
    record,
    note: current.text,
    notePrivate: current.home === "private" && !!current.text,
    noteFriends: current.home === "friends" && !!current.text,
  };
}

/**
 * After the public log is gone: remove its space notes (diary and friends),
 * where this session can reach them. Best effort, never throws (an orphan
 * note is never shown: readers only show notes whose log exists, and the
 * friends-note index forgets it here).
 */
export async function deleteNoteAfterLog(opts: {
  agent: Agent;
  did: string;
  notes: NotesRoute;
  diary: WriteDestination;
  rkey: string;
  onNote?: NoteHook;
  onFriendsNote?: FriendsNoteHook;
}): Promise<void> {
  if (opts.diary.kind !== "publicRepo") return;
  const targets: { spaceUri: string; done: () => void }[] = [];
  if (opts.notes.spaceUri) targets.push({ spaceUri: opts.notes.spaceUri, done: () => opts.onNote?.(opts.rkey, null) });
  const f = friendsWritable(opts.notes);
  if (f) targets.push({ spaceUri: f, done: () => opts.onFriendsNote?.(opts.rkey, null) });
  for (const t of targets) {
    try {
      await deleteRecord(opts.agent, space(t.spaceUri), {
        repo: opts.did,
        collection: NOTE_COLLECTION,
        rkey: opts.rkey,
      });
      t.done();
    } catch (err) {
      const e = err as { error?: string };
      if (e?.error === "RecordNotFound") {
        t.done();
        continue;
      }
      logFailure("note delete after log delete failed; orphan left", err);
    }
  }
}

function logFailure(msg: string, err: unknown): void {
  const e = err as { status?: number; error?: string; name?: string };
  console.error(`[privateNotes] ${msg}`, {
    status: e?.status,
    error: e?.error ?? e?.name,
  });
}
