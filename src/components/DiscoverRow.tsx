"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import { PosterRowSection, type PosterRowItem } from "@/components/PosterRow";
import { CheckIcon } from "@/components/ui/icons/CheckIcon";
import { CloseIcon } from "@/components/ui/icons/CloseIcon";
import { PlusIcon } from "@/components/ui/icons/PlusIcon";
import { HoldMenu, HoldMenuDivider, holdMenuRow, holdTouchGuard, swallowNextClick } from "@/components/HoldMenu";
import { showToast } from "@/components/Toaster";
import type { DiscoverItem, DiscoverPerson } from "@/lib/discover";
import { createHoldTracker, isMenuKey, type HoldTracker } from "@/lib/discoverHold";
import { apiFetch, apiJson } from "@/lib/client/apiFetch";
import { haptic } from "@/lib/client/haptic";
import { showHref } from "@/lib/routes";

type WatchState = "none" | "watchlist" | "busy";

/**
 * When the hold's haptic plays (lib/client/haptic): "open", the moment the
 * menu opens (from the hold's timer, finger still down: iOS may refuse a
 * haptic outside a user-activation window there), or "release", when the
 * finger lifts (pointerup is an activation-triggering event, so iOS should
 * allow it, but the tap comes after the menu has appeared).
 */
const HAPTIC_AT: "open" | "release" = "open";

/**
 * The home's Discover row (lib/discover, lib/discoverServer): posters only,
 * what the people the viewer follows on tvlog watched first, then fill.
 * On a poster's lower edge, a small overlapping stack of the avatars of
 * those people who watched it (at most 3; no names, no count); their names
 * are only in the link's accessible name. Nothing to show: no section.
 *
 * No control on the posters. Press and hold one (lib/discoverHold: HOLD_MS
 * still, cancelled past MOVE_SLOP_PX so scrolling the row never opens it),
 * right-click it, or on a focused poster press the context-menu key or
 * Shift+F10, and a small menu opens by it, iOS-style in the app's dark
 * look: the page dims, the poster stays lit and slightly lifted, and the
 * menu lists "Add to watchlist" / "On watchlist" (a toggle, /api/watchlist)
 * and, last, "Not interested" (hides the show from Discover for good,
 * /api/discover/dismiss). Tapping outside, Escape or any scroll closes it;
 * the press that opened it never opens the show, a quick tap still does.
 * Screen readers get a visually hidden "More for <title>" button per
 * poster (out of the tab order) that opens the same menu.
 *
 * The posters suppress the system long-press callout, selection and image
 * drag (-webkit-touch-callout, user-select, -webkit-user-drag,
 * draggable=false, contextmenu prevented); touch-action and touch events
 * are left alone, so taps and the row's native scroll are unchanged.
 */
export default function DiscoverRow({ shows }: { shows: DiscoverItem[] }) {
  const [hidden, setHidden] = useState<Set<number>>(new Set());
  const [watch, setWatch] = useState<Map<number, WatchState>>(new Map());
  const [menu, setMenu] = useState<{ show: DiscoverItem; anchor: HTMLElement; keyboard: boolean } | null>(null);
  const trackers = useRef(new Map<number, HoldTracker>());
  const links = useRef(new Map<number, HTMLElement>());

  function open(show: DiscoverItem, anchor: HTMLElement | null, keyboard: boolean) {
    const li = anchor?.closest("li");
    if (li) setMenu({ show, anchor: li as HTMLElement, keyboard });
  }

  function notInterested(show: DiscoverItem) {
    setMenu(null);
    setHidden((s) => new Set(s).add(show.tmdbId));
    void apiFetch("/api/discover/dismiss", { method: "POST", json: { tmdbId: show.tmdbId }, keepalive: true }).catch(
      () => {},
    );
  }

  async function toggleWatchlist(show: DiscoverItem) {
    const id = show.tmdbId;
    const on = watch.get(id) === "watchlist";
    setMenu(null);
    setWatch((m) => new Map(m).set(id, "busy"));
    try {
      const body = on
        ? await apiJson<{ state?: string }>(`/api/watchlist?tmdbId=${id}`, { method: "DELETE" }, "Couldn't remove it")
        : await apiJson<{ state?: string }>("/api/watchlist", { method: "POST", json: { tmdbId: id, title: show.title } }, "Couldn't add it");
      setWatch((m) => new Map(m).set(id, body.state === "watchlist" ? "watchlist" : "none"));
      showToast(on ? "Removed from your watchlist" : "Added to your watchlist");
    } catch (err) {
      setWatch((m) => new Map(m).set(id, on ? "watchlist" : "none"));
      showToast(err instanceof Error && err.message ? err.message : "Something went wrong", "warning");
    }
  }

  function tracker(show: DiscoverItem): HoldTracker {
    let t = trackers.current.get(show.tmdbId);
    if (!t) {
      t = createHoldTracker(() => {
        if (HAPTIC_AT === "open") haptic();
        open(show, links.current.get(show.tmdbId) ?? null, false);
      }, {
        set: (fn, ms) => setTimeout(fn, ms),
        clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
      });
      trackers.current.set(show.tmdbId, t);
    }
    return t;
  }

  useEffect(() => {
    const all = trackers.current;
    return () => all.forEach((t) => t.cancel());
  }, []);

  // The page (and the row) stay put under a finger dragging from a held
  // poster to a row of the menu (HoldMenu); on the row, which holds every poster.
  const hasRow = shows.length > 0;
  useEffect(() => {
    if (!hasRow) return;
    const row = document.querySelector<HTMLElement>("[data-discover]");
    return row ? (holdTouchGuard(row) ?? undefined) : undefined;
  }, [hasRow]);

  const visible = shows.filter((s) => !hidden.has(s.tmdbId));
  return (
    <>
      <PosterRowSection
        id="discover"
        heading="Discover"
        data-discover
        items={visible.map((show): PosterRowItem => {
          const t = () => tracker(show);
          return {
            key: show.tmdbId,
            href: showHref(show.tmdbId),
            posterUrl: show.posterUrl,
            label: labelFor(show),
            linkProps: {
              draggable: false,
              className: "select-none [-webkit-user-select:none] [-webkit-touch-callout:none] [-webkit-user-drag:none]",
              onPointerDown: (e) => {
                if (!e.isPrimary) return;
                links.current.set(show.tmdbId, e.currentTarget);
                t().down(e.clientX, e.clientY, e.pointerType, e.button);
              },
              onPointerMove: (e) => t().move(e.clientX, e.clientY),
              onPointerUp: () => {
                if (!t().up()) return;
                if (HAPTIC_AT === "release") haptic();
                swallowNextClick();
              },
              onPointerCancel: () => t().cancel(),
              // The menu's dimmed page coming up under a still finger can
              // read as a leave: only a press still being timed is given up.
              onPointerLeave: () => {
                if (t().pending()) t().cancel();
              },
              onContextMenu: (e) => {
                // No system menu or link preview: ours instead (right-click,
                // or a platform's own long-press menu event).
                e.preventDefault();
                t().cancel();
                swallowNextClick();
                open(show, e.currentTarget, false);
              },
              onKeyDown: (e) => {
                if (!isMenuKey(e)) return;
                e.preventDefault();
                open(show, e.currentTarget, true);
              },
            },
            overlay: (
              <>
                {show.people.length > 0 && <Watchers people={show.people} />}
                {/* For screen readers (swipe or browse to it); not a tab stop. */}
                <button
                  type="button"
                  tabIndex={-1}
                  aria-haspopup="menu"
                  onClick={(e) => open(show, e.currentTarget, true)}
                  className="sr-only"
                >
                  {`More for ${show.title}`}
                </button>
              </>
            ),
          };
        })}
      />
      {menu && (
        <PosterMenu
          show={menu.show}
          anchor={menu.anchor}
          keyboard={menu.keyboard}
          watch={watch.get(menu.show.tmdbId) ?? "none"}
          onWatchlist={() => void toggleWatchlist(menu.show)}
          onNotInterested={() => notInterested(menu.show)}
          onClose={() => setMenu(null)}
        />
      )}
    </>
  );
}

