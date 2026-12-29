"use client";

import { useEffect, useRef, useState, type AnchorHTMLAttributes } from "react";
import { useRouter } from "next/navigation";
import { HoldMenu, HoldMenuDivider, holdMenuRow, swallowNextClick } from "@/components/HoldMenu";
import { TextLift } from "@/components/CopyHold";
import { BookmarkIcon } from "@/components/ui/icons/BookmarkIcon";
import { showToast } from "@/components/Toaster";
import { createHoldTracker, isMenuKey, type HoldTracker } from "@/lib/discoverHold";
import { haptic } from "@/lib/client/haptic";
import { apiJson } from "@/lib/client/apiFetch";
import { episodeHref, profileHref, seasonHref, showHref } from "@/lib/routes";

/** What a held Activity card is about: its show, the episode or season, and whose it is. */
export interface ActivityHoldSubject {
  key: string;
  tmdbId: number;
  title: string;
  season: number | null;
  // An episode (a single log, an episode favorite), else null (a run: its season).
  episode: number | null;
  person: { name: string; actor: string };
}

type Point = { x: number; y: number };
type Open = { subject: ActivityHoldSubject; target: HTMLElement; point: Point | null; keyboard: boolean };

/**
 * Press and hold an Activity card on the home (components/FriendsRow): the
 * app's hold menu (components/HoldMenu, the Next up cards' and Discover
 * posters' gesture, lib/discoverHold) with what the app already does for a
 * show: "Go to episode" (or "Go to season" for a run, a season favorite),
 * "Go to show", "Add to watchlist" (only for a show the viewer has neither
 * logged nor shelved; the same POST /api/watchlist as Discover's) and the
 * person's profile. A quick tap still opens the card's entry on /activity;
 * the press that opened the menu doesn't. Right-click, the context-menu key
 * or Shift+F10 on a focused card, or (screen readers) the card's visually
 * hidden "More for …" button open the same menu.
 */
export function useActivityHold(known: ReadonlySet<number>) {
  const [menu, setMenu] = useState<Open | null>(null);
  const [added, setAdded] = useState<ReadonlySet<number>>(new Set());
  const trackers = useRef(new Map<string, HoldTracker>());
  const pressed = useRef<{ subject: ActivityHoldSubject; target: HTMLElement; point: Point } | null>(null);

  useEffect(() => {
    const all = trackers.current;
    return () => all.forEach((t) => t.cancel());
  }, []);

  function tracker(key: string): HoldTracker {
    let t = trackers.current.get(key);
    if (!t) {
      t = createHoldTracker(
        () => {
          const p = pressed.current;
          if (!p) return;
          haptic();
          setMenu({ subject: p.subject, target: p.target, point: p.point, keyboard: false });
        },
        { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) },
      );
      trackers.current.set(key, t);
    }
    return t;
  }

  // What is lifted over the dimmed page: the card's picture (its first link),
  // as a Discover poster's; the menu opens under it.
  const cardOf = (el: Element) =>
    (el.closest("li")?.querySelector<HTMLElement>("a") ?? el) as HTMLElement;

  /** The card link's handlers (PosterRowItem.linkProps): the hold, and no system callout or drag. */
  function linkProps(subject: ActivityHoldSubject): Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> {
    const t = () => tracker(subject.key);
    return {
      draggable: false,
      className: "select-none [-webkit-user-select:none] [-webkit-touch-callout:none] [-webkit-user-drag:none]",
      onPointerDown: (e) => {
        if (!e.isPrimary) return;
        pressed.current = { subject, target: cardOf(e.currentTarget), point: { x: e.clientX, y: e.clientY } };
        t().down(e.clientX, e.clientY, e.pointerType, e.button);
      },
      onPointerMove: (e) => t().move(e.clientX, e.clientY),
      onPointerUp: () => {
        if (t().up()) swallowNextClick();
      },
      onPointerCancel: () => t().cancel(),
      onPointerLeave: () => {
        if (t().pending()) t().cancel();
      },
      onContextMenu: (e) => {
        e.preventDefault();
        t().cancel();
        swallowNextClick();
        // Read now: React clears currentTarget before a state updater runs.
        const target = cardOf(e.currentTarget);
        const point = { x: e.clientX, y: e.clientY };
        setMenu((m) => m ?? { subject, target, point, keyboard: false });
      },
      onKeyDown: (e) => {
        if (!isMenuKey(e)) return;
        e.preventDefault();
        setMenu({ subject, target: cardOf(e.currentTarget), point: null, keyboard: true });
      },
    };
  }

  /** The card's visually hidden "More for …" button (screen readers), outside its link. */
  function menuButton(subject: ActivityHoldSubject, label: string) {
    return (
      <button
        type="button"
        tabIndex={-1}
        aria-haspopup="menu"
        onClick={(e) => setMenu({ subject, target: cardOf(e.currentTarget), point: null, keyboard: true })}
        className="sr-only"
      >
        {`More for ${label}`}
      </button>
    );
  }

  const node = menu ? (
    <ActivityMenu
      open={menu}
      canAdd={!known.has(menu.subject.tmdbId) && !added.has(menu.subject.tmdbId)}
      onAdded={(id) => setAdded((s) => new Set(s).add(id))}
      onClose={() => setMenu(null)}
    />
  ) : null;
  return { linkProps, menuButton, menu: node };
}

