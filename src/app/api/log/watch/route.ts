import { NextResponse } from "next/server";
import { errorJson, errorResponse, readJsonObject, withAuth, type AuthedAgent } from "@/lib/route";
import { getSession } from "@/lib/session";
import { resolveRouting } from "@/lib/atproto/routing";
import { WATCH_COLLECTION } from "@/lib/atproto/records";
import { deleteRecord, getRecord } from "@/lib/atproto/write";
import {
  PrivateNoteError,
  deleteNoteAfterLog,
  editLog,
  parseNoteVisibility,
  type NoteVisibilityChoice,
} from "@/lib/atproto/privateNotes";
import { recordPrivateNoteWrite } from "@/lib/privateNotesIndex";
import { prepareFriendsEdit, recordFriendsNoteWrite } from "@/lib/friendsNotes/server";
import { preparePrivateNote } from "@/lib/privateNotesSpace";
import { forgetNoteLikes } from "@/lib/likesServer";
import { forgetNoteReplies } from "@/lib/repliesServer";
import { unwatchEpisode } from "@/lib/atproto/unwatchEpisode";
import { ensureOwnLists } from "@/lib/atproto/listCopy";
import { showDiaryWatches } from "@/lib/appview/readers";
import { setWhen, withPrecision, type WatchPrecision } from "@/lib/watchDate";
import {
  getShowWatches,
  recordWatchDelete,
  recordWatchWrite,
} from "@/lib/watchIndex";
import {
  checkNote,
  checkPrecision,
  checkTags,
  checkWatchedAt,
  MAX_TAGS,
  parseRkey,
} from "@/lib/watchEdit";
import { applyTagEdit } from "@/lib/tagEdit";
import { upstreamError } from "@/lib/apiErrors";
import { isTvMediaType } from "@/lib/mediaType";

export const runtime = "nodejs";

// A whole number >= min sent as a JSON number (show / season / episode).
function intField(raw: unknown, min: number): number | null {
  return typeof raw === "number" &&
    Number.isInteger(raw) &&
    raw >= min &&
    raw <= 999_999_999
    ? raw
    : null;
}

/**
 * Edit one of the caller's own diary records (at.stim.tv.log): a
 * read-modify-write of the same record, same rkey, wherever the diary lives
 * (resolveRouting — the diary space for spaces accounts, failing closed), like
 * PUT /api/log/note. Only the fields sent change; every other field is kept.
 *
 * Body: { rkey, watchedAt?, watchedAtPrecision?, addTags?, removeTags?, tags?,
 * note?, noteVisibility? } — `addTags` / `removeTags` (what the log sheet
 * sends) change the record's tags as stored now: added ones are appended,
 * removed ones dropped, every other tag kept (src/lib/tagEdit.ts). `tags`
 * replaces the list outright (kept for clients from before; not sent with
 * the other two).
 * — `noteVisibility` ("public" / "private", only with `note`) is the owner's
 * choice of home for the note, moving it when it differs (editLog); absent,
 * the account's routing decides, as before. `tags: []`
 * / `note: ""` remove them, and `watchedAt: null` makes the log undated
 * ("date unknown": the field is removed from the record, with any
 * watchedAtPrecision). A new watchedAt comes with its watchedAtPrecision
 * ("year" / "month" / "day"), or without one (or null) for an exact time,
 * which removes the field. The shelf (the show's listItem) holds no dates, so it is not touched.
 */
