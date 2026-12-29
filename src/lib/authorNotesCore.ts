/**
 * Someone's notes as one viewer may see them (their profile's Notes row and
 * /profile/<actor>/notes): the decisions that don't touch the network. The
 * wiring is ./authorNotes.ts; scripts/author-notes-check.ts drives this.
 *
 * Who sees what (the rule of the Notes sections' Following tab and the
 * note's page, src/lib/notePageCore.ts):
 *  - the author: every note, all three homes: their own list
 *    (./ownNotes.ts, the owner's session), never this file's reader;
 *  - anyone else signed in: the author's public notes; plus their
 *    friends-only notes when the viewer is the author's CURRENT tvlog
 *    mutual and the viewer's own sign-in reads friends spaces;
 *  - signed out: public notes only;
 *  - private notes: nobody but the author, ever.
 *
 * Relative imports only (with .ts), for Node's strip-types.
 */
import type { AuthorNoteKey } from "./appview/peopleHereStore.ts";
import { compareNewest, type NoteCandidate } from "./ownNotesCore.ts";

export type AuthorNotesReach =
  // The viewer is the author: their own list, every home.
  | { kind: "own" }
  // Someone else (or nobody signed in): public, and friends-only when allowed.
  | { kind: "other"; friends: boolean };

/**
 * What `viewer` (null: signed out) may see of `author`'s notes. `mutual`:
 * a current tvlog mutual by the index; `friendsAccess`: the viewer's
 * FriendsRoute access (only "ok" reads a friends space).
 */
export function authorNotesReach(
  viewer: string | null,
  author: string,
  opts: { mutual: boolean; friendsAccess?: "ok" | "reauth" | "unavailable" },
): AuthorNotesReach {
  if (viewer !== null && viewer === author) return { kind: "own" };
  return { kind: "other", friends: viewer !== null && opts.mutual && opts.friendsAccess === "ok" };
}

/** A note key in the order and cursor shape of /profile/notes (ownNotesCore's pages). */
export interface AuthorWatch {
  rkey: string;
  // ISO of the watch time: one comparable format for the order and the cursor.
  watchedAt: string;
  key: AuthorNoteKey;
}

/** The author's notes newest first (watch time, ties by rkey), as notesPage takes them. */
export function authorCandidates(keys: readonly AuthorNoteKey[]): NoteCandidate<AuthorWatch>[] {
  return keys
    .map((k) => ({ watch: { rkey: k.rkey, watchedAt: Number.isFinite(k.watchedMs) && k.watchedMs > 0 ? new Date(k.watchedMs).toISOString() : "", key: k }, home: k.home }))
    .sort((a, b) => compareNewest(a.watch, b.watch));
}