/**
 * The menu (components/HoldMenu): the page dimmed, the poster drawn again
 * lit and a little lifted where it is, and the rows under it.
 */
function PosterMenu({
  show,
  anchor,
  keyboard,
  watch,
  onWatchlist,
  onNotInterested,
  onClose,
}: {
  show: DiscoverItem;
  anchor: HTMLElement;
  keyboard: boolean;
  watch: WatchState;
  onWatchlist: () => void;
  onNotInterested: () => void;
  onClose: () => void;
}) {
  const link = anchor.querySelector("a");
  const on = watch === "watchlist";
  return (
    <HoldMenu
      target={link ?? anchor}
      label={show.title}
      keyboard={keyboard}
      focusOnClose={link}
      onClose={onClose}
      lift={(box) => (
        <div
          aria-hidden
          className="pointer-events-none absolute overflow-hidden rounded-md shadow-2xl ring-1 ring-white/10 motion-safe:scale-[1.04] motion-safe:transition-transform"
          style={{ left: box.left, top: box.top, width: box.width, height: box.height }}
        >
          {show.posterUrl && <Image src={show.posterUrl} alt="" fill sizes="82px" className="object-cover" />}
        </div>
      )}
    >
      <button type="button" role="menuitem" disabled={watch === "busy"} onClick={onWatchlist} className={`${holdMenuRow} text-gray-100`}>
        {on ? <CheckIcon className="h-[18px] w-[18px] text-gray-400" /> : <PlusIcon className="h-[18px] w-[18px] text-gray-400" />}
        {on ? "On watchlist" : "Add to watchlist"}
      </button>
      <HoldMenuDivider />
      <button type="button" role="menuitem" onClick={onNotInterested} className={`${holdMenuRow} text-red-300`}>
        <CloseIcon className="h-[18px] w-[18px]" strokeWidth={2} />
        Not interested
      </button>
    </HoldMenu>
  );
}

/** "Severance, watched by Sam and Alex" (names only where known). */
function labelFor(show: DiscoverItem): string {
  if (show.people.length === 0) return show.title;
  const names = show.people.map((p) => p.name).filter((n): n is string => !!n);
  if (names.length === 0) return `${show.title}, watched by people you follow`;
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `${show.title}, watched by ${list}`;
}

/**
 * The avatars on the poster's lower-left edge: plain 18px circles, each
 * with a thin dark ring so it reads against any poster, overlapping by a
 * third. Decorative (the link's name carries it) and not a tap target.
 */
function Watchers({ people }: { people: DiscoverPerson[] }) {
  return (
    <span aria-hidden className="pointer-events-none absolute bottom-1 left-1 z-10 flex -space-x-1.5">
      {people.map((p, i) => (
        <span
          key={i}
          className="relative h-[18px] w-[18px] shrink-0 overflow-hidden rounded-full bg-[#2a2a2a] ring-[1.5px] ring-black/80"
        >
          {p.avatar && <Image src={p.avatar} alt="" fill sizes="18px" loading="lazy" className="object-cover" />}
        </span>
      ))}
    </span>
  );
}
