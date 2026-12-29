/**
 * Notes by an author, as one viewer may see them: the one reader behind
 * every profile's Notes row and notes list (yours at /profile/notes,
 * someone else's at /profile/<actor>/notes). The rule is in
 * ./authorNotesCore.ts (authorNotesReach). Server only.
 *
 *  - The viewer is the author: ./ownNotes.ts, unchanged (every home, the
 *    owner's session).
 *  - Anyone else: the index only for which notes there are and the public
 *    text (peopleHereStore.notesByAuthor / publicNoteTexts: the sources of
 *    the Notes sections' All and Following tabs); friends-only text for the
 *    page shown only, read with the VIEWER's own credential
 *    (friendNoteTextsFor: mutuality in the query and again after the fetch,
 *    its own time budget, held in memory, never in SQLite). The row's count
 *    fetches no text and makes no network read, except the viewer's
 *    friends-route check (cached), and only for a current mutual who has
 *    friends-only notes.
 *
 * Every failure degrades to fewer notes, never an error page.
 */
import type { Agent } from "@atproto/api";
import type { AppSession } from "@/lib/session";
import { getStore } from "@/lib/appview/service";
import { resolveRouting } from "@/lib/atproto/routing";
import { WATCH_COLLECTION, type WatchRecord } from "@/lib/atproto/records";
import { friendsRouteFor } from "@/lib/friendsNotes/access";
import { friendNoteTextsFor } from "@/lib/friendsNotes/server";
import { takeGuestProfileRead } from "@/lib/tiers/server";
import { historyEntries } from "@/lib/history";
import { episodeHref } from "@/lib/routes";
import { count } from "@/lib/metrics/counters";
import { ownNotesCount, ownNotesPage, type OwnNoteEntry, type OwnNotesPage } from "@/lib/ownNotes";
import { NOTES_PAGE_SIZE, episodeLine, notesPage } from "@/lib/ownNotesCore";
import { authorCandidates, authorNotesReach, type AuthorWatch } from "@/lib/authorNotesCore";
import { compareNewest, type NoteCandidate } from "@/lib/ownNotesCore";
import { popfeedAuthorCandidates, popfeedEntries } from "@/lib/popfeedAuthorNotes";
import type { WatchPrecision } from "@/lib/watchDate";

/** Who is looking: a signed-in agent with its session, or null (signed out). */
export type NotesViewer = { agent: Agent & { did: string }; session: AppSession } | null;

function store() {
  try {
    return getStore();
  } catch {
    return null;
  }
}

type Store = NonNullable<ReturnType<typeof store>>;

// Friends-only notes join only for a current mutual whose own sign-in reads
// friends spaces. The access check (cached, may read the network once) runs
// only when the index says there is something it would unlock.
async function reachFor(st: Store, viewer: NotesViewer, author: string) {
  const did = viewer?.agent.did ?? null;
  if (did === author) return authorNotesReach(did, author, { mutual: false });
  const mutual = did !== null && st.tvMutual(did, author) && st.hasFriendNotes(author);
  const access = mutual && viewer ? (await friendsRouteFor(viewer.agent, viewer.session))?.access : undefined;
  return authorNotesReach(did, author, { mutual, friendsAccess: access });
}

async function candidatesFor(viewer: NotesViewer, author: string): Promise<NoteCandidate<AuthorWatch>[] | "own" | null> {
  // Your own: every home, whatever the index holds.
  if (viewer && viewer.agent.did === author) return "own";
  const st = store();
  if (!st) return null;
  const reach = await reachFor(st, viewer, author);
  if (reach.kind === "own") return "own";
  const tvlog = authorCandidates(st.notesByAuthor(author, reach.friends ? (viewer?.agent.did ?? null) : null));
  // Their Popfeed notes (public records), merged by date.
  const popfeed = popfeedAuthorCandidates(author);
  return popfeed.length === 0 ? tvlog : [...tvlog, ...popfeed].sort((a, b) => compareNewest(a.watch, b.watch));
}

/**
 * How many of `author`'s notes `viewer` may see (the profile's Notes row).
 * No note text is read. Never rejects (0 on failure).
 */
