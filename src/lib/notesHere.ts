/**
 * The Notes section and "Watched by" line of show, season and episode pages
 * (src/components/NotesHere.tsx), and the full notes page
 * (/show/<id>/notes). Server only.
 *
 * All: public notes by everyone the index knows (peopleHereStore.
 *   publicNotesHere: the public diary of accounts indexed here, else the
 *   recent public logs of followed accounts in network_logs).
 * Following: the people the viewer follows on tvlog (the Activity row's
 *   `follows`, as Watched by): their public notes, plus friends-only notes
 *   of those who are mutuals, the existing path (friendNotesForPage:
 *   metadata from friend_notes, text fetched with the viewer's own
 *   credential, mutuality checked again after the fetch, never stored in
 *   SQLite). The page renders the public rows first; the friends-only ones
 *   join when they arrive (NotesTabs).
 * You: the viewer's own notes (getShowDiaryWatches, as before).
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
import { handleAsName } from "@/lib/displayName";
import { count } from "@/lib/metrics/counters";
import { getShowDiaryWatches } from "@/lib/showNotes";
import { getSeasonEpisodes, getShowDetailShared } from "@/lib/tmdb";
import type { EpisodeWatch } from "@/lib/watchIndex";
import type { HereNote } from "@/lib/notesHereCore";
import { ratingRkey } from "@/lib/ratings";
import { favoriteKind } from "@/lib/favorites";
import { popfeedReadOn } from "@/lib/sources/read";
import { hiddenDids } from "@/lib/sources/popfeedIngest";
import type { PopfeedNoteFull } from "@/lib/appview/popfeedStore";
export { PREVIEW_ROWS, mergeNotes, previewRows, type HereNote } from "@/lib/notesHereCore";


export interface Where {
  tmdbId: number;
  season?: number;
  episode?: number;
}


// How many rows each source reads for the preview (enough to pick three
// people when one wrote a lot).
const PREVIEW_READ = 12;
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

type Store = NonNullable<ReturnType<typeof store>>;

// A note row's line for what it is on, on a show or season page: an
// episode's "S2 · E4 — Title", a season note's "Season 2" (on the show page
// only), nothing for a note on the show itself.
function subjectLabel(where: Where, season: number | null, episode: number | null, names: Map<string, string>): string | undefined {
  if (where.episode !== undefined || season === null) return undefined;
  if (episode === null) return where.season === undefined ? (season === 0 ? "Specials" : `Season ${season}`) : undefined;
  return episodeLabel(season, episode, names.get(`${season}-${episode}`));
}

interface NoteIn {
  did: string;
  rkey: string;
  season: number | null;
  episode: number | null;
  note: string;
  watchedMs: number;
  // Popfeed-sourced (src/lib/sources/popfeedNotes.ts): dated to the day of
  // its log, and text its author flagged as a spoiler.
  day?: boolean;
  spoiler?: boolean;
}

async function withNames(st: Store, where: Where, rows: NoteIn[]): Promise<HereNote[]> {
  if (rows.length === 0) return [];
  const onEpisode = where.episode !== undefined;
  const [profiles, names] = await Promise.all([
    profilesFor([...new Set(rows.map((r) => r.did))], 800).catch(() => new Map()),
    onEpisode
      ? Promise.resolve(new Map<string, string>())
      : episodeNames(where.tmdbId, rows.flatMap((r) => (r.season !== null && r.episode !== null ? [r.season] : []))),
  ]);
  return rows.map((r) => {
    const p = profiles.get(r.did) ?? null;
    const handle = p?.handle ?? accountHandle(st, r.did);
    const label = subjectLabel(where, r.season, r.episode, names);
    return {
      key: `${r.did}/${r.rkey}`,
      author: r.did,
      rkey: r.rkey,
      text: r.note,
      at: new Date(r.watchedMs).toISOString(),
      ...(r.day ? { atPrecision: "day" as const } : {}),
      name: friendName(p) ?? handleAsName(handle) ?? "Someone",
      avatar: p?.avatar ?? null,
      home: "public" as const,
      ...(label ? { label } : {}),
      ...(r.spoiler ? { spoiler: true } : {}),
    };
  });
}

function popfeedNoteIn(n: PopfeedNoteFull): NoteIn {
  return {
    did: n.did,
    rkey: n.rkey,
    season: n.season,
    episode: n.episode,
    note: n.text,
    watchedMs: n.atMs,
    ...(n.dayPrecision ? { day: true } : {}),
    ...(n.spoiler ? { spoiler: true } : {}),
  };
}

/**
 * Popfeed TV reviews and notes with text here (src/lib/appview/
 * popfeedStore.ts), as notes: none with TVLOG_POPFEED=off, none by a hidden
 * account. Index only.
 */
