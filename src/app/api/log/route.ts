import { NextRequest, NextResponse } from "next/server";
import { parseNewWhen } from "@/lib/watchEdit";
import { getAuthedAgent } from "@/lib/atproto/agent";
import { getSession } from "@/lib/session";
import { resolveRouting } from "@/lib/atproto/routing";
import {
  createWatch,
  upsertListItemWithHistory,
} from "@/lib/atproto/records";
import { recordWatchWrite } from "@/lib/watchIndex";
import {
  FRIENDS_SPACE_FAILED,
  PrivateNoteError,
  createWithPrivateNote,
  newNoteSpace,
  nextTid,
  parseNoteVisibility,
} from "@/lib/atproto/privateNotes";
import { recordPrivateNoteWrite } from "@/lib/privateNotesIndex";
import { ensureFriendsSpaceFor, friendsActivity, recordFriendsNoteWrite } from "@/lib/friendsNotes/server";
import { upstreamError } from "@/lib/apiErrors";
import { isTvMediaType } from "@/lib/mediaType";
import { POINTS, assertWriteBudget } from "@/lib/atproto/writeBudget";
import { errFields } from "@/lib/atproto/spaces";

export const runtime = "nodejs";

interface LogBody {
  tmdbId?: unknown;
  mediaType?: unknown;
  title?: unknown;
  watchedAt?: unknown;
  watchedAtPrecision?: unknown;
  tags?: unknown;
  note?: unknown;
  noteVisibility?: unknown;
  rewatch?: unknown;
  season?: unknown;
  episode?: unknown;
}

function normalizeTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const t of raw) {
    if (typeof t !== "string") continue;
    const tag = t.trim().toLowerCase();
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
  }
  return out;
}

function optionalInt(raw: unknown): number | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isInteger(n) || n < 0) return undefined;
  return n;
}

