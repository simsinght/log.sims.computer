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

export const runtime = "nodejs";

interface LogBody {
  tmdbId?: unknown;
  mediaType?: unknown;
  title?: unknown;
  watchedAt?: unknown;
  watchedAtPrecision?: unknown;
  tags?: unknown;
  note?: unknown;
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

  const mediaType = body.mediaType;
  if (mediaType !== "movie" && mediaType !== "tv") {
    return NextResponse.json({ error: "Invalid mediaType" }, { status: 400 });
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

    const { subject, alreadyWatched } = await upsertListItemWithHistory(
      agent,
      did,
      {
        tmdbId,
        mediaType,
        title,
        watchedAt,
        season,
        episode,
      },
    );
    // An undated log ("watched, date unknown") is never flagged a rewatch:
    // readers place it before every dated watch, so it is the first watch.
    const rewatch = rewatchRequested || (alreadyWatched && watchedAt !== undefined);

    const watch = await createWatch(
      agent,
      did,
      {
        subject,
        tmdbId,
        mediaType,
        watchedAt,
        watchedAtPrecision,
        rewatch,
        season,
        episode,
        tags,
        note,
      },
      routing.diary,
    );
    // Keep the Notes index (show/season/episode pages) current without a
    // rescan. Same fields createWatch wrote.
    recordWatchWrite(did, routing.diary, watch.uri.split("/").pop() ?? "", {
      tmdbId: String(tmdbId),
      mediaType,
      ...(watchedAt ? { watchedAt } : {}),
      ...(watchedAtPrecision ? { watchedAtPrecision } : {}),
      season,
      episode,
      tags,
      note,
    });

    return NextResponse.json({
      listItemUri: subject.uri,
      watchUri: watch.uri,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "PDS write failed";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