function ActivityMenu({
  open,
  canAdd,
  onAdded,
  onClose,
}: {
  open: Open;
  canAdd: boolean;
  onAdded: (tmdbId: number) => void;
  onClose: () => void;
}) {
  const router = useRouter();
  const { subject: s, target } = open;
  const go = (href: string) => {
    onClose();
    router.push(href);
  };
  async function add() {
    onClose();
    try {
      const body = await apiJson<{ state?: string }>(
        "/api/watchlist",
        { method: "POST", json: { tmdbId: s.tmdbId, title: s.title } },
        "Couldn't add it",
      );
      onAdded(s.tmdbId);
      showToast(body.state === "watched" ? "Already watched: it stays on Watched" : "Added to your watchlist");
    } catch (err) {
      showToast(err instanceof Error && err.message ? err.message : "Something went wrong", "warning");
    }
  }
  const sub =
    s.season !== null && s.episode !== null
      ? { label: "Go to episode", href: episodeHref(s.tmdbId, s.season, s.episode) }
      : s.season !== null
        ? { label: "Go to season", href: seasonHref(s.tmdbId, s.season) }
        : null;
  return (
    <HoldMenu
      target={target}
      label={s.title}
      keyboard={open.keyboard}
      point={open.point}
      focusOnClose={target}
      onClose={onClose}
      lift={(box) => <TextLift target={target} box={box} />}
    >
      {sub && (
        <>
          <button type="button" role="menuitem" onClick={() => go(sub.href)} className={`${holdMenuRow} text-gray-100`}>
            {sub.label}
          </button>
          <HoldMenuDivider />
        </>
      )}
      <button type="button" role="menuitem" onClick={() => go(showHref(s.tmdbId))} className={`${holdMenuRow} text-gray-100`}>
        Go to show
      </button>
      {canAdd && (
        <>
          <HoldMenuDivider />
          <button type="button" role="menuitem" onClick={() => void add()} className={`${holdMenuRow} text-gray-100`}>
            <BookmarkIcon className="h-[18px] w-[18px] text-gray-400" />
            Add to watchlist
          </button>
        </>
      )}
      <HoldMenuDivider />
      <button type="button" role="menuitem" onClick={() => go(profileHref(s.person.actor))} className={`${holdMenuRow} text-gray-100`}>
        {`${s.person.name}'s profile`}
      </button>
    </HoldMenu>
  );
}
