/**
 * A single, optional listener for the app's own successful record writes, so
 * the appview (src/lib/appview) can apply each write to its index immediately
 * (write-through) without ./write.ts importing it.
 *
 * No imports, and the listener lives on globalThis: ./write.ts is also loaded
 * by the importer CLI under Node's native TS strip-types (where nothing ever
 * registers, so every notify is a no-op), and in the server the module can be
 * bundled more than once (instrumentation vs route chunks, dev HMR).
 *
 * A listener must never throw into a write: notifyWrite swallows anything it
 * does, so the write's caller only ever sees the PDS result.
 */
export type WriteDestinationLike =
  | { kind: "publicRepo" }
  | { kind: "space"; spaceUri: string };

export type WriteEvent =
  | {
      op: "upsert";
      did: string;
      dest: WriteDestinationLike;
      collection: string;
      rkey: string;
      cid: string;
      record: Record<string, unknown>;
    }
  | {
      op: "delete";
      did: string;
      dest: WriteDestinationLike;
      collection: string;
      rkey: string;
    }
  // A batch write whose per-record results weren't returned: the listener
  // should re-read the account rather than guess rkeys.
  | {
      op: "unknownBatch";
      did: string;
      dest: WriteDestinationLike;
      collections: string[];
    };

type Listener = (event: WriteEvent) => void;

const g = globalThis as unknown as { __tvlogWriteListener?: Listener };

export function setWriteListener(listener: Listener | undefined): void {
  g.__tvlogWriteListener = listener;
}

export function notifyWrite(event: WriteEvent): void {
  const listener = g.__tvlogWriteListener;
  if (!listener) return;
  try {
    listener(event);
  } catch (err) {
    console.error("[writeObserver] listener failed; write unaffected", {
      name: err instanceof Error ? err.name : typeof err,
    });
  }
}

/** The rkey at the end of a repo or space record URI. */
export function rkeyFromUri(uri: string): string {
  return uri.split("/").pop() ?? "";
}
