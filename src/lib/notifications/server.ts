/**
 * Reading notifications (/notifications, the header's bell): a page of them with
 * the actor's name and what it is about, the unread state, and marking them
 * seen. Recording is ./record.ts (from the code paths that index follows and
 * likes); the rules are ./core.ts. Local queries plus cached profiles and
 * cached TMDB titles (`shared`), bounded; never a per-item network call
 * beyond those. Counts-only metrics.
 */
import { getStore } from "@/lib/appview/service";
import { profilesFor } from "@/lib/friends/server";
import { friendName } from "@/lib/friends/feed";
import { getShowDetailShared, type ShowDetail } from "@/lib/tmdb";
import { episodeHref, noteHref, seasonHref, showHref } from "@/lib/routes";
import { count } from "@/lib/metrics/counters";
import { singleton } from "@/lib/singleton";
import { NOTIFY_LIMITS, decodeCursor, encodeCursor, isUnread, parseReplyNotificationSubject, type NotificationKind } from "./core";
import { handleAsName } from "@/lib/displayName";

export interface NotificationActor {
  did: string;
  name: string;
  handle: string | null;
  avatar: string | null;
}

/** One row of /notifications, through a kind switch. */
export type NotificationItem =
  | {
      kind: "follow";
      key: string;
      createdMs: number;
      unread: boolean;
      actor: NotificationActor;
      /** Whether the viewer follows them back (the Follow chip's state). */
      following: boolean;
    }
  | {
      kind: "like";
      key: string;
      createdMs: number;
      unread: boolean;
      actor: NotificationActor;
      /** "Severance S2E9" (or just the show), when known. */
      what: string | null;
      /** The page with the note on it, at the notes. */
      href: string | null;
    }
  | {
      kind: "reply";
      key: string;
      createdMs: number;
      unread: boolean;
      actor: NotificationActor;
      /** "Severance S2E9" (or just the show), when known. */
      what: string | null;
      /** The note's page (/note/<you>/<rkey>: the note, its replies, the composer). */
      href: string | null;
    };

const S = singleton("__tvlogNotifications", () => ({ prunedAt: 0 }));

function store() {
  try {
    return getStore();
  } catch {
    return null;
  }
}

/** Retention and caps, at most hourly, piggybacked on reads. */
function maybePrune(now: number): void {
  if (now - S.prunedAt < NOTIFY_LIMITS.pruneEveryMs) return;
  S.prunedAt = now;
  try {
    store()?.pruneNotifications(now);
  } catch {
    // next hour
  }
}

function within<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p.catch(() => fallback), new Promise<T>((r) => (t = setTimeout(() => r(fallback), ms)))]).finally(() =>
    clearTimeout(t),
  );
}

/**
 * A page of `viewer`'s notifications, newest first (after `cursor`), with
 * names and subjects. `seenMs` decides which are unread (read it before
 * marking them seen). Rows whose actor can't be named are left out.
 */
export async function notificationsFor(
  viewer: string,
  cursor: string | null,
  opts: { seenMs?: number | null; waitMs?: number } = {},
): Promise<{ items: NotificationItem[]; next: string | null }> {
  const st = store();
  if (!st) return { items: [], next: null };
  const now = Date.now();
  maybePrune(now);
  count("notifications.reads");
  const limit = NOTIFY_LIMITS.pageSize;
  const rows = st.notificationsPage(viewer, decodeCursor(cursor), limit);
  if (rows.length === 0) return { items: [], next: null };
  const seenMs = opts.seenMs === undefined ? st.notificationsSeenAt(viewer) : opts.seenMs;
  const waitMs = opts.waitMs ?? 1_500;
  const actors = [...new Set(rows.map((r) => r.actor))];
  const profilesP = within(profilesFor(actors, waitMs - 300), waitMs, new Map());
  // What each liked note is about: the viewer's own log in their index.
  const subjects = new Map<string, { tmdbId: number; season: number | null; episode: number | null }>();
  const noteOf = (r: { kind: string; subject: string }) =>
    r.kind === "like" ? r.subject : r.kind === "reply" ? (parseReplyNotificationSubject(r.subject)?.noteRkey ?? null) : null;
  for (const r of rows) {
    const k = noteOf(r);
    if (!k || subjects.has(k)) continue;
    const s = st.logSubject(viewer, k);
    if (s) subjects.set(k, s);
  }
  const showIds = [...new Set([...subjects.values()].map((s) => s.tmdbId))];
  const showsP = Promise.all(
    showIds.map((id) => within(getShowDetailShared(id).then((d) => d as ShowDetail | null), waitMs, null)),
  );
  const [profiles, shows] = await Promise.all([profilesP, showsP]);
  const titles = new Map(showIds.map((id, i) => [id, shows[i]?.title ?? null] as const));

  const items: NotificationItem[] = [];
  for (const r of rows) {
    const p = profiles.get(r.actor) ?? null;
    const handle = p?.handle ?? st.getAccount(r.actor)?.handle ?? null;
    const name = friendName(p) ?? handleAsName(handle);
    if (!name) continue;
    const actor = { did: r.actor, name, handle, avatar: p?.avatar ?? null };
    const base = { key: encodeCursor(r), createdMs: r.createdMs, unread: isUnread(r.createdMs, seenMs), actor };
    switch (r.kind as NotificationKind) {
      case "follow":
        items.push({ ...base, kind: "follow", following: st.tvFollows(viewer, r.actor) });
        break;
      case "like":
      case "reply": {
        const noteRkey = noteOf(r);
        const s = noteRkey ? (subjects.get(noteRkey) ?? null) : null;
        const title = s ? titles.get(s.tmdbId) ?? null : null;
        const ep = s && s.season !== null && s.episode !== null ? `S${s.season}E${s.episode}` : null;
        const what = title ? (ep ? `${title} ${ep}` : title) : null;
        // A reply opens the note's own page (its replies and the composer);
        // a like, the page with the note on it, at the notes.
        const href =
          r.kind === "reply" && noteRkey
            ? noteHref(viewer, noteRkey)
            : s
              ? `${s.season !== null && s.episode !== null ? episodeHref(s.tmdbId, s.season, s.episode) : s.season !== null ? seasonHref(s.tmdbId, s.season) : showHref(s.tmdbId)}#notes`
              : null;
        items.push({ ...base, kind: r.kind === "reply" ? "reply" : "like", what, href });
        break;
      }
    }
  }
  const last = rows[rows.length - 1];
  return { items, next: rows.length === limit ? encodeCursor(last) : null };
}

/** When `viewer` last opened /notifications (null: never). */
export function notificationsSeenAt(viewer: string): number | null {
  try {
    return store()?.notificationsSeenAt(viewer) ?? null;
  } catch {
    return null;
  }
}

/** /notifications was opened: everything up to now is seen. */
export function markNotificationsSeen(viewer: string, at: number = Date.now()): void {
  try {
    store()?.markNotificationsSeen(viewer, at);
  } catch {
    // the dot stays until the next open
  }
}

/** notificationsStamp: changes whenever the viewer's notifications do ("" with no index). Never throws. */
export function notificationsStamp(viewer: string): string {
  try {
    return store()?.notificationsStamp(viewer) ?? "";
  } catch {
    return "";
  }
}

/** The bell's dot: is anything newer than the last visit to /notifications? Never throws. */
export function hasUnreadNotifications(viewer: string): boolean {
  try {
    return store()?.hasUnreadNotifications(viewer) ?? false;
  } catch {
    return false;
  }
}
