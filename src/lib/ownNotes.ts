/**
 * /profile/notes: every note the signed-in account wrote, newest first,
 * across the three homes (./ownNotesCore.ts decides; this file feeds it).
 * Only ever for the caller's own DID.
 *
 * Where each part comes from, and what it costs:
 *  - the logs: the watch index's light rows (readers.episodeWatchFacts:
 *    the appview's watches table, cached per account until its next write;
 *    else the in-memory diary index), public note text included;
 *  - Private: the private-notes index (./privateNotesIndex.ts; the text is
 *    already kept there, in the appview's private_notes table), only when
 *    routing says this sign-in reaches the diary space;
 *  - Friends: which logs have one from the friends-note metadata index
 *    (friend_notes: no text), and the text for just the page shown, fetched
 *    live with the owner's session and held in memory minutes
 *    (friendsNotes/server.ownFriendsNoteTexts). Never written to SQLite.
 * Titles: the same cached TMDB lookups /history's rows use, per page.
 */
import type { Agent } from "@atproto/api";
import type { RecordRouting } from "@/lib/atproto/routing";
import { episodeWatchFacts } from "@/lib/appview/readers";
import { privateNotesFor } from "@/lib/privateNotesIndex";
import { ownFriendsNoteCount, ownFriendsNoteKeys, ownFriendsNoteTexts } from "@/lib/friendsNotes/server";
import { asWatchRecord, isFilterableWatch } from "@/lib/historySearch";
import { historyEntries } from "@/lib/history";
import { episodeHref, seasonHref, showHref } from "@/lib/routes";
import { getShowDetailShared } from "@/lib/tmdb";
import { getStore } from "@/lib/appview/service";
import { deriveWatch } from "@/lib/appview/derive";
import { getRecord } from "@/lib/atproto/write";
import { LOG_COLLECTION } from "@/lib/likes";
import type { EpisodeWatch } from "@/lib/watchIndex";
import type { WatchPrecision } from "@/lib/watchDate";
import { popfeedReadOn } from "@/lib/sources/read";
import { hiddenDids } from "@/lib/sources/popfeedIngest";
import {
  compareNewest,
  NOTES_PAGE_SIZE,
  episodeLine,
  homeCounts,
  noteCandidates,
  notesPage,
  type NoteCandidate,
  type NoteHome,
  type NotesFilter,
} from "@/lib/ownNotesCore";

type Caller = Agent & { did: string };

export interface OwnNoteEntry {
  // The owner (the note's page: /note/<author>/<rkey>).
  author: string;
  rkey: string;
  title: string;
  // "S2E9 · Episode title"
  episodeLine: string;
  href: string;
  watchedAt: string;
  watchedAtPrecision?: WatchPrecision;
  // Null when a friends note's text couldn't be read just now.
  note: string | null;
  home: NoteHome;
  tags?: string[];
  // Flagged as containing spoilers (a Popfeed note): the row says "Spoilers".
  spoiler?: boolean;
}

export interface OwnNotesPage {
  entries: OwnNoteEntry[];
  cursor?: string;
  // Notes per home (the filter row; page 1 only).
  counts?: Record<NotesFilter, number>;
  // Some Friends / Private notes exist but this sign-in can't read them;
  // a new sign-in (the editors' grant) would.
  hidden?: boolean;
}

async function candidates(agent: Caller, routing: RecordRouting): Promise<NoteCandidate<EpisodeWatch>[]> {
  const did = agent.did;
  const { watches } = await episodeWatchFacts(agent, routing);
  const repo = routing.diary.kind === "publicRepo";
  const space = repo ? routing.notes.spaceUri : null;
  const [privateNotes, friends] = await Promise.all([
    space ? privateNotesFor(agent, did, space) : Promise.resolve(new Map<string, string>()),
    repo && routing.notes.friends?.access === "ok"
      ? ownFriendsNoteKeys(agent, did)
      : Promise.resolve(new Set<string>()),
  ]);
  // Merged History rows (dated Popfeed logs) carry no note; the owner's
  // Popfeed reviews and notes on episodes are their own candidates.
  const cands = noteCandidates(watches.filter(isFilterableWatch), { privateNotes, friends });
  // A diary kept in a space has no public log: its notes are as private as
  // the diary (the note page labels them so too, src/lib/notePage.ts).
  const own = repo ? cands : cands.map((c) => ({ ...c, home: "private" as const }));
  const pf = popfeedCandidates(did);
  return pf.length === 0 ? own : [...own, ...pf].sort((a, b) => compareNewest(a.watch, b.watch));
}

