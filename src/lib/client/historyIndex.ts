/**
 * Where this tab is in the app's own history, kept in history.state so it
 * travels with each entry: a back or forward (the iOS swipe, the browser's
 * buttons, history.back) lands on an entry that already knows its place,
 * and a reload keeps it (history.state survives a reload).
 *
 *  - TVLOG_IDX: 0 on the first entry this document saw without one (a fresh
 *    launch, a link opened from elsewhere, a full page load), one more than
 *    the entry it was pushed from otherwise. > 0 means the entry before it
 *    is one of ours, so Back can be a real history back.
 *  - TVLOG_FROM: the pathname of that entry (where Back will land; the
 *    Back button's pop animation needs it before the page arrives).
 *
 * Next writes history.state itself (a fresh object on every push and on
 * most replaces), so pushState and replaceState are patched once: a push
 * stamps the new entry from the current one, a replace keeps the current
 * entry's stamp. No storage, no timers. The Navigation API's canGoBack
 * would say the same, but Safari's implementation is recent and partial.
 */

export const TVLOG_IDX = "__tvlogIdx";
export const TVLOG_FROM = "__tvlogFrom";

type Stamp = { [TVLOG_IDX]?: unknown; [TVLOG_FROM]?: unknown };

/** This entry's place, or null when it has none (not installed yet). */
export function entryIndex(state: unknown): number | null {
  const v = (state as Stamp | null)?.[TVLOG_IDX];
  return typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null;
}

/** The pathname Back lands on from this entry, when it is one of ours. */
export function entryFrom(state: unknown): string | null {
  const v = (state as Stamp | null)?.[TVLOG_FROM];
  return typeof v === "string" && v.startsWith("/") && (entryIndex(state) ?? 0) > 0 ? v : null;
}

/** The state to push: `data` stamped as one past the current entry. */
export function stampPush(data: unknown, current: unknown, fromPath: string): unknown {
  const idx = (entryIndex(current) ?? 0) + 1;
  const base = data && typeof data === "object" ? data : {};
  return { ...base, [TVLOG_IDX]: idx, [TVLOG_FROM]: fromPath };
}

/** The state to replace with: `data` keeping the current entry's stamp. */
export function stampReplace(data: unknown, current: unknown): unknown {
  const idx = entryIndex(current);
  if (idx === null) return data;
  const base = data && typeof data === "object" ? data : {};
  const from = (current as Stamp)[TVLOG_FROM];
  return { ...base, [TVLOG_IDX]: idx, ...(typeof from === "string" ? { [TVLOG_FROM]: from } : {}) };
}

let installed = false;

/** Patches pushState/replaceState once and stamps the entry on screen. */
export function installHistoryIndex(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  const h = window.history;
  const push = h.pushState;
  const replace = h.replaceState;
  h.pushState = function (data, unused, url) {
    return push.call(h, stampPush(data, h.state, window.location.pathname), unused, url);
  };
  h.replaceState = function (data, unused, url) {
    return replace.call(h, stampReplace(data, h.state), unused, url);
  };
  if (entryIndex(h.state) === null) {
    const base = h.state && typeof h.state === "object" ? h.state : {};
    replace.call(h, { ...base, [TVLOG_IDX]: 0 }, "");
  }
}
