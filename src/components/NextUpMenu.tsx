"use client";

import { useEffect, useRef, useState, type HTMLAttributes } from "react";
import { useRouter } from "next/navigation";
import { HoldMenu, HoldMenuDivider, holdMenuRow, holdTouchGuard, swallowNextClick } from "@/components/HoldMenu";
import { TextLift } from "@/components/CopyHold";
import { createHoldTracker, isMenuKey, type HoldTracker } from "@/lib/discoverHold";
import { haptic } from "@/lib/client/haptic";
import { seasonHref, showHref } from "@/lib/routes";

type Point = { x: number; y: number };
type Open = { target: HTMLElement; point: Point | null; keyboard: boolean };

/**
 * Press and hold a Next up card on the home (components/Watching): the
 * app's hold menu (components/HoldMenu, as on a Discover poster) with "Go
 * to show", "Go to season" (the season of the card's next episode) and
 * "Remove from Next up". The gesture is lib/discoverHold's (still for
 * HOLD_MS, given up past MOVE_SLOP_PX or on pointercancel, so a scroll that
 * starts on a card never opens it). A press that starts on the card's log
 * button is left to the button. Right-click, the context-menu key or
 * Shift+F10 on the focused card's link, or (screen readers) the card's
 * visually hidden "More for <title>" button open the same menu. The press
 * that opened it never opens the episode; a quick tap still does. The card
 * suppresses the system long-press callout, selection and link drag.
 */
export function useNextUpHold({
  tmdbId,
  seasonNumber,
  title,
  onRemove,
}: {
  tmdbId: number;
  seasonNumber: number;
  title: string;
  onRemove: () => void;
}) {
  const [menu, setMenu] = useState<Open | null>(null);
  const tracker = useRef<HoldTracker | null>(null);
  const pressed = useRef<{ target: HTMLElement; point: Point; at: number } | null>(null);

  function t(): HoldTracker {
    if (!tracker.current) {
      tracker.current = createHoldTracker(() => {
        const p = pressed.current;
        if (!p) return;
        haptic();
        setMenu({ target: p.target, point: p.point, keyboard: false });
      }, {
        set: (fn, ms) => setTimeout(fn, ms),
        clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
      });
    }
    return tracker.current;
  }

  useEffect(() => () => tracker.current?.cancel(), []);

  const onLogButton = (e: { target: EventTarget }) => !!(e.target as Element | null)?.closest?.("button");

  // On the card's outer element (pointer events bubble from its links).
  const cardProps: HTMLAttributes<HTMLElement> & { ref: typeof holdTouchGuard } = {
    // The page stays put under a finger dragging to a row (HoldMenu).
    ref: holdTouchGuard,
    onPointerDown: (e) => {
      if (!e.isPrimary || onLogButton(e)) return;
      pressed.current = { target: e.currentTarget, point: { x: e.clientX, y: e.clientY }, at: Date.now() };
      t().down(e.clientX, e.clientY, e.pointerType, e.button);
    },
    onPointerMove: (e) => tracker.current?.move(e.clientX, e.clientY),
    onPointerUp: () => {
      if (tracker.current?.up()) swallowNextClick();
    },
    onPointerCancel: () => tracker.current?.cancel(),
    // The menu's dimmed page coming up under a still finger can read as a
    // leave: only a press still being timed is given up.
    onPointerLeave: () => {
      if (tracker.current?.pending()) tracker.current.cancel();
    },
    onContextMenu: (e) => {
      if (onLogButton(e)) return;
      // No system menu or link preview: ours instead (right-click, or a
      // platform's own long-press menu event).
      e.preventDefault();
      tracker.current?.cancel();
      swallowNextClick();
      setMenu((m) => m ?? { target: e.currentTarget, point: { x: e.clientX, y: e.clientY }, keyboard: false });
    },
    onKeyDown: (e) => {
      if (!isMenuKey(e) || onLogButton(e)) return;
      e.preventDefault();
      setMenu({ target: e.currentTarget, point: null, keyboard: true });
    },
  };

  const openFromButton = (button: HTMLElement) => {
    const card = button.closest<HTMLElement>("[data-next-up-card]");
    if (card) setMenu({ target: card, point: null, keyboard: true });
  };

  const node = menu ? (
    <NextUpMenu
      target={menu.target}
      point={menu.point}
      keyboard={menu.keyboard}
      title={title}
      showPath={showHref(tmdbId)}
      seasonPath={seasonHref(tmdbId, seasonNumber)}
      onRemove={onRemove}
      onClose={() => setMenu(null)}
    />
  ) : null;
  return { cardProps, openFromButton, menu: node };
}

function NextUpMenu({
  target,
  point,
  keyboard,
  title,
  showPath,
  seasonPath,
  onRemove,
  onClose,
}: {
  target: HTMLElement;
  point: Point | null;
  keyboard: boolean;
  title: string;
  showPath: string;
  seasonPath: string;
  onRemove: () => void;
  onClose: () => void;
}) {
  const router = useRouter();
  const go = (href: string) => {
    onClose();
    router.push(href);
  };
  const link = target.querySelector<HTMLElement>("a");
  return (
    <HoldMenu
      target={target}
      label={title}
      keyboard={keyboard}
      point={point}
      focusOnClose={link}
      onClose={onClose}
      lift={(box) => <TextLift target={target} box={box} />}
    >
      <button type="button" role="menuitem" onClick={() => go(showPath)} className={`${holdMenuRow} text-gray-100`}>
        Go to show
      </button>
      <HoldMenuDivider />
      <button type="button" role="menuitem" onClick={() => go(seasonPath)} className={`${holdMenuRow} text-gray-100`}>
        Go to season
      </button>
      <HoldMenuDivider />
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onClose();
          onRemove();
        }}
        className={`${holdMenuRow} text-red-300`}
      >
        Remove from Next up
      </button>
    </HoldMenu>
  );
}
