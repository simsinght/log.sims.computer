/**
 * When Backspace in the tag field may remove the last tag chip.
 *
 * Holding Backspace to erase a draft must never run on into the chips (a
 * held key auto-repeats; that silently removed tags once, so the removal
 * was taken out). The rule: one chip per press, and only for a press that
 * began with the field already empty.
 *
 * A "press" is a stream of delete events: a keydown Backspace or a
 * `beforeinput` deleteContentBackward (the iOS software keyboard may send
 * either, may not mark auto-repeats with `repeat`, and may not send keyup).
 * A stream ends at keyup when there is one, or after STREAM_GAP_MS with no
 * delete event (longer than iOS's delay before a held key starts
 * repeating). Within a stream at most one chip goes, and only if the draft
 * was empty before the stream started, so a held key that just emptied the
 * draft stops there. A keydown marked `repeat` never removes a chip.
 *
 * Pure: times are passed in (ms, e.g. event.timeStamp or Date.now()).
 */

export const STREAM_GAP_MS = 700;

export interface BackspaceState {
  // The last delete event (-Infinity: none, or the stream ended at keyup).
  lastDeleteAt: number;
  // When the current stream began.
  streamStart: number;
  // A chip has already gone in the current stream.
  removedInStream: boolean;
  // When the draft last became empty (-Infinity: empty all along; Infinity:
  // not empty now).
  emptiedAt: number;
}

export function initialBackspaceState(draftEmpty = true): BackspaceState {
  return {
    lastDeleteAt: -Infinity,
    streamStart: -Infinity,
    removedInStream: false,
    emptiedAt: draftEmpty ? -Infinity : Infinity,
  };
}

/** The draft changed: note when it became empty. */
export function draftChanged(s: BackspaceState, draft: string, now: number): BackspaceState {
  if (draft !== "") return s.emptiedAt === Infinity ? s : { ...s, emptiedAt: Infinity };
  return s.emptiedAt === Infinity ? { ...s, emptiedAt: now } : s;
}

/**
 * A delete event (keydown Backspace or beforeinput deleteContentBackward):
 * whether it removes the last chip, and the next state.
 */
export function backspacePressed(
  s: BackspaceState,
  e: { now: number; repeat?: boolean; draftEmpty: boolean },
): { state: BackspaceState; removeChip: boolean } {
  const fresh = e.now - s.lastDeleteAt > STREAM_GAP_MS;
  const state: BackspaceState = {
    ...s,
    lastDeleteAt: e.now,
    ...(fresh ? { streamStart: e.now, removedInStream: false } : {}),
  };
  const removeChip =
    e.repeat !== true &&
    e.draftEmpty &&
    state.emptiedAt < state.streamStart &&
    !state.removedInStream;
  if (removeChip) state.removedInStream = true;
  return { state, removeChip };
}

/** Backspace came up: the press is over, the next one starts a new stream. */
export function backspaceReleased(s: BackspaceState): BackspaceState {
  return { ...s, lastDeleteAt: -Infinity };
}
