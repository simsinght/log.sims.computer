/**
 * What the bell last learned about the viewer's notifications, shared with
 * pages that render data notifications imply (the home's Activity row and
 * its "Follows you" tiles: src/components/HomeFreshness.tsx). The bell
 * (src/components/NotificationsBell.tsx) publishes every answer of
 * GET /api/notifications/unread; a listener compares the stamp with the one
 * its page was rendered with.
 *
 * Also the pure rules the client uses (when to ask, when a refresh may run),
 * kept here without React so scripts can check them.
 */

export const NOTIFY_EVENT = "tvlog:notifications";
/** Asks the bell to check now (the home's pull to refresh). */
export const BELL_ASK_EVENT = "tvlog:bell-ask";

/**
 * The bell asks at most this often when the app returns to the foreground
 * (a resumed PWA has no route change, so without it nothing would ask).
 */
export const BELL_MIN_GAP_MS = 60_000;

export interface NotifyState {
  unread: boolean;
  // Opaque: compared for equality only (src/lib/appview/socialStore.ts notificationsStamp).
  stamp: string;
  // The server's clock when it read them (ms): an answer read before the page was rendered says nothing new.
  at: number;
}

let last: NotifyState | null = null;

/** The bell's latest answer (null: none yet in this page's life). */
export function lastNotifyState(): NotifyState | null {
  return last;
}

/** Called by the bell with each answer: remembered and announced. */
export function publishNotifyState(s: NotifyState): void {
  last = s;
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent<NotifyState>(NOTIFY_EVENT, { detail: s }));
}

/**
 * Whether a refresh of the page's server data could disturb the viewer
 * right now: a modal sheet or dialog is open, a hold menu is open (its
 * lifted copy and rows stand for the page under them, which may be locked
 * mid-drag), or they are typing (an input, textarea, select or editable
 * element has focus). Then it waits.
 */
export function refreshWouldDisturb(doc: Pick<Document, "querySelector" | "activeElement">): boolean {
  if (doc.querySelector('[role="dialog"][aria-modal="true"], dialog[open], [data-hold-menu]')) return true;
  const a = doc.activeElement as (Element & { isContentEditable?: boolean }) | null;
  if (!a) return false;
  const tag = a.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || a.isContentEditable === true;
}
