/**
 * The Notes section and "Watched by" line of show, season and episode pages
 * (src/components/NotesHere.tsx), and the full notes page
 * (/show/<id>/notes). Server only.
 *
 * Friends (the Friends tab): notes by the viewer's CURRENT tvlog mutuals:
 *  - public notes, from the appview index (peopleHereStore.mutualPublicNotes:
 *    the public diary of mutuals indexed here, else their recent public logs
 *    in network_logs); mutuality is part of the query, so it is checked at
 *    render;
 *  - friends-only notes, the existing path (friendNotesForPage: metadata
 *    from friend_notes, text fetched with the viewer's own credential,
 *    mutuality checked again after the fetch, never stored in SQLite).
 * You (the You tab): the viewer's own notes (getShowDiaryWatches, as the
 * section always showed).
 * Watched by: the people the viewer follows on tvlog (the Activity row's
 * audience, one-way) who logged it publicly; index only, no PDS call.
 *
 * Every failure degrades to nothing. Metrics carry counts only.
 */
import type { Agent } from "@atproto/api";
import { getStore } from "@/lib/appview/service";
import { friendNotesForPage, accountHandle } from "@/lib/friendsNotes/server";
import { profilesFor } from "@/lib/friends/server";
import { friendName } from "@/lib/friends/feed";
import { count } from "@/lib/metrics/counters";
import { getShowDiaryWatches } from "@/lib/showNotes";
import { getSeasonEpisodes } from "@/lib/tmdb";
import type { EpisodeWatch } from "@/lib/watchIndex";
import type { WatchPrecision } from "@/lib/watchDate";

export interface Where {
  tmdbId: number;
  season?: number;
  episode?: number;
}

export interface HereNote {
  key: string;
  author: string;
  rkey: string;
  text: string;
  // When (ISO): the watch for a public note, the last write for a friends-only one.
  at: string;
  atPrecision?: WatchPrecision;
  // Episode label on show and season pages ("S2 · E4 — Title").
  label?: string;
  // The author, on friends' notes.
  name?: string;
  avatar?: string | null;
  home: "public" | "friends" | "private";
  tags?: string[];
}

// How many rows the page sections preview.
export const PREVIEW_ROWS = 3;
// The full page's slice, and how far it reads.
export const PAGE_ROWS = 30;
const FULL_LIMIT = 300;

function store() {
  try {
    return getStore();
  } catch {
    return null;
  }
}

// "S2 · E4 — Title" (just "S2 · E4" when TMDB has no title for it).
function episodeLabel(season: number, episode: number, name?: string): string {
  const base = `S${season} · E${episode}`;
  const trimmed = name?.trim();
  return trimmed ? `${base} — ${trimmed}` : base;
}

async function episodeNames(tmdbId: number, seasons: number[]): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  await Promise.all(
    [...new Set(seasons)].map(async (s) => {
      const eps = await getSeasonEpisodes(tmdbId, s).catch(() => []);
      for (const e of eps) names.set(`${s}-${e.episodeNumber}`, e.name);
    }),
  );
  return names;
}

/**
 * Friends' notes here, newest first: public notes and friends-only notes of
 * current mutuals, merged. `full`: the notes page (more rows); otherwise the
 * page section. Also whether friends-only notes exist that this sign-in
 * can't read.
 */
