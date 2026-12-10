/**
 * Where notifications are written: the same code paths that index follows
 * and likes call these (the appview's write-through and its DID-filtered
 * socket for follows, the network socket for follows and public likes, and
 * the like API's write-through). Each takes the store; none throws (a
 * failure costs one notification, never the indexing around it).
 * Counts-only metrics. Relative imports only (with .ts), for Node's
 * strip-types (scripts/notifications-check.ts drives it with a real store).
 */
import type { Store } from "../appview/store.ts";
import { count } from "../metrics/counters.ts";
import { subjectFor } from "./core.ts";

function safely(fn: () => void): void {
  try {
    fn();
  } catch {
    count("notifications.failures");
  }
}

/** `actor` followed `subject` (a new follow edge, seen live). */
export function notifyFollow(store: Store, actor: string, subject: string, now: number = Date.now()): void {
  safely(() => {
    const r = store.notifyAdd({ recipient: subject, kind: "follow", actor, subject: subjectFor("follow"), now });
    count(`notifications.${r}`);
  });
}

/** `actor` unfollowed `subject`: the follow notification is retracted. */
export function retractFollow(store: Store, actor: string, subject: string, now: number = Date.now()): void {
  safely(() => {
    if (store.notifyRetract({ recipient: subject, kind: "follow", actor, subject: subjectFor("follow"), now })) {
      count("notifications.retracted");
    }
  });
}

/** `actor` liked the note on `author`'s log `rkey`. */
export function notifyLike(store: Store, actor: string, author: string, rkey: string, now: number = Date.now()): void {
  safely(() => {
    const r = store.notifyAdd({ recipient: author, kind: "like", actor, subject: subjectFor("like", rkey), now });
    count(`notifications.${r}`);
  });
}

/** `actor` unliked it: the like notification is retracted. */
export function retractLike(store: Store, actor: string, author: string, rkey: string, now: number = Date.now()): void {
  safely(() => {
    if (store.notifyRetract({ recipient: author, kind: "like", actor, subject: subjectFor("like", rkey), now })) {
      count("notifications.retracted");
    }
  });
}
