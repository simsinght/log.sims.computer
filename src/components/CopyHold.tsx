"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ElementType, type HTMLAttributes, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { HoldMenu, HoldMenuDivider, holdMenuRow, holdTouchGuard, swallowNextClick } from "@/components/HoldMenu";
import { showToast } from "@/components/Toaster";
import { copyText } from "@/lib/client/copyText";
import { createHoldTracker, type HoldTracker } from "@/lib/discoverHold";
import { haptic } from "@/lib/client/haptic";

/** A row of the menu: text to copy, or an in-app page to open. */
export type CopyHoldItem = { label: string; copy: string } | { label: string; href: string };

/**
 * Press and hold on a page's title or synopsis (show, season, episode):
 * instead of the browser's text selection, the app's hold menu
 * (components/HoldMenu, as on a Discover poster) with "Copy title" and
 * the like. The gesture is lib/discoverHold's (still for HOLD_MS, given up
 * past MOVE_SLOP_PX or on pointercancel, so a scroll that starts here
 * never opens it). Touch and pen only: a mouse keeps selecting text, and
 * the selection and callout are switched off for coarse pointers only
 * (.hold-copy in globals.css). A plain tap does what it did before.
 */
export function useCopyHold(items: CopyHoldItem[], label: string) {
  const [menu, setMenu] = useState<{ target: HTMLElement; point: { x: number; y: number } } | null>(null);
  const tracker = useRef<HoldTracker | null>(null);
  const pressed = useRef<{ target: HTMLElement; point: { x: number; y: number }; at: number } | null>(null);

  function t(): HoldTracker {
    if (!tracker.current) {
      tracker.current = createHoldTracker(() => {
        if (!pressed.current) return;
        haptic();
        setMenu(pressed.current);
      }, {
        set: (fn, ms) => setTimeout(fn, ms),
        clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
      });
    }
    return tracker.current;
  }

  useEffect(() => () => tracker.current?.cancel(), []);

  const props: HTMLAttributes<HTMLElement> & { "data-hold-copy": ""; ref: typeof holdTouchGuard } = {
    "data-hold-copy": "",
    // The page stays put under a finger dragging to a row (HoldMenu).
    ref: holdTouchGuard,
    onPointerDown: (e) => {
      if (!e.isPrimary || e.pointerType === "mouse") return;
      pressed.current = { target: e.currentTarget, point: { x: e.clientX, y: e.clientY }, at: Date.now() };
      t().down(e.clientX, e.clientY, e.pointerType, e.button);
    },
    onPointerMove: (e) => tracker.current?.move(e.clientX, e.clientY),
    onPointerUp: () => {
      if (tracker.current?.up()) swallowNextClick();
    },
    onPointerCancel: () => tracker.current?.cancel(),
    // The menu's dimmed page coming up under a still finger can read as a
    // leave: only a press still being timed is given up, so the release
    // after a hold is still known (its click swallowed).
    onPointerLeave: () => {
      if (tracker.current?.pending()) tracker.current.cancel();
    },
    onContextMenu: (e) => {
      // A touch long-press's own menu event (Android): ours instead. A
      // mouse's right-click keeps the browser's menu.
      const p = pressed.current;
      if (!p || Date.now() - p.at > 1500) return;
      e.preventDefault();
      tracker.current?.cancel();
      setMenu((m) => m ?? p);
    },
  };

  const node = menu ? (
    <CopyMenu items={items} label={label} target={menu.target} point={menu.point} onClose={() => setMenu(null)} />
  ) : null;
  return { props, menu: node };
}

/** A title or synopsis element with the hold menu. */
export default function CopyHold({
  as: Tag = "p",
  items,
  label,
  className = "",
  children,
}: {
  as?: ElementType;
  items: CopyHoldItem[];
  label: string;
  className?: string;
  children: ReactNode;
}) {
  const { props, menu } = useCopyHold(items, label);
  return (
    <>
      <Tag {...props} className={`hold-copy ${className}`}>
        {children}
      </Tag>
      {menu}
    </>
  );
}

function CopyMenu({
  items,
  label,
  target,
  point,
  onClose,
}: {
  items: CopyHoldItem[];
  label: string;
  target: HTMLElement;
  point: { x: number; y: number };
  onClose: () => void;
}) {
  const router = useRouter();
  const pick = async (item: CopyHoldItem) => {
    onClose();
    if ("href" in item) {
      router.push(item.href);
      return;
    }
    if (await copyText(item.copy)) showToast("Copied");
    else showToast("Couldn't copy", "warning");
  };
  return (
    <HoldMenu
      target={target}
      label={label}
      keyboard={false}
      point={point}
      onClose={onClose}
      lift={(box) => <TextLift target={target} box={box} />}
    >
      {items.map((item, i) => (
        <div key={item.label}>
          {i > 0 && <HoldMenuDivider />}
          <button type="button" role="menuitem" onClick={() => void pick(item)} className={`${holdMenuRow} text-gray-100`}>
            {item.label}
          </button>
        </div>
      ))}
    </HoldMenu>
  );
}

/**
 * The held text drawn again over the dimmed page, exactly where it is, with
 * nothing around it (no panel, border or padding): a copy of the element
 * (its own classes carry the type; its color is read from the original).
 * Also the home's Next up card (components/NextUpMenu), drawn the same way.
 */
export function TextLift({ target, box }: { target: HTMLElement; box: DOMRect }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const host = ref.current;
    if (!host) return;
    const clone = target.cloneNode(true) as HTMLElement;
    clone.removeAttribute("id");
    clone.style.margin = "0";
    clone.style.width = `${box.width}px`;
    host.style.color = getComputedStyle(target).color;
    host.replaceChildren(clone);
  }, [target, box]);
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute"
      style={{ left: box.left, top: box.top, width: box.width, height: box.height }}
    >
      <div ref={ref} />
    </div>
  );
}
