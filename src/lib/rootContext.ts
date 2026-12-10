/**
 * The server's root async context, captured by src/instrumentation.ts before
 * any request exists (AsyncLocalStorage.snapshot()).
 *
 * Background work (PDS re-reads, follow-list refreshes, TMDB refreshes) runs
 * inside it via inRoot, never inside whichever render or request happened to
 * start it: in a render's context, Next's fetch de-duplication can replay
 * that render's earlier responses to a later read of the same URL. Outside
 * the server (checks, the importer CLI) nothing is captured and `fn` just runs.
 *
 * No imports (see ./singleton.ts).
 */
type Runner = <R>(fn: () => R) => R;

const KEY = "__tvlogRootContext";

/** Called once at server start with AsyncLocalStorage.snapshot(). */
export function setRootContext(run: Runner): void {
  (globalThis as unknown as Record<string, unknown>)[KEY] = run;
}

/** Runs `fn` in the server's root async context (or directly, when there is none). */
export function inRoot<R>(fn: () => R): R {
  const root = (globalThis as unknown as Record<string, Runner | undefined>)[KEY];
  return root ? root(fn) : fn();
}