export const PUT = withAuth(async (agent, request) => {
  const did = agent.did;

  const body = await readJsonObject(request);
  if (body instanceof Response) return body;
  const rkey = parseRkey(body.rkey);
  if (!rkey) return errorJson("Invalid rkey");

  // null: clear it (watched, date unknown), and any precision with it.
  let watchedAt: string | null | undefined;
  // null: none (watchedAt is exact). Only taken with a new watchedAt: the two
  // are one value, so a new watchedAt without it is exact.
  let precision: WatchPrecision | null = null;
  let tags: string[] | undefined;
  let tagEdit: { add: string[]; remove: string[] } | undefined;
  let note: string | undefined;
  if (body.watchedAt === null) {
    watchedAt = null;
    if (body.watchedAtPrecision !== undefined && body.watchedAtPrecision !== null) {
      return errorJson("watchedAtPrecision needs a watchedAt");
    }
  } else if (body.watchedAt !== undefined) {
    const r = checkWatchedAt(body.watchedAt);
    if (!r.ok) return errorJson(r.error);
    watchedAt = r.value;
    const p = checkPrecision(body.watchedAtPrecision);
    if (!p.ok) return errorJson(p.error);
    precision = p.value;
  } else if (body.watchedAtPrecision !== undefined) {
    return errorJson("watchedAtPrecision is sent with watchedAt");
  }
  if (body.tags !== undefined) {
    const r = checkTags(body.tags);
    if (!r.ok) return errorJson(r.error);
    tags = r.value;
  }
  if (body.addTags !== undefined || body.removeTags !== undefined) {
    if (tags !== undefined) return errorJson("tags is not sent with addTags / removeTags");
    const add = checkTags(body.addTags ?? []);
    if (!add.ok) return errorJson(add.error);
    const remove = checkTags(body.removeTags ?? []);
    if (!remove.ok) return errorJson(remove.error);
    if (add.value.length > 0 || remove.value.length > 0) {
      tagEdit = { add: add.value, remove: remove.value };
    }
  }
  if (body.note !== undefined) {
    const r = checkNote(body.note);
    if (!r.ok) return errorJson(r.error);
    note = r.value;
  }
  let visibility: NoteVisibilityChoice | undefined;
  if (body.noteVisibility !== undefined) {
    const v = parseNoteVisibility(body.noteVisibility);
    if (!v.ok) return errorJson("Invalid noteVisibility");
    if (note === undefined) return errorJson("noteVisibility is sent with note");
    visibility = v.value;
  }
  if (watchedAt === undefined && tags === undefined && tagEdit === undefined && note === undefined) {
    return errorJson("Nothing to change");
  }

  try {
    const routing = await resolveRouting(agent, await getSession());
    // The note follows routing.notes (private notes: space first, then the
    // public log without one); see editLog in @/lib/atproto/privateNotes.
    const space = routing.notes.spaceUri;
    const changesOther = watchedAt !== undefined || tags !== undefined || tagEdit !== undefined;
    if (note !== undefined) {
      await prepareFriendsEdit(agent, did, routing.notes, visibility);
      await preparePrivateNote(agent, did, routing.notes, routing.diary, visibility, note);
    }
    const { record, note: shownNote, notePrivate, noteFriends } = await editLog({
      agent,
      did,
      diary: routing.diary,
      notes: routing.notes,
      rkey,
      edit: {
        note,
        visibility,
        apply: changesOther
          ? (record) => {
              // watchedAt and watchedAtPrecision are one value: null drops
              // both; a new watchedAt without a precision is exact.
              setWhen(record, watchedAt, precision);
              const nextTags = tagEdit
                ? applyTagEdit(record.tags, tagEdit.add, tagEdit.remove)
                : tags;
              if (nextTags !== undefined) {
                if (nextTags.length > MAX_TAGS) {
                  throw new PrivateNoteError(`A watch can have up to ${MAX_TAGS} tags.`, 400);
                }
                if (nextTags.length > 0) record.tags = nextTags;
                else delete record.tags;
              }
            }
          : undefined,
      },
      onNote: space
        ? (k, text) => recordPrivateNoteWrite(did, space, k, text)
        : undefined,
      onFriendsNote: (k, value) => recordFriendsNoteWrite(did, k, value),
    });
    recordWatchWrite(did, routing.diary, rkey, record);
    // The note was removed: its likes and replies (and their notifications) go too.
    if (note !== undefined && !shownNote) {
      forgetNoteLikes(did, rkey);
      forgetNoteReplies(did, rkey);
    }

    return NextResponse.json({
      watch: {
        rkey,
        watchedAt: typeof record.watchedAt === "string" ? record.watchedAt : "",
        ...withPrecision(record),
        tags: Array.isArray(record.tags) ? record.tags : [],
        note: shownNote,
        notePrivate,
        noteFriends,
      },
    });
  } catch (err) {
    return errorResponse(err, [PrivateNoteError]);
  }
});

/**
 * Two deletes, told apart by the body:
 *
 * - { rkey }: delete one diary log (deleteWatch below).
 * - { show, season, episode } (no rkey): mark a shelf-only episode
 *   unwatched (unwatchShelfOnly below).
 */
export const DELETE = withAuth(async (agent, request) => {
  const body = await readJsonObject(request);
  if (body instanceof Response) return body;
  if (body.rkey === undefined && body.show !== undefined) {
    return unwatchShelfOnly(agent, agent.did, body);
  }
  return deleteWatch(agent, agent.did, body);
});

/**
 * Take an episode that is watched on the shelf but has no diary log (older
 * logs, imports) off the show's listItem `watchedEpisodes`, so it reads as
 * unwatched everywhere. Refuses (409) while any diary watch of the episode
 * exists: those are removed with "Delete log", which unwatches the episode
 * with the last one. The diary check reads through the same reader as the
 * log sheet's edit list (GET /api/log/watches) and runs before any write.
 *
 * Answers { unwatched } — false when the episode wasn't on the shelf.
 */
