"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import TmdbImage from "@/components/ui/TmdbImage";
import { useRouter } from "next/navigation";
import { PosterRowSection, type PosterRowItem } from "@/components/PosterRow";
import { Poster } from "@/components/ui/Poster";
import { BookmarkIcon } from "@/components/ui/icons/BookmarkIcon";
import { CloseIcon } from "@/components/ui/icons/CloseIcon";
import { SmallCheckIcon } from "@/components/ui/icons/SmallCheckIcon";
import { ToTopIcon } from "@/components/ui/icons/ToTopIcon";
import { HoldMenu, HoldMenuDivider, holdMenuRow, holdTouchGuard, swallowNextClick } from "@/components/HoldMenu";
import { showToast } from "@/components/Toaster";
import type { DiscoverItem, DiscoverPerson } from "@/lib/discover";
import { createHoldTracker, isMenuKey, type HoldTracker } from "@/lib/discoverHold";
import { apiFetch, apiJson } from "@/lib/client/apiFetch";
import { haptic } from "@/lib/client/haptic";
import { showHref } from "@/lib/routes";
import { LIST_MOVE_MS, reducedMotion } from "@/lib/client/flipList";

type WatchState = "none" | "watchlist" | "busy";
/** The wide season card's width: the poster (82) and the text beside it. */
const SEASON_CARD_WIDTH = "w-[200px]";

/**
 * Where the watchlist toggle's answer leaves the show, said plainly: the
 * server answers "watched" for a fully watched show (it stays on Watched
 * Shows) and "watching" for one taken off with episodes logged.
 */
function watchlistToast(on: boolean, state: string | undefined): string {
  if (on) return state === "watching" ? "Removed from your watchlist (still in Watching)" : "Removed from your watchlist";
  if (state === "watched") return "Already watched: it stays on Watched";
  return "Added to your watchlist";
}

/** What the row asks the server; the preview page swaps in fixtures. */
export interface DiscoverApi {
  addToWatchlist(tmdbId: number, title: string, fromWatched: boolean): Promise<{ state?: string }>;
  removeFromWatchlist(tmdbId: number): Promise<{ state?: string }>;
  bump(tmdbId: number, on: boolean): Promise<unknown>;
  dismiss(tmdbId: number, season?: number): Promise<unknown>;
}