export async function POST(request: NextRequest) {
  const agent = await getAuthedAgent();
  if (!agent || !agent.did) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }
  const did = agent.did;

  let body: LogBody;
  try {
    body = (await request.json()) as LogBody;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const tmdbId =
    typeof body.tmdbId === "number" ? body.tmdbId : Number(body.tmdbId);
  if (!Number.isInteger(tmdbId) || tmdbId <= 0) {
    return NextResponse.json({ error: "Invalid tmdbId" }, { status: 400 });
  }

  // tvlog logs TV shows only (src/lib/mediaType.ts): "movie", or anything
  // else, is refused before anything is written.
  const mediaType = body.mediaType;
  if (!isTvMediaType(mediaType)) {
    return NextResponse.json(
      { error: "tvlog logs TV shows only (mediaType must be \"tv\")" },
      { status: 400 },
    );
  }

  const title = typeof body.title === "string" ? body.title.trim() : "";
  if (!title) {
    return NextResponse.json({ error: "Missing title" }, { status: 400 });
  }

  // Absent (or null / ""): watched, date unknown — written without the field.
  // watchedAtPrecision ("year" / "month" / "day"): a coarse date, whose
  // watchedAt is the period's local start (src/lib/watchDate.ts).
  const when = parseNewWhen(body.watchedAt, body.watchedAtPrecision);
  if (!when.ok) {
    return NextResponse.json({ error: when.error }, { status: 400 });
  }
  const { watchedAt, watchedAtPrecision } = when.value;

  const tags = normalizeTags(body.tags);
  const note =
    typeof body.note === "string" && body.note.trim()
      ? body.note.trim()
      : undefined;
  // The owner's choice for this note ("public" / "private"); absent: the
  // account's default (routing.notes), as before.
  const visibility = parseNoteVisibility(body.noteVisibility);
  if (!visibility.ok) {
    return NextResponse.json({ error: "Invalid noteVisibility" }, { status: 400 });
  }
  // The log sheet no longer has a Rewatch checkbox: the flag is derived below
  // from the account's history. An explicit `rewatch: true` is still honoured
  // so a client can expose the choice again without a route change.
  const rewatchRequested = body.rewatch === true;
  const season = optionalInt(body.season);
  const episode = optionalInt(body.episode);

  try {
    // Shelf listItem stays on the public repo; only the diary watch record
    // follows the routing (diary space for spike accounts).
    const routing = await resolveRouting(agent, await getSession());

    // Where the note goes (routing.notes, or the owner's choice for this
    // note): inside the log, or — private — an at.stim.tv.note in the diary
    // space written BEFORE anything public, under the log's rkey; never the
    // public record. A private choice this session can't write is refused
    // (newNoteSpace throws), not made public.
    const privateSpace = note
      ? newNoteSpace(routing.notes, routing.diary, visibility.value)
      : null;
    // Friends-only: the friends space (members = the account's tvlog
    // mutuals) instead of the diary space; created on first use, before
    // anything is written (a failure there saves nothing).
    const friendsNote = privateSpace !== null && privateSpace === routing.notes.friends?.spaceUri;
    if (friendsNote) {
      try {
        await ensureFriendsSpaceFor(agent, did);
      } catch (err) {
        console.error("[log] friends space create failed; nothing saved", errFields(err));
        throw new PrivateNoteError(FRIENDS_SPACE_FAILED, 503);
      }
      friendsActivity(agent, did);
    }

    // A server known to be refusing this account's writes right now: say so
    // before writing anything, rather than fail halfway (shelf written, log
    // not). Shelf item (create at most) + the log + a private note.
    assertWriteBudget(did, 2 * POINTS.create + (privateSpace ? POINTS.update : 0));

    const writePublic = async (rkey?: string) => {
      const { subject, alreadyWatched } = await upsertListItemWithHistory(
        agent,
        did,
        {
          tmdbId,
          title,
          watchedAt,
          season,
          episode,
        },
      );
      // An undated log ("watched, date unknown") is never flagged a rewatch:
      // readers place it before every dated watch, so it is the first watch.
      const rewatch =
        rewatchRequested || (alreadyWatched && watchedAt !== undefined);

      const watch = await createWatch(
        agent,
        did,
        {
          subject,
          tmdbId,
          watchedAt,
          watchedAtPrecision,
          rewatch,
          season,
          episode,
          tags,
          note: privateSpace ? undefined : note,
          rkey,
        },
        routing.diary,
      );
      return { subject, watch };
    };

    let written: Awaited<ReturnType<typeof writePublic>>;
    if (privateSpace && note) {
      const rkey = nextTid();
      written = await createWithPrivateNote({
        agent,
        did,
        spaceUri: privateSpace,
        rkey,
        text: note,
        log: { tmdbId: String(tmdbId), mediaType, season, episode },
        writePublic: () => writePublic(rkey),
        onNote: friendsNote ? undefined : (k, text) => recordPrivateNoteWrite(did, privateSpace, k, text),
        onRecord: friendsNote ? (k, value) => recordFriendsNoteWrite(did, k, value) : undefined,
      });
    } else {
      written = await writePublic();
    }
    const { subject, watch } = written;
    // Keep the Notes index (show/season/episode pages) current without a
    // rescan. Same fields createWatch wrote (a private note isn't one).
    recordWatchWrite(did, routing.diary, watch.uri.split("/").pop() ?? "", {
      tmdbId: String(tmdbId),
      mediaType,
      ...(watchedAt ? { watchedAt } : {}),
      ...(watchedAtPrecision ? { watchedAtPrecision } : {}),
      season,
      episode,
      tags,
      note: privateSpace ? undefined : note,
    });

    return NextResponse.json({
      listItemUri: subject.uri,
      watchUri: watch.uri,
    });
  } catch (err) {
    if (err instanceof PrivateNoteError) {
      // `reauth: "friends"` lets the sheet offer the sign-in that allows
      // friends-only notes; no X-Tvlog-Reauth header, so no global card.
      return NextResponse.json(
        { error: err.message, ...(err.reauth ? { reauth: err.reauth } : {}) },
        { status: err.status },
      );
    }
    return upstreamError(err);
  }
}