function popfeedNotesHere(st: Store, viewer: string | null, where: Where, limit: number, audience: "all" | "following"): NoteIn[] {
  if (!popfeedReadOn()) return [];
  const hidden = hiddenDids();
  return st.popfeedNotesHere(viewer, where, limit, audience).filter((n) => !hidden.has(n.did)).map(popfeedNoteIn);
}

/**
 * Public notes here, newest first: by everyone the index knows ("all") or
 * by the people the viewer follows on tvlog ("following"). One SQLite read
 * per source along an index with a LIMIT, then cached profiles. Never
 * rejects.
 */
export async function publicNotesHere(
  viewer: string | null,
  where: Where,
  audience: "all" | "following",
  full = false,
): Promise<HereNote[]> {
  const st = store();
  if (!st || (audience === "following" && !viewer)) return [];
  try {
    const limit = full ? FULL_LIMIT : PREVIEW_READ;
    // tvlog's public notes and Popfeed's, one list newest first.
    const rows: NoteIn[] = [...st.publicNotesHere(viewer, where, limit, audience), ...popfeedNotesHere(st, viewer, where, limit, audience)]
      .sort((x, y) => y.watchedMs - x.watchedMs || (x.did < y.did ? -1 : x.did > y.did ? 1 : x.rkey < y.rkey ? -1 : 1))
      .slice(0, limit);
    const items = await withNames(st, where, rows);
    count("notesHere.publicRows", items.length);
    return items;
  } catch {
    count("notesHere.publicReadFailures");
    return [];
  }
}

/**
 * Friends-only notes here (the Following tab's other half): by the
 * viewer's current mutuals, read with the viewer's own credential
 * (friendNotesForPage: its own time budget; mutuality rechecked after the
 * fetch; text never stored). Never rejects.
 */
export async function friendsOnlyHere(opts: {
  agent: Agent;
  viewer: string;
  access: "ok" | "reauth" | "unavailable" | undefined;
  where: Where;
  guest?: () => Promise<boolean>;
  full?: boolean;
}): Promise<{ items: HereNote[]; needsGrant: boolean; more: boolean }> {
  try {
    const onEpisode = opts.where.episode !== undefined;
    const r = await friendNotesForPage({
      agent: opts.agent,
      viewer: opts.viewer,
      access: opts.access,
      where: opts.where,
      guest: opts.guest,
      ...(opts.full ? { perPage: 40 } : {}),
    });
    const names = onEpisode
      ? new Map<string, string>()
      : await episodeNames(opts.where.tmdbId, r.items.flatMap((it) => (it.season === null ? [] : [it.season])));
    const items: HereNote[] = r.items.map((it) => ({
      key: `${it.did}/${it.rkey}`,
      author: it.did,
      rkey: it.rkey,
      text: it.text,
      at: new Date(it.updatedMs || Date.now()).toISOString(),
      name: it.name,
      avatar: it.avatar,
      home: "friends" as const,
      ...(!onEpisode && it.season !== null && it.episode !== null
        ? { label: episodeLabel(it.season, it.episode, names.get(`${it.season}-${it.episode}`)) }
        : {}),
    }));
    return { items, needsGrant: r.needsGrant, more: r.more };
  } catch {
    return { items: [], needsGrant: false, more: false };
  }
}

/**
 * The viewer's own notes as rows among other people's (the All tab): all of
 * them, public, friends-only and private (only the viewer sees this page's
 * All with them), headed by the viewer's name and avatar like everyone's,
 * and marked `own` so a non-public one says where it is kept.
 */
export async function ownAsAuthor(viewer: string, mine: readonly HereNote[]): Promise<HereNote[]> {
  if (mine.length === 0) return [];
  const st = store();
  const p = (await profilesFor([viewer], 800).catch(() => new Map())).get(viewer) ?? null;
  const handle = p?.handle ?? (st ? accountHandle(st, viewer) : null);
  const name = friendName(p) ?? handleAsName(handle) ?? "You";
  return mine.map((m) => ({ ...m, name, avatar: p?.avatar ?? null, own: true }));
}

/**
 * The viewer's own Popfeed notes here (their reviews and notes with text):
 * in You, and among everyone's in All, like their tvlog notes. Index only.
 */
export async function ownPopfeedNotesHere(viewer: string, where: Where): Promise<HereNote[]> {
  const st = store();
  if (!st || !popfeedReadOn() || hiddenDids().has(viewer)) return [];
  try {
    const rows = st.popfeedNotesBy(viewer, where).map(popfeedNoteIn);
    const names = where.episode !== undefined ? new Map<string, string>() : await episodeNames(where.tmdbId, rows.flatMap((r) => (r.season !== null && r.episode !== null ? [r.season] : [])));
    return rows.map((r) => {
      const label = subjectLabel(where, r.season, r.episode, names);
      return {
        key: `${r.did}/${r.rkey}`,
        author: viewer,
        rkey: r.rkey,
        text: r.note,
        at: new Date(r.watchedMs).toISOString(),
        ...(r.day ? { atPrecision: "day" as const } : {}),
        home: "public" as const,
        ...(label ? { label } : {}),
        ...(r.spoiler ? { spoiler: true } : {}),
      };
    });
  } catch {
    count("notesHere.publicReadFailures");
    return [];
  }
}