// The owner's Popfeed reviews and notes with text, public (they are public
// records): on an episode like tvlog's own; on a season or a whole show too
// (most of what Popfeed authors wrote), the row naming the season or nothing.
export function popfeedCandidates(did: string): NoteCandidate<EpisodeWatch>[] {
  if (!popfeedReadOn() || hiddenDids().has(did)) return [];
  try {
    const st = getStore();
    if (!st) return [];
    return st.popfeedNotesBy(did).map((n) => {
      const episodeLevel = n.season !== null && n.episode !== null;
      return {
        watch: {
          rkey: n.rkey,
          tmdbId: String(n.tmdbId),
          season: episodeLevel ? (n.season as number) : -1,
          episode: episodeLevel ? (n.episode as number) : -1,
          watchedAt: new Date(n.atMs).toISOString(),
          ...(n.dayPrecision ? { watchedAtPrecision: "day" as const } : {}),
        },
        home: "public" as const,
        text: n.text,
        popfeed: true as const,
        ...(episodeLevel ? {} : { level: { season: n.season } }),
        ...(n.spoiler ? { spoiler: true as const } : {}),
      };
    });
  } catch {
    return [];
  }
}

// Notes this sign-in can't read but a new sign-in would (by the indexes,
// no network): friends notes without friends access, private notes without
// a readable diary space.
function hiddenNotes(did: string, routing: RecordRouting): boolean {
  if (routing.diary.kind !== "publicRepo") return false;
  const notes = routing.notes;
  if (notes.friends?.access === "reauth" && ownFriendsNoteCount(did) > 0) return true;
  if (!notes.spaceUri && notes.private === "reauth") {
    try {
      return (getStore()?.privateNotes(did).size ?? 0) > 0;
    } catch {
      return false;
    }
  }
  return false;
}

async function entriesFor(agent: Caller, items: NoteCandidate<EpisodeWatch>[]): Promise<OwnNoteEntry[]> {
  const did = agent.did;
  const friendsKeys = items.filter((c) => c.home === "friends").map((c) => c.watch.rkey);
  const [rows, friendsTexts] = await Promise.all([
    historyEntries(items.map((c) => asWatchRecord(did, c.watch)), "as-given"),
    ownFriendsNoteTexts(agent, did, friendsKeys),
  ]);
  const byUri = new Map(rows.map((r) => [r.uri, r]));
  // Season- and show-level Popfeed notes: the show's title (shared TMDB, cached).
  const titles = new Map<string, string>();
  await Promise.all(
    [...new Set(items.filter((c) => c.level).map((c) => c.watch.tmdbId))].map(async (id) => {
      const d = await getShowDetailShared(Number(id)).catch(() => null);
      if (d?.title) titles.set(id, d.title);
    }),
  );
  return items.map((c) => {
    const w = c.watch;
    if (c.level) {
      const s = c.level.season;
      return {
        author: did,
        rkey: w.rkey,
        title: titles.get(w.tmdbId) ?? "",
        episodeLine: s === null ? "" : s === 0 ? "Specials" : `Season ${s}`,
        href: s === null ? showHref(Number(w.tmdbId)) : seasonHref(Number(w.tmdbId), s),
        watchedAt: w.watchedAt,
        ...(w.watchedAtPrecision ? { watchedAtPrecision: w.watchedAtPrecision } : {}),
        note: c.text ?? null,
        home: c.home,
        ...(c.spoiler ? { spoiler: true } : {}),
      };
    }
    const row = byUri.get(asWatchRecord(did, w).uri);
    const note = c.home === "friends" ? (friendsTexts.get(w.rkey) ?? null) : (c.text ?? null);
    return {
      author: did,
      rkey: w.rkey,
      title: row?.title ?? "",
      episodeLine: episodeLine(w.season, w.episode, row?.episodeName),
      href: episodeHref(Number(w.tmdbId), w.season, w.episode),
      watchedAt: w.watchedAt,
      ...(w.watchedAtPrecision ? { watchedAtPrecision: w.watchedAtPrecision } : {}),
      note,
      home: c.home,
      ...(w.tags && w.tags.length > 0 ? { tags: w.tags } : {}),
      ...(c.spoiler ? { spoiler: true } : {}),
    };
  });
}

