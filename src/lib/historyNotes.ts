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
import { privateNotesFor } from "@/lib/privateNotesIndex";
import { ownFriendsNoteKeys } from "@/lib/friendsNotes/server";
import { flagNotes, notedKeys } from "@/lib/historyNotesCore";

export async function withNoteFlags(
  agent: Agent & { did: string },
  routing: RecordRouting,
  page: HistoryPage,
): Promise<HistoryPage> {
  if (page.entries.length === 0 || routing.diary.kind !== "publicRepo") return page;
  const space = routing.notes.spaceUri;
  const [privateNotes, friends] = await Promise.all([
    space ? privateNotesFor(agent, agent.did, space) : Promise.resolve(new Map<string, string>()),
    routing.notes.friends?.access === "ok"
      ? ownFriendsNoteKeys(agent, agent.did)
      : Promise.resolve(new Set<string>()),
  ]);
  return { ...page, entries: flagNotes(page.entries, notedKeys(privateNotes, friends)) };
}