async function unwatchShelfOnly(
  agent: AuthedAgent,
  did: string,
  body: Record<string, unknown>,
) {
  const show = intField(body.show, 1);
  const season = intField(body.season, 0);
  const episode = intField(body.episode, 0);
  if (show === null || season === null || episode === null) {
    return errorJson("Invalid episode");
  }

  try {
    const routing = await resolveRouting(agent, await getSession());
    const logs = (
      await showDiaryWatches(agent, routing, show)
    ).filter((w) => w.season === season && w.episode === episode);
    if (logs.length > 0) {
      return errorJson(
        "This episode has diary logs. Delete those instead.",
        409,
      );
    }
    const unwatched = await unwatchEpisode(agent, did, show, season, episode);
    return NextResponse.json({ unwatched });
  } catch (err) {
    return upstreamError(err);
  }
}

/**
 * Delete one of the caller's own diary records, and keep the shelf right: if
 * it was a TV episode's last diary watch, the episode comes off the show's
 * listItem `watchedEpisodes` (the exact reverse of logging it), so it reads
 * as unwatched everywhere. When other watches of the episode remain the
 * shelf is left alone.
 *
 * Body: { rkey }. Answers { unwatched } — whether the episode was marked
 * unwatched — plus a `warning` when the diary record went but the shelf
 * update failed (the log is gone either way; the client says so).
 */
async function deleteWatch(
  agent: AuthedAgent,
  did: string,
  body: Record<string, unknown>,
) {
  const rkey = parseRkey(body.rkey);
  if (!rkey) return errorJson("Invalid rkey");

  let routing;
  let value: Record<string, unknown>;
  try {
    routing = await resolveRouting(agent, await getSession());
    const existing = await getRecord(agent, routing.diary, {
      repo: did,
      collection: WATCH_COLLECTION,
      rkey,
    });
    // A record that isn't a TV log (a movie an earlier import wrote) is not
    // one the app shows, so it isn't one it deletes either.
    if (!existing || !isTvMediaType(existing.value.mediaType)) {
      return errorJson("Watch not found", 404);
    }
    value = existing.value;
    // A TV episode's last log takes the episode off the shelf item: make sure
    // that can happen (the session may write the lists, the account's lists
    // have moved to at.stim.tv) before the log goes, so nothing is left
    // half-done.
    if (typeof value.season === "number" && typeof value.episode === "number") {
      await ensureOwnLists(agent, did);
    }
    await deleteRecord(agent, routing.diary, {
      repo: did,
      collection: WATCH_COLLECTION,
      rkey,
    });
    recordWatchDelete(did, routing.diary, rkey);
    // Off friends' pages now, whether or not this sign-in can reach the
    // friends space to delete the note itself (below).
    recordFriendsNoteWrite(did, rkey, null);
    // Then its private note, if this session can reach the space (best
    // effort: an orphan note is never shown).
    const space = routing.notes.spaceUri;
    await deleteNoteAfterLog({
      agent,
      did,
      notes: routing.notes,
      diary: routing.diary,
      rkey,
      onNote: space
        ? (k, text) => recordPrivateNoteWrite(did, space, k, text)
        : undefined,
      onFriendsNote: (k, value) => recordFriendsNoteWrite(did, k, value),
    });
  } catch (err) {
    return upstreamError(err);
  }

  const tmdbId = Number(value.tmdbId);
  const season = value.season;
  const episode = value.episode;
  if (
    !Number.isInteger(tmdbId) ||
    tmdbId <= 0 ||
    typeof season !== "number" ||
    typeof episode !== "number"
  ) {
    return NextResponse.json({ unwatched: false });
  }

  try {
    // The diary index is the per-episode source the rest of the app reads;
    // the deleted record is already out of it.
    const remaining = (
      await getShowWatches(agent, did, routing.diary, tmdbId)
    ).filter((w) => w.season === season && w.episode === episode);
    if (remaining.length > 0) return NextResponse.json({ unwatched: false });
    const unwatched = await unwatchEpisode(agent, did, tmdbId, season, episode);
    return NextResponse.json({ unwatched });
  } catch (err) {
    console.error("[log/watch] shelf update after delete failed", {
      did,
      tmdbId,
      season,
      episode,
      message: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json({
      unwatched: false,
      warning: "Deleted the log, but couldn't mark the episode unwatched.",
    });
  }
}
