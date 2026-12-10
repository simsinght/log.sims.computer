/**
 * Before a note is written Private (the diary space of a public-repo diary):
 * the space exists, and nobody but the owner is a member of it. Private
 * notes, like Private lists (src/lib/listHomes.ts), need an owner-only diary
 * space: a public-repo diary's diary space has no member UI, but nothing on
 * the PDS stops one being added elsewhere, and a member could read the note.
 *
 * A sign-in that reaches the space without Settings' "Private" (the grant
 * sign-in the editors start) may never have created it, so it is ensured
 * here, once per ten minutes per account; the member check rides along.
 * Throws PrivateNoteError (nothing written) when either fails.
 */
import type { Agent } from "@atproto/api";
import type { WriteDestination } from "@/lib/atproto/write";
import {
  PRIVATE_DIARY_HAS_MEMBERS,
  PrivateNoteError,
  SPACE_WRITE_FAILED,
  type NoteVisibilityChoice,
  type NotesRoute,
} from "@/lib/atproto/privateNotes";
import { allMemberDids, diarySpaceUri, ensureDiarySpace } from "@/lib/atproto/spaces";
import { errFields } from "@/lib/errors";
import { singleton } from "@/lib/singleton";
import { ttlCache } from "@/lib/ttlCache";

const CHECKED_TTL_MS = 10 * 60_000;
const checked = singleton("__tvlogPrivateSpaceChecked", () => ttlCache<string, true>({ ttlMs: CHECKED_TTL_MS }));

/** Whether this write would put the note in the diary space. */
export function wantsPrivate(
  notes: NotesRoute,
  diary: WriteDestination,
  visibility: NoteVisibilityChoice | undefined,
  note: string | undefined,
): boolean {
  if (diary.kind !== "publicRepo" || !note || !note.trim()) return false;
  const canWrite = notes.write === "private" || (notes.choice === true && !!notes.spaceUri);
  if (!canWrite) return false; // refused later (privateRefusal), nothing to prepare
  return visibility === "private" || (visibility === undefined && notes.write === "private");
}

export async function preparePrivateNote(
  agent: Agent,
  did: string,
  notes: NotesRoute,
  diary: WriteDestination,
  visibility: NoteVisibilityChoice | undefined,
  note: string | undefined,
): Promise<void> {
  if (!wantsPrivate(notes, diary, visibility, note)) return;
  if (checked.get(did)) return;
  let members: string[];
  try {
    await ensureDiarySpace(agent, did);
    members = (await allMemberDids(agent, diarySpaceUri(did), 200)).dids;
  } catch (err) {
    console.error("[privateNotes] diary space check failed; nothing saved", errFields(err));
    throw new PrivateNoteError(SPACE_WRITE_FAILED, 503);
  }
  if (members.some((m) => m !== did)) throw new PrivateNoteError(PRIVATE_DIARY_HAS_MEMBERS, 409);
  checked.set(did, true);
}

/** After a space change (a member added): check again before the next private note. */
export function forgetPrivateSpaceCheck(did: string): void {
  checked.delete(did);
}
