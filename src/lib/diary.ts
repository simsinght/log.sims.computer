import type { Agent } from "@atproto/api";
import { listWatches, type WatchRecord } from "@/lib/atproto/records";
import { PUBLIC_REPO, type WriteDestination } from "@/lib/atproto/write";
import { getTitle } from "@/lib/tmdb";
import type { WatchPrecision } from "@/lib/watchDate";

// One TV diary log (a movie log is skipped by toWatchRecord).
export interface DiaryEntry {
  uri: string;
  tmdbId: string;
  title: string;
  year: string | null;
  // "" when the log has no date (watched, date unknown).
  watchedAt: string;
  // Coarse date (src/lib/watchDate.ts); absent = exact (or undated).
  watchedAtPrecision?: WatchPrecision;
  rewatch: boolean;
  season?: number;
  episode?: number;
  tags: string[];
  note?: string;
}

export interface DiaryDay {
  // UTC "YYYY-MM-DD", or "" for the logs with no date (always last).
  date: string;
  entries: DiaryEntry[];
}

// UTC calendar date of an ISO timestamp ("" for an undated log). Server-side grouping can only be UTC
// (the server never knows the viewer's timezone), so a 9:15 PM Pacific watch
// (stored as 04:15Z) lands on the next day here. UI that shows days to a
// person should regroup in the browser, in the viewer's timezone.
function utcDayKey(iso: string): string {
  return Number.isNaN(Date.parse(iso)) ? "" : iso.slice(0, 10);
}

async function resolveTitles(
  watches: WatchRecord[],
): Promise<Map<string, { title: string; year: string | null }>> {
  const ids = new Set<number>();
  for (const w of watches) {
    const id = Number(w.tmdbId);
    if (Number.isInteger(id) && id > 0) ids.add(id);
  }

  const resolved = new Map<string, { title: string; year: string | null }>();
  await Promise.all(
    [...ids].map(async (id) => {
      try {
        const t = await getTitle("tv", id);
        resolved.set(String(id), { title: t.title, year: t.year });
      } catch {
        // Leave unresolved; the view falls back to the id.
      }
    }),
  );
  return resolved;
}

// Flat diary entries, newest watchedAt first, with titles resolved. Entries
// with no watchedAt (watched, date unknown) come last.
export async function listDiaryEntries(
  agent: Agent,
  did: string,
  limit = 50,
  dest: WriteDestination = PUBLIC_REPO,
): Promise<DiaryEntry[]> {
  const watches = await listWatches(agent, did, limit, dest);
  const titles = await resolveTitles(watches);

  const entries: DiaryEntry[] = watches.map((w) => {
    const resolved = titles.get(w.tmdbId);
    return {
      uri: w.uri,
      tmdbId: w.tmdbId,
      title: resolved?.title ?? `TV #${w.tmdbId}`,
      year: resolved?.year ?? null,
      watchedAt: w.watchedAt,
      ...(w.watchedAtPrecision ? { watchedAtPrecision: w.watchedAtPrecision } : {}),
      rewatch: w.rewatch,
      season: w.season,
      episode: w.episode,
      tags: w.tags,
      note: w.note,
    };
  });

  return entries;
}

// Diary grouped by **UTC** day (newest first) — what GET /api/diary returns.
// Day keys are UTC dates, not the viewer's local dates; don't render them as
// a person's days without regrouping client-side (see utcDayKey above).
export async function buildDiary(
  agent: Agent,
  did: string,
  limit = 50,
  dest: WriteDestination = PUBLIC_REPO,
): Promise<DiaryDay[]> {
  const entries = await listDiaryEntries(agent, did, limit, dest);
  const byDay = new Map<string, DiaryEntry[]>();
  for (const entry of entries) {
    const key = utcDayKey(entry.watchedAt);
    const bucket = byDay.get(key);
    if (bucket) bucket.push(entry);
    else byDay.set(key, [entry]);
  }

  return [...byDay.entries()]
    .sort((a, b) => (a[0] < b[0] ? 1 : -1))
    .map(([date, dayEntries]) => ({ date, entries: dayEntries }));
}
