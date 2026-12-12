/**
 * The has-a-note flags on a /history page for the notes not in the log
 * record (src/lib/historyNotesCore.ts). One read of each index per page,
 * whatever the page holds (no per-row lookups), the same reads
 * /profile/notes uses (src/lib/ownNotes.ts):
 *  - Private: privateNotesFor, the private-notes index (the appview's
 *    private_notes table / memory; the space is read only when it was never
 *    read, else refreshed in the background), only when routing reaches the
 *    notes space;
 *  - Friends-only: ownFriendsNoteKeys, rkeys from the friends-note metadata
 *    index (no text; one bounded re-list when the space was never listed).
 * A diary kept in a space has its notes in the log record itself, already
 * flagged. Text never leaves this function, and nothing is logged.
 */
import type { Agent } from "@atproto/api";
import type { RecordRouting } from "@/lib/atproto/routing";
import type { HistoryPage } from "@/lib/history";
import type { HistoryShowsPage } from "@/lib/historyShows";
import type { HistorySeasonsPage } from "@/lib/historySeasons";
import { episodeWatchFacts } from "@/lib/appview/readers";
import { privateNotesFor } from "@/lib/privateNotesIndex";
import { ownFriendsNoteKeys } from "@/lib/friendsNotes/server";
import { flagGroups, flagNotes, notedGroups, notedKeys } from "@/lib/historyNotesCore";

type Caller = Agent & { did: string };

// The rkeys with a friends-only or private note: one read of each index.
// A diary kept in a space has its notes in the log record itself.
async function otherHomes(agent: Caller, routing: RecordRouting): Promise<Set<string>> {
  if (routing.diary.kind !== "publicRepo") return new Set();
  const space = routing.notes.spaceUri;
  const [privateNotes, friends] = await Promise.all([
    space ? privateNotesFor(agent, agent.did, space) : Promise.resolve(new Map<string, string>()),
    routing.notes.friends?.access === "ok"
      ? ownFriendsNoteKeys(agent, agent.did)
      : Promise.resolve(new Set<string>()),
  ]);
  return notedKeys(privateNotes, friends);
}

/** Episodes: the page's rows. */
export async function withNoteFlags(agent: Caller, routing: RecordRouting, page: HistoryPage): Promise<HistoryPage> {
  if (page.entries.length === 0) return page;
  return { ...page, entries: flagNotes(page.entries, await otherHomes(agent, routing)) };
}

/**
 * Shows / Seasons: which groups hold a noted episode log, over the whole
 * history (a group's noted log needn't be on any loaded Episodes page):
 * the account's light log rows (episodeWatchFacts: the appview's watches
 * table, cached per account until its next write; else the in-memory diary
 * index), plus the two indexes above. Fresh after a note is added, edited or
 * removed: the log write bumps the watch index's generation
 * (recordWatchWrite), and the private and friends write-throughs
 * (recordPrivateNoteWrite, recordFriendsNoteWrite) update those indexes.
 */
async function groupFlags(agent: Caller, routing: RecordRouting): Promise<Set<string>> {
  const [{ watches }, keys] = await Promise.all([episodeWatchFacts(agent, routing), otherHomes(agent, routing)]);
  return notedGroups(watches, keys);
}

export async function withShowNoteFlags(agent: Caller, routing: RecordRouting, page: HistoryShowsPage): Promise<HistoryShowsPage> {
  if (page.shows.length === 0) return page;
  return { ...page, shows: flagGroups(page.shows, await groupFlags(agent, routing)) };
}

export async function withSeasonNoteFlags(agent: Caller, routing: RecordRouting, page: HistorySeasonsPage): Promise<HistorySeasonsPage> {
  if (page.seasons.length === 0) return page;
  return { ...page, seasons: flagGroups(page.seasons, await groupFlags(agent, routing)) };
}