export async function authorNotesCount(viewer: NotesViewer, author: string): Promise<number> {
  try {
    const c = await candidatesFor(viewer, author);
    if (c === "own") return viewer ? ownNotesCount(viewer.agent, await resolveRouting(viewer.agent, viewer.session)) : 0;
    return c?.length ?? 0;
  } catch {
    count("authorNotes.countFailures");
    return 0;
  }
}

function precisionOf(v: string | null): WatchPrecision | undefined {
  return v === "year" || v === "month" || v === "day" ? v : undefined;
}

/**
 * One page of `author`'s notes as `viewer` may see them, newest first,
 * NOTES_PAGE_SIZE a page (the cursor of /profile/notes). Someone else's
 * notes carry no tags (other people's tags often name who they watched
 * with) and no filter counts.
 */
export async function authorNotesPage(
  viewer: NotesViewer,
  author: string,
  opts: { cursor?: string } = {},
): Promise<OwnNotesPage> {
  const c = await candidatesFor(viewer, author);
  if (c === "own") {
    if (!viewer) return { entries: [] };
    return ownNotesPage(viewer.agent, await resolveRouting(viewer.agent, viewer.session), { cursor: opts.cursor });
  }
  if (!c) return { entries: [] };
  const page = notesPage(c, { cursor: opts.cursor, limit: NOTES_PAGE_SIZE });
  const st = store();
  const tvlogItems = page.items.filter((i) => !i.popfeed);
  const publicTexts = st ? st.publicNoteTexts(author, tvlogItems.filter((i) => i.home === "public").map((i) => i.watch.rkey)) : new Map<string, string>();
  const friendsKeys = page.items.filter((i) => i.home === "friends").map((i) => ({ did: author, rkey: i.watch.rkey }));
  const friendsTexts =
    viewer && friendsKeys.length > 0 && (await takeGuestProfileRead())
      ? await friendNoteTextsFor({ agent: viewer.agent, viewer: viewer.agent.did, access: "ok", keys: friendsKeys })
      : new Map<string, string>();
  // Episode titles for tvlog's notes and Popfeed's episode-level ones.
  const uriOf = (i: (typeof page.items)[number]) => `at://${author}/${i.popfeed ? "social.popfeed" : WATCH_COLLECTION}/${i.watch.rkey}`;
  const records: WatchRecord[] = page.items.filter((i) => !i.level).map((i) => ({
    uri: uriOf(i),
    tmdbId: String(i.watch.key.tmdbId),
    watchedAt: i.watch.key.watchedAt ?? i.watch.watchedAt,
    rewatch: false,
    season: i.watch.key.season,
    episode: i.watch.key.episode,
    tags: [],
  }));
  const rows = await historyEntries(records, "as-given");
  const byUri = new Map(rows.map((r) => [r.uri, r]));
  const popfeed = await popfeedEntries(author, page.items, (s, e, rkey) => episodeLine(s, e, byUri.get(`at://${author}/social.popfeed/${rkey}`)?.episodeName));
  const entries: OwnNoteEntry[] = [];
  for (const i of page.items) {
    const k = i.watch.key;
    const pf = i.popfeed ? popfeed.get(k.rkey) : undefined;
    if (pf) {
      entries.push(pf);
      continue;
    }
    const note = i.home === "friends" ? (friendsTexts.get(`${author}/${k.rkey}`) ?? null) : (publicTexts.get(k.rkey) ?? null);
    // A public note the index no longer has (edited away meanwhile): left out.
    if (i.home === "public" && note === null) continue;
    const row = byUri.get(`at://${author}/${WATCH_COLLECTION}/${k.rkey}`);
    const precision = precisionOf(k.precision);
    entries.push({
      author,
      rkey: k.rkey,
      title: row?.title ?? "",
      episodeLine: episodeLine(k.season, k.episode, row?.episodeName),
      href: episodeHref(k.tmdbId, k.season, k.episode),
      watchedAt: k.watchedAt ?? i.watch.watchedAt,
      ...(precision ? { watchedAtPrecision: precision } : {}),
      note,
      home: i.home,
    });
  }
  count("authorNotes.rows", entries.length);
  return { entries, ...(page.cursor ? { cursor: page.cursor } : {}) };
}
