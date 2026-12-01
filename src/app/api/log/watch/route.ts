import { NextRequest, NextResponse } from "next/server";
import { getAuthedAgent } from "@/lib/atproto/agent";
import { getSession } from "@/lib/session";
import { resolveRouting } from "@/lib/atproto/routing";
import { WATCH_COLLECTION } from "@/lib/atproto/records";
import { deleteRecord, getRecord, putRecord } from "@/lib/atproto/write";
import { unwatchEpisode } from "@/lib/atproto/unwatchEpisode";
import {
  getShowWatches,
  recordWatchDelete,
  recordWatchWrite,
} from "@/lib/watchIndex";
import {
  checkNote,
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

/**
 * Edit one of the caller's own diary records (computer.sims.log.watch): a
 * read-modify-write of the same record, same rkey, wherever the diary lives
 * (resolveRouting — the diary space for spaces accounts, failing closed), like
 * PUT /api/log/note. Only the fields sent change; every other field is kept.
 *
 * Body: { rkey, watchedAt?, tags?, note? } — `tags: []` / `note: ""` remove
 * them. The shelf (Popfeed listItem) holds no dates, so it is not touched.
 */
export async function PUT(request: NextRequest) {
  const agent = await getAuthedAgent();
  if (!agent || !agent.did) return bad("Not authenticated", 401);
  const did = agent.did;

  const body = await readBody(request);
  if (!body) return bad("Invalid JSON body");
  const rkey = parseRkey(body.rkey);
  if (!rkey) return bad("Invalid rkey");

  let watchedAt: string | undefined;
  let tags: string[] | undefined;
  let note: string | undefined;
  if (body.watchedAt !== undefined) {
    const r = checkWatchedAt(body.watchedAt);
    if (!r.ok) return bad(r.error);
    watchedAt = r.value;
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
    const existing = await getRecord(agent, routing.diary, {
      repo: did,
      collection: WATCH_COLLECTION,
      rkey,
    });
    if (!existing) return bad("Watch not found", 404);

    const record: Record<string, unknown> = { ...existing.value };
    if (watchedAt !== undefined) record.watchedAt = watchedAt;
    if (tags !== undefined) {
      if (tags.length > 0) record.tags = tags;
      else delete record.tags;
    }
    if (note !== undefined) {
      if (note) record.note = note;
      else delete record.note;
    }

    await putRecord(agent, routing.diary, {
      repo: did,
      collection: WATCH_COLLECTION,
      rkey,
      record,
      validate: false,
    });
    recordWatchWrite(did, routing.diary, rkey, record);

    return NextResponse.json({
      watch: {
        rkey,
        watchedAt: record.watchedAt,
        tags: Array.isArray(record.tags) ? record.tags : [],
        note: typeof record.note === "string" ? record.note : null,
      },
    });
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
export async function DELETE(request: NextRequest) {
  const agent = await getAuthedAgent();
  if (!agent || !agent.did) return bad("Not authenticated", 401);
  const did = agent.did;

  const body = await readBody(request);
  if (!body) return bad("Invalid JSON body");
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