export async function friendsNotesHere(opts: {
  agent: Agent;
  viewer: string;
  access: "ok" | "reauth" | "unavailable" | undefined;
  where: Where;
  guest?: () => Promise<boolean>;
  full?: boolean;
}): Promise<{ items: HereNote[]; needsGrant: boolean; more: boolean }> {
  const st = store();
  if (!st) return { items: [], needsGrant: false, more: false };
  const onEpisode = opts.where.episode !== undefined;
  let pub: ReturnType<typeof st.mutualPublicNotes> = [];
  try {
    pub = st.mutualPublicNotes(opts.viewer, opts.where, opts.full ? FULL_LIMIT : 20);
  } catch {
    count("notesHere.publicReadFailures");
  }
  const [friendsOnly, profiles] = await Promise.all([
    friendNotesForPage({
      agent: opts.agent,
      viewer: opts.viewer,
      access: opts.access,
      where: opts.where,
      guest: opts.guest,
      ...(opts.full ? { perPage: 40 } : {}),
    }),
    profilesFor([...new Set(pub.map((r) => r.did))], 800).catch(() => new Map()),
  ]);
  const names = onEpisode
    ? new Map<string, string>()
    : await episodeNames(opts.where.tmdbId, [
        ...pub.map((r) => r.season),
        ...friendsOnly.items.flatMap((it) => (it.season === null ? [] : [it.season])),
      ]);
  const seen = new Set<string>();
  const items: HereNote[] = [];
  for (const it of friendsOnly.items) {
    const key = `${it.did}/${it.rkey}`;
    seen.add(key);
    items.push({
      key,
      author: it.did,
      rkey: it.rkey,
      text: it.text,
      at: new Date(it.updatedMs || Date.now()).toISOString(),
      name: it.name,
      avatar: it.avatar,
      home: "friends",
      ...(!onEpisode && it.season !== null && it.episode !== null
        ? { label: episodeLabel(it.season, it.episode, names.get(`${it.season}-${it.episode}`)) }
        : {}),
    });
  }
  for (const r of pub) {
    const key = `${r.did}/${r.rkey}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const p = profiles.get(r.did) ?? null;
    const handle = p?.handle ?? accountHandle(st, r.did);
    items.push({
      key,
      author: r.did,
      rkey: r.rkey,
      text: r.note,
      at: new Date(r.watchedMs).toISOString(),
      name: friendName(p) ?? handle ?? "Friend",
      avatar: p?.avatar ?? null,
      home: "public",
      ...(!onEpisode ? { label: episodeLabel(r.season, r.episode, names.get(`${r.season}-${r.episode}`)) } : {}),
    });
  }
  items.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.key < b.key ? -1 : 1));
  count("notesHere.friendRows", items.length);
  return { items, needsGrant: friendsOnly.needsGrant, more: friendsOnly.more };
}

/** The viewer's own notes here, newest watch first. */
export async function ownNotesHere(
  author: string,
  where: Where,
  diary?: Promise<EpisodeWatch[]>,
): Promise<HereNote[]> {
  const watches = (await (diary ?? getShowDiaryWatches(where.tmdbId, "notes"))).filter(
    (w) =>
      w.note &&
      (where.season === undefined || w.season === where.season) &&
      (where.episode === undefined || w.episode === where.episode),
  );
  if (watches.length === 0) return [];
  const names = where.episode !== undefined ? new Map<string, string>() : await episodeNames(where.tmdbId, watches.map((w) => w.season));
  return watches
    .map((w) => ({
      key: w.rkey,
      author,
      rkey: w.rkey,
      text: w.note as string,
      at: w.watchedAt,
      ...(w.watchedAtPrecision ? { atPrecision: w.watchedAtPrecision } : {}),
      home: (w.notePrivate ? "private" : w.noteFriends ? "friends" : "public") as HereNote["home"],
      ...(where.episode === undefined ? { label: episodeLabel(w.season, w.episode, names.get(`${w.season}-${w.episode}`)) } : {}),
      ...(w.tags && w.tags.length > 0 ? { tags: w.tags } : {}),
    }))
    .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}

/** The preview: newest first, at most PREVIEW_ROWS, one per person. */
export function previewRows(items: readonly HereNote[]): HereNote[] {
  const out: HereNote[] = [];
  const people = new Set<string>();
  for (const it of items) {
    if (people.has(it.author)) continue;
    people.add(it.author);
    out.push(it);
    if (out.length >= PREVIEW_ROWS) break;
  }
  return out;
}

export interface Watcher {
  did: string;
  name: string;
  handle: string | null;
  avatar: string | null;
  lastAt: string;
  // Their note on it (an episode page), when they wrote a public one.
  noteRkey: string | null;
}

/**
 * "Watched by": the people the viewer follows on tvlog who logged this
 * publicly (a show: any episode of it), newest first, at most 50, and how
 * many in all. Index only; names from the cached profiles.
 */
export async function watchedByHere(viewer: string, where: Where): Promise<{ people: Watcher[]; total: number }> {
  const st = store();
  if (!st) return { people: [], total: 0 };
  try {
    const { rows, total } = st.watchersHere(viewer, where, 50);
    if (rows.length === 0) return { people: [], total: 0 };
    const profiles = await profilesFor(rows.map((r) => r.did), 800).catch(() => new Map());
    const people = rows.map((r) => {
      const p = profiles.get(r.did) ?? null;
      const handle = p?.handle ?? accountHandle(st, r.did);
      return {
        did: r.did,
        name: friendName(p) ?? handle ?? "Someone",
        handle,
        avatar: p?.avatar ?? null,
        lastAt: new Date(r.lastMs).toISOString(),
        noteRkey: r.noteRkey,
      };
    });
    count("notesHere.watchers", total);
    return { people, total };
  } catch {
    count("notesHere.watchersReadFailures");
    return { people: [], total: 0 };
  }
}
