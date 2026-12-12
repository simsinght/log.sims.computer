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

/**
 * `actor` replied (reply `replyRkey`) on the note on `author`'s log `rkey`:
 * the author is told (a burst by the same person on the same note collapses
 * into one row). The author's own replies notify nobody.
 */
export function notifyReply(
  store: Store,
  actor: string,
  author: string,
  rkey: string,
  replyRkey: string,
  now: number = Date.now(),
): void {
  safely(() => {
    const r = store.notifyReply({ recipient: author, actor, noteRkey: rkey, replyRkey, now });
    count(`notifications.${r}`);
  });
}

/**
 * One of `actor`'s replies on the note went: when they have none left there,
 * their reply notifications on it are retracted (otherwise "replied to your
 * note" is still true and the row stays).
 */
export function retractReply(store: Store, actor: string, author: string, rkey: string, now: number = Date.now()): void {
  safely(() => {
    if (store.repliesByOn(actor, author, rkey) > 0) return;
    if (store.notifyRetractReplies({ recipient: author, actor, noteRkey: rkey, now }) > 0) count("notifications.retracted");
  });
}