const defaultApi: DiscoverApi = {
  addToWatchlist: (tmdbId, title, fromWatched) =>
    apiJson<{ state?: string }>(
      "/api/watchlist",
      { method: "POST", json: { tmdbId, title, ...(fromWatched ? { fromWatched: true } : {}) } },
      "Couldn't add it",
    ),
  removeFromWatchlist: (tmdbId) =>
    apiJson<{ state?: string }>(`/api/watchlist?tmdbId=${tmdbId}`, { method: "DELETE" }, "Couldn't remove it"),
  bump: (tmdbId, on) =>
    on
      ? apiJson("/api/next-up/bumped", { method: "POST", json: { tmdbId } }, "Couldn't bump it")
      : apiJson(`/api/next-up/bumped?tmdbId=${tmdbId}`, { method: "DELETE" }, "Couldn't undo it"),
  dismiss: (tmdbId, season) =>
    apiFetch("/api/discover/dismiss", {
      method: "POST",
      json: season === undefined ? { tmdbId } : { tmdbId, season },
      keepalive: true,
    }),
};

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
export default function DiscoverRow({
  shows,
  // The preview page's fixtures (never in the app): replaces the network calls.
  api = defaultApi,
}: {
  shows: DiscoverItem[];
  api?: DiscoverApi;
}) {
  const router = useRouter();
  const [hidden, setHidden] = useState<Set<number>>(new Set());
  const [watch, setWatch] = useState<Map<number, WatchState>>(new Map());
  // Wide cards bumped ("Bump next") from this row: lit "Next up", undoable.
  const [bumps, setBumps] = useState<Map<number, boolean>>(new Map());
  const [bumping, setBumping] = useState<Set<number>>(new Set());
  // Cards on their way out (Dismiss, Not interested, a season card whose
  // show now has a Next up card): they fold away (width and opacity, the
  // neighbours closing the gap) for LIST_MOVE_MS, then are hidden.
  const [leaving, setLeaving] = useState<Set<number>>(new Set());
  // A card the viewer acted on, where it was: the server may stop serving it
  // (now in Next up), but a toast's Undo brings it back here.
  const kept = useRef(new Map<number, { item: DiscoverItem; index: number }>());
  const [menu, setMenu] = useState<{ show: DiscoverItem; anchor: HTMLElement; keyboard: boolean } | null>(null);
  const trackers = useRef(new Map<number, HoldTracker>());
  const links = useRef(new Map<number, HTMLElement>());

  function open(show: DiscoverItem, anchor: HTMLElement | null, keyboard: boolean) {
    const li = anchor?.closest("li");
    if (li) setMenu({ show, anchor: li as HTMLElement, keyboard });
  }

  function leave(id: number) {
    const hide = () => {
      setHidden((s) => new Set(s).add(id));
      setLeaving((s) => {
        const n = new Set(s);
        n.delete(id);
        return n;
      });
    };
    if (reducedMotion()) return hide();
    setLeaving((s) => new Set(s).add(id));
    setTimeout(hide, LIST_MOVE_MS);
  }

  function unhide(id: number) {
    setHidden((s) => {
      const n = new Set(s);
      n.delete(id);
      return n;
    });
  }

  function notInterested(show: DiscoverItem) {
    setMenu(null);
    leave(show.tmdbId);
    void api.dismiss(show.tmdbId).catch(() => {});
  }

  // The wide card's Dismiss: this season's card only (a later season comes back).
  function dismissSeason(show: DiscoverItem) {
    if (!show.season) return;
    leave(show.tmdbId);
    void api.dismiss(show.tmdbId, show.season.number).catch(() => {});
  }

  // Where the show is: the viewer's toggle once used, else the server's
  // answer (a wide season card knows; a plain poster starts as "none").
  const watchOf = (show: DiscoverItem): WatchState => watch.get(show.tmdbId) ?? (show.onWatchlist ? "watchlist" : "none");

  // The hold menu's watchlist toggle. From a season card, a show on
  // Currently Watching or Watched Shows moves onto the watchlist with its
  // episodes (fromWatched).
  async function toggleWatchlist(show: DiscoverItem): Promise<boolean> {
    const id = show.tmdbId;
    const on = watchOf(show) === "watchlist";
    setMenu(null);
    setWatch((m) => new Map(m).set(id, "busy"));
    try {
      const body = on ? await api.removeFromWatchlist(id) : await api.addToWatchlist(id, show.title, show.season?.wide === true);
      const now = body.state === "watchlist";
      setWatch((m) => new Map(m).set(id, now ? "watchlist" : "none"));
      if (!on && now && show.season?.wide) {
        // A recent add has a Next up card now (upcoming until it airs): the
        // season card leaves, Next up below takes the show (the refresh).
        leave(id);
        showToast(watchlistToast(on, body.state), "success", { label: "Undo", run: () => void undoAdd(show) });
        router.refresh();
        return true;
      }
      showToast(watchlistToast(on, body.state));
      // Off the watchlist, a bump goes with it (Next up below changes).
      if (on && bumps.get(id)) {
        setBumps((m) => new Map(m).set(id, false));
        router.refresh();
      }
      return true;
    } catch (err) {
      setWatch((m) => new Map(m).set(id, on ? "watchlist" : "none"));
      showToast(err instanceof Error && err.message ? err.message : "Something went wrong", "warning");
      return false;
    }
  }

  // The toast's Undo after a season card's add: off the watchlist again,
  // the card back where it was, Next up refreshed.
  async function undoAdd(show: DiscoverItem) {
    try {
      await api.removeFromWatchlist(show.tmdbId);
      setWatch((m) => new Map(m).set(show.tmdbId, "none"));
      unhide(show.tmdbId);
      router.refresh();
    } catch (err) {
      showToast(err instanceof Error && err.message ? err.message : "Couldn't undo", "warning");
    }
  }

  // The wide card's pill. Not on the watchlist: "Watchlist"; tapped, a
  // white "On Watchlist" (a recent add is in Next up below; a tap takes it
  // off again). Already on it when the row was served (an old add, near
  // air day): "Bump next", then a white "Next up" whose tap undoes it.
  type CardState = "none" | "added" | "watchlist" | "bumped";
  const cardOf = (show: DiscoverItem): CardState => {
    if (bumps.get(show.tmdbId)) return "bumped";
    const w = watchOf(show);
    if (w !== "watchlist") return "none";
    return show.onWatchlist ? "watchlist" : "added";
  };

  async function cardAction(show: DiscoverItem, index: number) {
    const id = show.tmdbId;
    const state = cardOf(show);
    // Kept where it is, for an Undo after the server stops serving it.
    kept.current.set(id, { item: show, index });
    if (state === "none" || state === "added") {
      await toggleWatchlist(show);
      return;
    }
    const on = state === "watchlist";
    setBumping((b) => new Set(b).add(id));
    try {
      await api.bump(id, on);
      setBumps((m) => new Map(m).set(id, on));
      if (on) {
        // Bumped, the show has a Next up card: the card leaves (Undo below).
        leave(id);
        showToast("Bumped into Next up", "success", {
          label: "Undo",
          run: () =>
            void api
              .bump(id, false)
              .then(() => {
                setBumps((m) => new Map(m).set(id, false));
                unhide(id);
                router.refresh();
              })
              .catch(() => showToast("Couldn't undo", "warning")),
        });
      } else showToast("Bump undone");
      // Next up below reads the bump.
      router.refresh();
    } catch (err) {
      showToast(err instanceof Error && err.message ? err.message : "Something went wrong", "warning");
    } finally {
      setBumping((b) => {
        const n = new Set(b);
        n.delete(id);
        return n;
      });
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

  const all = [...shows];
  for (const [id, { item, index }] of kept.current) {
    if (!all.some((s) => s.tmdbId === id)) all.splice(Math.min(index, all.length), 0, item);
  }
  const visible = all.filter((s) => !hidden.has(s.tmdbId));
  return (
    <>
      <PosterRowSection
        id="discover"
        heading="Discover"
        data-discover
        items={visible.map((show, i): PosterRowItem => {
          const t = () => tracker(show);
          const wide = show.season?.wide === true;
          return {
            key: show.tmdbId,
            href: showHref(show.tmdbId),
            posterUrl: show.posterUrl,
            label: labelFor(show),
            ...(wide ? { width: SEASON_CARD_WIDTH, art: <SeasonCardArt show={show} priority={i < 3} /> } : {}),
            // Folding away: width to 0 and a -8px margin take the gap with it.
            className: `transition-[width,margin,opacity] duration-[240ms] ease-out motion-reduce:transition-none ${
              leaving.has(show.tmdbId) ? "pointer-events-none !w-0 -mr-2 overflow-hidden opacity-0" : ""
            }`,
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
                {wide && (
                  <SeasonCardActions
                    show={show}
                    state={cardOf(show)}
                    busy={bumping.has(show.tmdbId) || watch.get(show.tmdbId) === "busy"}
                    onAction={() => void cardAction(show, i)}
                    onDismiss={() => dismissSeason(show)}
                  />
                )}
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
          watch={watchOf(menu.show)}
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
          {show.season?.wide ? (
            <SeasonCardArt show={show} />
          ) : (
            show.posterUrl && <TmdbImage src={show.posterUrl} art="poster" sizes="82px" className="object-cover" />
          )}
        </div>
      )}
    >
      <button type="button" role="menuitem" disabled={watch === "busy"} onClick={onWatchlist} className={`${holdMenuRow} text-gray-100`}>
        <BookmarkIcon filled={on} className="h-[18px] w-[18px] text-gray-400" />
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

/** "Season 2 · Jan 12" (or just "Season 2" with no date). */
function seasonLine(show: DiscoverItem): string {
  const s = show.season;
  if (!s) return "";
  return s.dateLabel ? `Season ${s.number} · ${s.dateLabel}` : `Season ${s.number}`;
}

// The wide card's text, in the link (SeasonCardArt) and again, invisible,
// over it (SeasonCardActions), so the pill sits right under it whatever
// the title's line count.
function SeasonCardText({ show }: { show: DiscoverItem }) {
  return (
    <>
      <p className="line-clamp-2 text-[13px] font-semibold leading-tight text-gray-100">{show.title}</p>
      <p className="mt-0.5 truncate text-[11px] text-gray-400">{seasonLine(show)}</p>
    </>
  );
}

const seasonTextBox = "min-w-0 flex-1 py-2 pl-2 pr-1";

/**
 * The wide season card's art, inside the show's link: the poster at the
 * row's size on the left, the title (two lines, then cut at the end) and
 * "Season 2 · Jan 12" beside it, on the cards' surface grey, the posters'
 * height. The pill and Dismiss are drawn over it, outside the link
 * (SeasonCardActions).
 */
function SeasonCardArt({ show, priority = false }: { show: DiscoverItem; priority?: boolean }) {
  return (
    <div className="flex h-[123px] overflow-hidden rounded-md bg-surface">
      <Poster
        url={show.posterUrl}
        sizes="82px"
        priority={priority}
        draggable={false}
        box="relative h-full w-[82px] shrink-0 overflow-hidden bg-raised"
      />
      <div className={seasonTextBox}>
        <SeasonCardText show={show} />
      </div>
    </div>
  );
}

/**
 * The wide card's controls, outside the link, over its text side: the pill
 * right under the text (outline "Watchlist"; once added from here a white
 * "On Watchlist" that a tap takes off again; for a show that was already on
 * the watchlist "Bump next", then a white "Next up" whose tap undoes it),
 * and a quiet "Dismiss" in the bottom right corner that hides this season's
 * card. The layer lets taps through to the link except on the two buttons.
 * With a two-line title the pill ends about 5px above Dismiss's tap area
 * (27px tall, kept wide instead: the card can't grow).
 */
function SeasonCardActions({
  show,
  state,
  busy,
  onAction,
  onDismiss,
}: {
  show: DiscoverItem;
  state: "none" | "added" | "watchlist" | "bumped";
  busy: boolean;
  onAction: () => void;
  onDismiss: () => void;
}) {
  return (
    <div className="pointer-events-none absolute inset-y-0 left-[82px] right-0 z-10 flex">
      <div className={seasonTextBox}>
        <div aria-hidden className="invisible">
          <SeasonCardText show={show} />
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={onAction}
          aria-pressed={state === "none" || state === "watchlist" ? undefined : true}
          aria-label={
            state === "none"
              ? `Add ${show.title} to your watchlist`
              : state === "added"
                ? `Remove ${show.title} from your watchlist`
                : state === "watchlist"
                  ? `Bump ${show.title} into Next up`
                  : `${show.title} is bumped into Next up. Undo`
          }
          className={`pointer-events-auto mt-1.5 inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-[3px] text-[11px] font-semibold transition-colors disabled:opacity-50 ${
            state === "bumped" || state === "added"
              ? "border border-white bg-white text-black hover:bg-gray-200"
              : "border border-gray-700 text-gray-200 hover:border-gray-500 hover:text-white"
          }`}
        >
          {state === "none" ? (
            <>
              <BookmarkIcon className="h-3 w-3" />
              Watchlist
            </>
          ) : state === "added" ? (
            <>
              <BookmarkIcon filled className="h-3 w-3" />
              On Watchlist
            </>
          ) : state === "watchlist" ? (
            <>
              <ToTopIcon className="h-3 w-3" />
              Bump next
            </>
          ) : (
            <>
              <SmallCheckIcon className="h-3 w-3" strokeWidth={2.4} />
              Next up
            </>
          )}
        </button>
      </div>
      <button
        type="button"
        onClick={onDismiss}
        aria-label={`Dismiss Season ${show.season?.number ?? ""} of ${show.title}`}
        className="pointer-events-auto absolute bottom-0 right-0 pb-2 pl-4 pr-2.5 pt-1 text-[11px] text-gray-500 transition-colors hover:text-gray-300"
      >
        Dismiss
      </button>
    </div>
  );
}

/** "Severance, watched by Sam and Alex" (names only where known). */
function labelFor(show: DiscoverItem): string {
  if (show.season?.wide) return `${show.title}, ${seasonLine(show)}`;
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