/** The viewer's own notes here (their tvlog logs' and their Popfeed ones), newest first. */
export async function ownNotesHere(
  author: string,
  where: Where,
  diary?: Promise<EpisodeWatch[]>,
): Promise<HereNote[]> {
  const [all, popfeed] = await Promise.all([diary ?? getShowDiaryWatches(where.tmdbId, "notes"), ownPopfeedNotesHere(author, where)]);
  const watches = all.filter(
    (w) =>
      w.note &&
      (where.season === undefined || w.season === where.season) &&
      (where.episode === undefined || w.episode === where.episode),
  );
  if (watches.length === 0) return popfeed;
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
    .concat(popfeed)
    .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}

/**
 * "Watched by" (the avatar stack beside the title on show and episode
 * pages): on. One line to hold it back: false, and nothing renders and its
 * query never runs.
 */
export const WATCHED_BY_ENABLED = true;

export interface Watcher {
  did: string;
  name: string;
  handle: string | null;
  avatar: string | null;
  lastAt: string;
  // Their note on it (an episode page), when they wrote a public one.
  noteRkey: string | null;
  // Their own rating of this very subject (1-10; no inheritance), when the
  // index holds one, and whether it is one of their favorites.
  rating?: number;
  favorite?: boolean;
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
        name: friendName(p) ?? handleAsName(handle) ?? "Someone",
        handle,
        avatar: p?.avatar ?? null,
        lastAt: new Date(r.lastMs).toISOString(),
        noteRkey: r.noteRkey,
      };
    });
    // Their rating and heart of this subject: two index queries for the
    // whole list (the ratings and favorites tables; no PDS read).
    const subject = { tmdbId: where.tmdbId, season: where.season ?? null, episode: where.season === undefined ? null : (where.episode ?? null) };
    const key = ratingRkey(subject);
    const dids = people.map((p) => p.did);
    const ratings = st.ratingsOfSubject(dids, key);
    const hearts = st.favoritedBy(dids, key, favoriteKind(subject));
    const marked = people.map((p) => ({
      ...p,
      ...(ratings.has(p.did) ? { rating: ratings.get(p.did) } : {}),
      ...(hearts.has(p.did) ? { favorite: true } : {}),
    }));
    count("notesHere.watchers", total);
    return { people: marked, total };
  } catch {
    count("notesHere.watchersReadFailures");
    return { people: [], total: 0 };
  }
}

/** A person's notes page, and their profile's Notes section. */
export const PERSON_NOTES_PAGE = 30;

/**
 * Someone's Popfeed reviews and notes with text, every level (show, season,
 * episode), newest first: their profile's Notes section and
 * /profile/<actor>/notes. Each row says what it is on ("Show · S1 · E5",
 * "Show · Season 2", "Show"). Index only, plus the show titles (TMDB,
 * shared and cached). Nothing with TVLOG_POPFEED=off or for a hidden account.
 */
export async function personPopfeedNotes(did: string, opts: { limit: number; offset?: number }): Promise<{ items: HereNote[]; total: number }> {
  const st = store();
  if (!st || !popfeedReadOn() || hiddenDids().has(did)) return { items: [], total: 0 };
  try {
    const all = st.popfeedNotesBy(did);
    const page = all.slice(opts.offset ?? 0, (opts.offset ?? 0) + opts.limit);
    const titles = new Map<number, string>();
    await Promise.all(
      [...new Set(page.map((n) => n.tmdbId))].map(async (id) => {
        const d = await getShowDetailShared(id).catch(() => null);
        if (d?.title) titles.set(id, d.title);
      }),
    );
    const items: HereNote[] = page.map((n) => {
      const title = titles.get(n.tmdbId) ?? "";
      const what = n.season === null ? "" : n.episode === null ? (n.season === 0 ? "Specials" : `Season ${n.season}`) : `S${n.season} · E${n.episode}`;
      return {
        key: `${n.did}/${n.rkey}`,
        author: n.did,
        rkey: n.rkey,
        text: n.text,
        at: new Date(n.atMs).toISOString(),
        ...(n.dayPrecision ? { atPrecision: "day" as const } : {}),
        home: "public" as const,
        label: [title, what].filter(Boolean).join(" · ") || "TV",
        ...(n.spoiler ? { spoiler: true } : {}),
      };
    });
    return { items, total: all.length };
  } catch {
    count("notesHere.publicReadFailures");
    return { items: [], total: 0 };
  }
}
