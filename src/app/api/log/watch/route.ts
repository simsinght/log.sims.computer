import { NextRequest, NextResponse } from "next/server";
import { getAuthedAgent } from "@/lib/atproto/agent";
import { getSession } from "@/lib/session";
import { resolveRouting } from "@/lib/atproto/routing";
import { WATCH_COLLECTION } from "@/lib/atproto/records";
import { deleteRecord, getRecord } from "@/lib/atproto/write";
import {
  PrivateNoteError,
  deleteNoteAfterLog,
  editLog,
} from "@/lib/atproto/privateNotes";
import { recordPrivateNoteWrite } from "@/lib/privateNotesIndex";
import { unwatchEpisode } from "@/lib/atproto/unwatchEpisode";
import { showDiaryWatches } from "@/lib/appview/readers";
import { withPrecision, type WatchPrecision } from "@/lib/watchDate";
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
  parseRkey,
} from "@/lib/watchEdit";

export const runtime = "nodejs";

async function readBody(
  request: NextRequest,
): Promise<Record<string, unknown> | null> {
  try {
    const body = (await request.json()) as unknown;
    return body && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function bad(error: string, status = 400) {
  return NextResponse.json({ error }, { status });
}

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
 * Body: { rkey, watchedAt?, watchedAtPrecision?, tags?, note? } — `tags: []`
 * / `note: ""` remove them, and `watchedAt: null` makes the log undated
 * ("date unknown": the field is removed from the record, with any
 * watchedAtPrecision). A new watchedAt comes with its watchedAtPrecision
 * ("year" / "month" / "day"), or without one (or null) for an exact time,
 * which removes the field. The shelf (Popfeed listItem) holds no dates, so it is not touched.
 */
export async function PUT(request: NextRequest) {
  const agent = await getAuthedAgent();
  if (!agent || !agent.did) return bad("Not authenticated", 401);
  const did = agent.did;

  const body = await readBody(request);
  if (!body) return bad("Invalid JSON body");
  const rkey = parseRkey(body.rkey);
  if (!rkey) return bad("Invalid rkey");

  // null: clear it (watched, date unknown), and any precision with it.
  let watchedAt: string | null | undefined;
  // null: none (watchedAt is exact). Only taken with a new watchedAt: the two
  // are one value, so a new watchedAt without it is exact.
  let precision: WatchPrecision | null = null;
  let tags: string[] | undefined;
  let note: string | undefined;
  if (body.watchedAt === null) {
    watchedAt = null;
    if (body.watchedAtPrecision !== undefined && body.watchedAtPrecision !== null) {
      return bad("watchedAtPrecision needs a watchedAt");
    }
  } else if (body.watchedAt !== undefined) {
    const r = checkWatchedAt(body.watchedAt);
    if (!r.ok) return bad(r.error);
    watchedAt = r.value;
    const p = checkPrecision(body.watchedAtPrecision);
    if (!p.ok) return bad(p.error);
    precision = p.value;
  } else if (body.watchedAtPrecision !== undefined) {
    return bad("watchedAtPrecision is sent with watchedAt");
  }
  if (body.tags !== undefined) {
    const r = checkTags(body.tags);
    if (!r.ok) return bad(r.error);
    tags = r.value;
  }
  if (body.note !== undefined) {
    const r = checkNote(body.note);
    if (!r.ok) return bad(r.error);
    note = r.value;
  }
  if (watchedAt === undefined && tags === undefined && note === undefined) {
    return bad("Nothing to change");
  }

  try {
    const routing = await resolveRouting(agent, await getSession());
    // The note follows routing.notes (private notes: space first, then the
    // public log without one); see editLog in @/lib/atproto/privateNotes.
    const space = routing.notes.spaceUri;
    const changesOther = watchedAt !== undefined || tags !== undefined;
    const { record, note: shownNote, notePrivate } = await editLog({
      agent,
      did,
      diary: routing.diary,
      notes: routing.notes,
      rkey,
      edit: {
        note,
        apply: changesOther
          ? (record) => {
              // watchedAt and watchedAtPrecision are one value: null drops
              // both; a new watchedAt without a precision is exact.
              if (watchedAt === null) {
                delete record.watchedAt;
                delete record.watchedAtPrecision;
              } else if (watchedAt !== undefined) {
                record.watchedAt = watchedAt;
                if (precision) record.watchedAtPrecision = precision;
                else delete record.watchedAtPrecision;
              }
              if (tags !== undefined) {
                if (tags.length > 0) record.tags = tags;
                else delete record.tags;
              }
            }
          : undefined,
      },
      onNote: space
        ? (k, text) => recordPrivateNoteWrite(did, space, k, text)
        : undefined,
    });
    recordWatchWrite(did, routing.diary, rkey, record);

    return NextResponse.json({
      watch: {
        rkey,
        watchedAt: typeof record.watchedAt === "string" ? record.watchedAt : "",
        ...withPrecision(record),
        tags: Array.isArray(record.tags) ? record.tags : [],
        note: shownNote,
        notePrivate,
      },
    });
  } catch (err) {
    if (err instanceof PrivateNoteError) return bad(err.message, err.status);
    const message = err instanceof Error ? err.message : "PDS write failed";
    return bad(message, 502);
  }
}

/**
 * Two deletes, told apart by the body:
 *
 * - { rkey }: delete one diary log (deleteWatch below).
 * - { show, season, episode } (no rkey): mark a shelf-only episode
 *   unwatched (unwatchShelfOnly below).
 */
export async function DELETE(request: NextRequest) {
  const agent = await getAuthedAgent();
  if (!agent || !agent.did) return bad("Not authenticated", 401);

  const body = await readBody(request);
  if (!body) return bad("Invalid JSON body");
  if (body.rkey === undefined && body.show !== undefined) {
    return unwatchShelfOnly(agent, agent.did, body);
  }
  return deleteWatch(agent, agent.did, body);
}

type AuthedAgent = NonNullable<Awaited<ReturnType<typeof getAuthedAgent>>>;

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
    return bad("Invalid episode");
  }

  try {
    const routing = await resolveRouting(agent, await getSession());
    const logs = (
      await showDiaryWatches(agent as AuthedAgent & { did: string }, routing, show)
    ).filter((w) => w.season === season && w.episode === episode);
    if (logs.length > 0) {
      return bad(
        "This episode has diary logs. Delete those instead.",
        409,
      );
    }
    const unwatched = await unwatchEpisode(agent, did, show, season, episode);
    return NextResponse.json({ unwatched });
  } catch (err) {
    const message = err instanceof Error ? err.message : "PDS write failed";
    return bad(message, 502);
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
  if (!rkey) return bad("Invalid rkey");

  let routing;
  let value: Record<string, unknown>;
  try {
    routing = await resolveRouting(agent, await getSession());
    const existing = await getRecord(agent, routing.diary, {
      repo: did,
      collection: WATCH_COLLECTION,
      rkey,
    });
    if (!existing) return bad("Watch not found", 404);
    value = existing.value;
    await deleteRecord(agent, routing.diary, {
      repo: did,
      collection: WATCH_COLLECTION,
      rkey,
    });
    recordWatchDelete(did, routing.diary, rkey);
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
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "PDS write failed";
    return bad(message, 502);
  }

  const tmdbId = Number(value.tmdbId);
  const season = value.season;
  const episode = value.episode;
  if (
    value.mediaType !== "tv" ||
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
