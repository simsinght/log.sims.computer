/**
 * In-app notifications (v1): the kinds, their keys and the bounds. Pure;
 * relative imports only (with .ts), so scripts/notifications-check.ts and
 * the appview store load it under Node.
 *
 * Two kinds today, through one switch (replies would be a third):
 *  - "follow": `actor` followed the recipient on tvlog (subject "");
 *  - "like":   `actor` liked the recipient's note (subject = the log's rkey).
 *
 * One row per (recipient, kind, actor, subject): the dedupe key. Undoing the
 * action (unfollow, unlike) RETRACTS the row: it is hidden at once and kept
 * as a tombstone for a week, so doing it again brings the same row back
 * (same date, already seen if it was) instead of a new notification:
 * follow → unfollow → follow can't spam. Only accounts signed in here
 * receive any. No push, no email, no grouping, no preferences.
 */
export type NotificationKind = "follow" | "like";

export const NOTIFICATION_KINDS: readonly NotificationKind[] = ["follow", "like"];

export const NOTIFY_LIMITS = {
  /** Kept this long, then dropped (seen or not). */
  retentionMs: 90 * 24 * 60 * 60_000,
  /** At most this many per recipient (oldest dropped first). */
  perRecipient: 500,
  /** One actor creates at most this many notifications (for anyone) per hour; the rest are not recorded. */
  perActorPerHour: 30,
  /** A retracted notification's tombstone is kept this long. */
  tombstoneMs: 7 * 24 * 60 * 60_000,
  /** A page of GET /api/notifications. */
  pageSize: 30,
  /** Housekeeping (retention, caps, tombstones) at most this often. */
  pruneEveryMs: 60 * 60_000,
};

/** The dedupe key's subject for a kind: "" for a follow, the liked log's rkey for a like. */
export function subjectFor(kind: NotificationKind, rkey?: string | null): string {
  return kind === "like" ? (rkey ?? "") : "";
}

/** A page cursor: `<createdMs>:<kind>:<actor>:<subject>` of the last row shown. */
export function encodeCursor(r: { createdMs: number; kind: string; actor: string; subject: string }): string {
  return `${r.createdMs}:${r.kind}:${r.actor}:${r.subject}`;
}

export function decodeCursor(raw: unknown): { createdMs: number; key: string } | null {
  if (typeof raw !== "string" || raw.length > 900) return null;
  const i = raw.indexOf(":");
  if (i <= 0) return null;
  const ms = Number(raw.slice(0, i));
  if (!Number.isSafeInteger(ms) || ms < 0) return null;
  return { createdMs: ms, key: raw.slice(i + 1) };
}

/** Whether a recipient has anything newer than when they last opened /notifications. */
export function isUnread(createdMs: number, seenMs: number | null): boolean {
  return seenMs === null || createdMs > seenMs;
}