/** One page of /profile/notes (`cursor` from the previous one; `filter` a home or all). */
export async function ownNotesPage(
  agent: Caller,
  routing: RecordRouting,
  opts: { cursor?: string; filter?: NotesFilter; limit?: number } = {},
): Promise<OwnNotesPage> {
  const all = await candidates(agent, routing);
  const page = notesPage(all, { cursor: opts.cursor, filter: opts.filter, limit: opts.limit ?? NOTES_PAGE_SIZE });
  const entries = await entriesFor(agent, page.items);
  return {
    entries,
    ...(page.cursor ? { cursor: page.cursor } : {}),
    ...(opts.cursor ? {} : { counts: homeCounts(all) }),
    ...(!opts.cursor && hiddenNotes(agent.did, routing) ? { hidden: true } : {}),
  };
}

/**
 * The profile's Notes row: how many notes this sign-in can read, across the
 * homes (no note text fetched; notes it can't read aren't counted).
 */
export async function ownNotesCount(agent: Caller, routing: RecordRouting): Promise<number> {
  return (await candidates(agent, routing)).length;
}

/** One of the owner's own notes as the note page needs it (any log: episode, season or show level). */
export interface OwnNote {
  home: NoteHome;
  text: string;
  tmdbId: string;
  season: number | null;
  episode: number | null;
  watchedAt: string;
  watchedAtPrecision?: WatchPrecision;
  tags?: string[];
}

/**
 * One of the owner's own notes by its log's rkey, in whichever home it is
 * kept (the note page, src/lib/notePage.ts). Episode logs come from the same
 * list as /profile/notes; any other log (a note on a season or the whole
 * show, which that list leaves out) is looked up on its own: the index's
 * copy of the record, else one read from the diary's home. Null when the
 * log has no note this sign-in can read. A diary kept in a space has no
 * public log: its notes count as private (as candidates() does).
 */
export async function ownNote(agent: Caller, routing: RecordRouting, rkey: string): Promise<OwnNote | null> {
  // (A Popfeed note is never edited here: the note page shows it read only.)
  const c = (await candidates(agent, routing)).find((x) => x.watch.rkey === rkey && !x.popfeed);
  if (c) {
    const text =
      c.home === "friends" ? ((await ownFriendsNoteTexts(agent, agent.did, [rkey])).get(rkey) ?? null) : (c.text ?? null);
    if (!text?.trim()) return null;
    const w = c.watch;
    return { home: c.home, text: text.trim(), tmdbId: w.tmdbId, season: w.season, episode: w.episode, watchedAt: w.watchedAt, ...(w.watchedAtPrecision ? { watchedAtPrecision: w.watchedAtPrecision } : {}), ...(w.tags ? { tags: w.tags } : {}) };
  }
  return ownLogNote(agent, routing, rkey);
}

/** A log the episode list leaves out (season or show level): its note, by home, read directly. */
async function ownLogNote(agent: Caller, routing: RecordRouting, rkey: string): Promise<OwnNote | null> {
  const did = agent.did;
  let st: ReturnType<typeof getStore> | null = null;
  try {
    st = getStore();
  } catch {
    st = null;
  }
  const value =
    st?.recordValue(did, LOG_COLLECTION, rkey)?.value ??
    (await getRecord(agent, routing.diary, { repo: did, collection: LOG_COLLECTION, rkey }).catch(() => null))?.value ??
    null;
  const w = value ? deriveWatch(rkey, value) : null;
  if (!w || w.mediaType !== "tv" || !w.tmdbId) return null;
  const base = {
    tmdbId: w.tmdbId,
    season: w.season,
    episode: w.episode,
    watchedAt: w.watchedAt,
    ...(w.watchedAtPrecision ? { watchedAtPrecision: w.watchedAtPrecision } : {}),
    ...(w.tags.filter((t) => t !== "").length > 0 ? { tags: w.tags.filter((t) => t !== "") } : {}),
  };
  if (routing.diary.kind !== "publicRepo") return w.note?.trim() ? { ...base, home: "private", text: w.note.trim() } : null;
  const space = routing.notes.spaceUri;
  const priv = space ? (await privateNotesFor(agent, did, space)).get(rkey) : undefined;
  if (priv?.trim()) return { ...base, home: "private", text: priv.trim() };
  if (routing.notes.friends?.access === "ok" && st?.hasFriendsNote(did, rkey)) {
    const fr = (await ownFriendsNoteTexts(agent, did, [rkey])).get(rkey);
    if (fr?.trim()) return { ...base, home: "friends", text: fr.trim() };
  }
  return w.note?.trim() ? { ...base, home: "public", text: w.note.trim() } : null;
}
