/**
 * "Rate season" from elsewhere on the page: a rating control registers its
 * subject's key while mounted; the episode rows, having just logged the last
 * unwatched episode of a season, ask whether a control for that season is on
 * the page (canRequestRate) and offer to open it (requestRate). Client only;
 * one page's worth of state.
 */
const handlers = new Map<string, () => void>();

/** Registers the opener for `key`; returns the unregister. */
export function onRateRequest(key: string, open: () => void): () => void {
  handlers.set(key, open);
  return () => {
    if (handlers.get(key) === open) handlers.delete(key);
  };
}

export function canRequestRate(key: string): boolean {
  return handlers.has(key);
}

export function requestRate(key: string): void {
  handlers.get(key)?.();
}
