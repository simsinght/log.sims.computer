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
import type { NotesRoute } from "./routing.ts";
import { isRateLimitedError, now as budgetNow, sleep as budgetSleep } from "./writeBudget.ts";

export const NOTE_COLLECTION = "at.stim.tv.note";
// Duplicated from records.ts (it can't load standalone); the check asserts
// they stay equal.
export const LOG_COLLECTION = "at.stim.tv.log";

const MAX_PAGES = 500;

/** A user-facing failure: nothing (or nothing more) was written. */
export class PrivateNoteError extends Error {
  status: number;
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
 * read before, and this session holds a spaces-client token, so the account
 * chose a space for something at some point and we can't tell what.
 */
export function repoNotesRoute(
  mode: { noteVisibility: "public" | "private"; verified: boolean },
  session: {
    method?: string;
    oauthClient?: string;
    spacesCapable?: boolean;
    spacesUnauthorized?: boolean;
  },
  space: string,
): NotesRoute | null {
  if (!mode.verified && session.oauthClient === "spaces") return null;
  // Whether this session's token reaches the diary space (for reading notes
  // kept private before the setting was turned off).
  const readable =
    session.oauthClient === "spaces" &&
    session.spacesCapable === true &&
    !session.spacesUnauthorized;
  const choice = canChooseNoteVisibility(mode, session);
  if (mode.noteVisibility === "private") {
    // The spaces beta refuses app passwords on every space route.
    if (session.method === "app_password") {
      return { write: "unavailable", spaceUri: null, message: NOTES_APP_PASSWORD_MESSAGE };
    }
    return { write: "private", spaceUri: space, choice };
  }
  if (!mode.verified) {
    return {
      write: "unavailable",
      spaceUri: readable ? space : null,
      message: NOTES_UNAVAILABLE_MESSAGE,
    };
  }
  return { write: "inline", spaceUri: readable ? space : null, choice };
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

export type NoteVisibilityChoice = "public" | "private";

/** `noteVisibility` from a request body: absent, a choice, or invalid. */
export function parseNoteVisibility(
  raw: unknown,
): { ok: true; value: NoteVisibilityChoice | undefined } | { ok: false } {
  if (raw === undefined || raw === null) return { ok: true, value: undefined };
  if (raw === "public" || raw === "private") return { ok: true, value: raw };
  return { ok: false };
}

export const PRIVATE_NOT_AVAILABLE =
  "Couldn't keep this note private: tvlog can't reach your private space " +
  "with this sign-in, so nothing was saved. Turn private notes on in " +
  "Settings, or save the note as public.";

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
  if (visibility === undefined) return notes.write === "private" ? notes.spaceUri : null;
  if (visibility === "public") return null;
  if (notes.write === "private") return notes.spaceUri;
  if (notes.choice && notes.spaceUri) return notes.spaceUri;
  throw new PrivateNoteError(PRIVATE_NOT_AVAILABLE, 409);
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

// --- writes ---------------------------------------------------------------------

/**
 * A failed space write, as the route should see it: the account's server
 * limiting writes stays a RateLimitedError (the route answers 429 with when
 * to try again); anything else is SPACE_WRITE_FAILED. Either way nothing was
 * written.
 */
function spaceWriteFailure(err: unknown): Error {
  return isRateLimitedError(err) ? err : new PrivateNoteError(SPACE_WRITE_FAILED);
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
}): Promise<T> {
  const { agent, did, spaceUri, rkey, text } = opts;
  try {
    await putRecord(agent, space(spaceUri), {
      repo: did,
      collection: NOTE_COLLECTION,
      rkey,
      record: noteRecord(did, rkey, text, opts.log, null),
      validate: false,
    });
  } catch (err) {
    logFailure("space note write failed; nothing saved", err);
    throw spaceWriteFailure(err);
  }
  opts.onNote?.(rkey, text);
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
      () => opts.onNote?.(rkey, null),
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
}

/**
 * Edit one log (its note and/or other fields). `diary` is where the log
 * lives; `notes` is the routing's NotesRoute. Where the note goes:
 *  - "private": the space;
 *  - "inline" with a readable space (`spaceUri` set) and a note already in
 *    the space for this log: the space (it stays private);
 *  - "inline" otherwise: the log record;
 *  - "unavailable": refused (PrivateNoteError 503), nothing written.
 * With `edit.visibility` (a public-repo diary), the owner's choice wins:
 *  - "private": the space (refused with PrivateNoteError 409 when this
 *    session can't write there; never public instead);
 *  - "public": the log record, and a note this log had in the space is
 *    deleted first (moved).
 * Space first, then the public log; a failed space write or read aborts with
 * nothing written, and a failed public write puts the space note back as it
 * was. An empty note clears both homes. Throws PrivateNoteError(404) when the
 * log doesn't exist.
 */
export async function editLog(opts: {
  agent: Agent;
  did: string;
  diary: WriteDestination;
  notes: NotesRoute;
  rkey: string;
  edit: LogEdit;
  onNote?: NoteHook;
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
  // Set once the space note was changed, to undo it if the public write fails.
  let wroteSpace: { spaceUri: string; prior: Record<string, unknown> | null } | null = null;

  // Where the note is kept now (for the answer when it isn't being changed).
  let current: { text: string | null; private: boolean } = {
    text: typeof record.note === "string" ? record.note : null,
    private: false,
  };

  if (edit.note !== undefined) {
    if (notes.write === "unavailable") {
      throw new PrivateNoteError(notes.message, 503);
    }
    const spaceUri = notes.spaceUri;
    const repoDiary = diary.kind === "publicRepo";
    const want = repoDiary ? edit.visibility : undefined;
    if (want === "private" && !(notes.write === "private" || (notes.choice && spaceUri))) {
      throw new PrivateNoteError(PRIVATE_NOT_AVAILABLE, 409);
    }
    let prior: Record<string, unknown> | null = null;
    let toSpace = false;
    if (spaceUri && repoDiary) {
      try {
        prior = await getPrivateNote(agent, did, spaceUri, rkey);
      } catch (err) {
        logFailure("space note read failed; nothing saved", err);
        throw spaceWriteFailure(err);
      }
      toSpace =
        want === "private" ||
        (want === undefined && (notes.write === "private" || prior !== null));
    }
    if (toSpace && spaceUri) {
      try {
        if (edit.note) {
          await putRecord(agent, space(spaceUri), {
            repo: did,
            collection: NOTE_COLLECTION,
            rkey,
            record: noteRecord(did, rkey, edit.note, record, prior),
            validate: false,
          });
        } else if (prior) {
          await deleteRecord(agent, space(spaceUri), {
            repo: did,
            collection: NOTE_COLLECTION,
            rkey,
          });
        }
      } catch (err) {
        logFailure("space note write failed; nothing saved", err);
        throw spaceWriteFailure(err);
      }
      opts.onNote?.(rkey, edit.note || null);
      if (edit.note || prior) wroteSpace = { spaceUri, prior };
      // The public log keeps no copy (an older public note goes now).
      if ("note" in record) {
        delete record.note;
        changed = true;
      }
      current = { text: edit.note || null, private: !!edit.note };
    } else {
      if (prior && spaceUri) {
        // Moving the note public (or clearing it under a public choice): the
        // space copy goes first; the public write below puts it back if it
        // fails.
        try {
          await deleteRecord(agent, space(spaceUri), {
            repo: did,
            collection: NOTE_COLLECTION,
            rkey,
          });
        } catch (err) {
          if ((err as { error?: unknown })?.error !== "RecordNotFound") {
            logFailure("space note delete failed; nothing changed", err);
            throw isRateLimitedError(err)
              ? err
              : new PrivateNoteError(MOVE_TO_PUBLIC_FAILED);
          }
        }
        opts.onNote?.(rkey, null);
        wroteSpace = { spaceUri, prior };
      }
      if (edit.note) record.note = edit.note;
      else delete record.note;
      changed = true;
      current = { text: edit.note || null, private: false };
    }
  } else if (notes.spaceUri && diary.kind === "publicRepo") {
    // Not changing the note: report the private one if there is one.
    try {
      const prior = await getPrivateNote(agent, did, notes.spaceUri, rkey);
      const text = prior ? noteText(prior) : null;
      if (text) current = { text, private: true };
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
      // The public log didn't change: put the space note back as it was, so
      // the edit is all or nothing.
      const w = wroteSpace;
      if (w) {
        await undoSpaceNote(
          "space note restore",
          () =>
            w.prior
              ? putRecord(agent, space(w.spaceUri), {
                  repo: did,
                  collection: NOTE_COLLECTION,
                  rkey,
                  record: w.prior,
                  validate: false,
                }).then(() => undefined)
              : deleteRecord(agent, space(w.spaceUri), {
                  repo: did,
                  collection: NOTE_COLLECTION,
                  rkey,
                }),
          () => opts.onNote?.(rkey, w.prior ? noteText(w.prior) : null),
        );
      }
      throw err;
    }
  }
  return { record, note: current.text, notePrivate: current.private };
}

/**
 * After the public log is gone: remove its private note, if the space is
 * reachable. Best effort, never throws (an orphan note is never shown).
 */
export async function deleteNoteAfterLog(opts: {
  agent: Agent;
  did: string;
  notes: NotesRoute;
  diary: WriteDestination;
  rkey: string;
  onNote?: NoteHook;
}): Promise<void> {
  const spaceUri = opts.notes.spaceUri;
  if (!spaceUri || opts.diary.kind !== "publicRepo") return;
  try {
    await deleteRecord(opts.agent, space(spaceUri), {
      repo: opts.did,
      collection: NOTE_COLLECTION,
      rkey: opts.rkey,
    });
    opts.onNote?.(opts.rkey, null);
  } catch (err) {
    const e = err as { error?: string };
    if (e?.error === "RecordNotFound") {
      opts.onNote?.(opts.rkey, null);
      return;
    }
    logFailure("note delete after log delete failed; orphan left", err);
  }
}

function logFailure(msg: string, err: unknown): void {
  const e = err as { status?: number; error?: string; name?: string };
  console.error(`[privateNotes] ${msg}`, {
    status: e?.status,
    error: e?.error ?? e?.name,
  });
}
