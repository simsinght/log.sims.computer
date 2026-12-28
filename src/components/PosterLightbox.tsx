"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { HEADER_POSTER_BOX, Poster } from "@/components/ui/Poster";
import { CloseIcon } from "@/components/ui/icons/CloseIcon";
import { useScrollLock } from "@/lib/useScrollLock";

// The drag thresholds are the log sheet's (LogDialog.tsx, useSheetDismissDrag).
/** A press becomes a drag once it moves this far, more up/down than sideways. */
const DRAG_START_PX = 8;
/** Dragged further than this (CSS px, up or down), the lightbox closes on release. */
const SWIPE_CLOSE_PX = 90;
/** ...or on a flick this fast (px/ms) the same way, once past FLICK_MIN_PX. */
const FLICK_PX_PER_MS = 0.5;
const FLICK_MIN_PX = 24;
/** The open/close motion. */
const MOTION_MS = 220;
const MOTION_EASE = "cubic-bezier(.2,.8,.2,1)";
/** A short drag springs back as the log sheet does. */
const SPRING_BACK = "transform .2s cubic-bezier(.32,.72,0,1)";

/**
 * The show / season page's header poster, tappable: it opens the poster in
 * a lightbox (a labelled modal dialog): the page dimmed, the poster as large
 * as fits with safe-area margins (2:3), growing from where it sat (reduced
 * motion: a plain fade). The poster already on the page (the optimizer's
 * small copy, in the browser cache) shows at once; `largeUrl` (TMDB's w780,
 * loaded straight from TMDB's CDN, not through tvlog's image optimizer)
 * fades in over it once it has loaded, in the same box: no flash, no
 * layout shift.
 *
 * Closes on a tap on the backdrop or the poster, the close button, Escape,
 * a swipe up or down, or Back (the open pushes a history entry: Back pops it
 * instead of leaving the page; closing any other way pops it). Focus stays
 * on the close button while open and returns to the poster after. The page
 * doesn't scroll behind it (useScrollLock).
 *
 * A swipe: the poster follows the finger up or down, the dim lifting as it
 * goes. Released past the threshold (or flicked) it carries on the way it was
 * going: up, it shrinks back into the page's poster (above it); down, it
 * slides on off the bottom, fading, the dim fading with it. Short of the
 * threshold it springs back. Reduced motion: the poster fades where it was let
 * go.
 *
 * Press feedback: a slight dim and shrink on :active. iOS Safari only
 * applies :active to an element when some touchstart listener is registered
 * on it (or an ancestor), so the button carries a no-op one.
 */
export default function PosterLightbox({
  url,
  largeUrl,
  alt,
  box = HEADER_POSTER_BOX,
  sizes = "128px",
}: {
  url: string;
  largeUrl: string | null;
  alt: string;
  /** The page poster's box (size, radius, placeholder); the header's by default. */
  box?: string;
  sizes?: string;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={button}
        type="button"
        onClick={() => setOpen(true)}
        onTouchStart={() => {}}
        aria-label={`View poster: ${alt}`}
        aria-haspopup="dialog"
        className="shrink-0 rounded-md transition-[opacity,transform] duration-100 active:scale-[0.97] active:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 [-webkit-tap-highlight-color:transparent]"
        data-poster-lightbox-trigger
      >
        <Poster url={url} alt="" sizes={sizes} box={box} priority />
      </button>
      {open && (
        <Lightbox
          from={button.current}
          largeUrl={largeUrl}
          alt={alt}
          onClosed={() => {
            setOpen(false);
            button.current?.focus({ preventScroll: true });
          }}
        />
      )}
    </>
  );
}

function Lightbox({
  from,
  largeUrl,
  alt,
  onClosed,
}: {
  from: HTMLElement | null;
  largeUrl: string | null;
  alt: string;
  onClosed: () => void;
}) {
  const dialog = useRef<HTMLDivElement>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);
  const [largeReady, setLargeReady] = useState(false);
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(false);
  const pushed = useRef(false);
  // The small poster the page already shows (its optimizer URL, cached).
  const small = (from?.querySelector("img") as HTMLImageElement | null)?.currentSrc || null;
  const reduced = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  useScrollLock(true, dialog);

  // Where the page's poster is, as a transform of the big frame: the frame
  // starts there and grows to its place (FLIP), and goes back there on close.
  // `dragY`: the frame is translated that far by a drag just now; the rect is
  // measured without it (else the target is off by the drag, and the poster
  // flies past the page's one).
  const fromTransform = useCallback(
    (dragY = 0): string | null => {
      const f = frame.current;
      if (!from || !f || reduced) return null;
      const a = from.getBoundingClientRect();
      const b = f.getBoundingClientRect();
      if (!b.width || !b.height) return null;
      return `translate(${a.left - b.left}px, ${a.top - (b.top - dragY)}px) scale(${a.width / b.width}, ${a.height / b.height})`;
    },
    [from, reduced],
  );

  useLayoutEffect(() => {
    const f = frame.current;
    const t = fromTransform();
    if (f && t) {
      f.style.transformOrigin = "0 0";
      f.style.transform = t;
      f.getBoundingClientRect();
      f.style.transition = `transform ${MOTION_MS}ms cubic-bezier(.2,.8,.2,1)`;
      f.style.transform = "";
    }
  }, [fromTransform]);

  const finish = useCallback(() => onClosed(), [onClosed]);

  // `swipe`: closed by a drag released `dy` px up (< 0) or down (> 0) from
  // its place. Up: back into the page's poster from there. Down: on off the
  // bottom of the screen, fading. Otherwise (a tap, the button, Escape,
  // Back): back into the page's poster from the middle.
  const close = useCallback(
    (viaHistory = false, swipe?: { dy: number }) => {
      if (closingRef.current) return;
      closingRef.current = true;
      setClosing(true);
      // Ours on the history stack: take it off (unless Back already did).
      if (pushed.current && !viaHistory) {
        pushed.current = false;
        history.back();
      }
      const f = frame.current;
      const bd = backdrop.current;
      const motion = `${MOTION_MS}ms ${MOTION_EASE}`;
      // The dim fades in step with the poster (the same time and curve).
      if (bd) {
        bd.style.transition = `opacity ${motion}`;
        bd.style.opacity = "0";
      }
      const dy = swipe?.dy ?? 0;
      const t = dy > 0 ? null : fromTransform(dy);
      if (f && dy > 0 && !reduced) {
        const top = f.getBoundingClientRect().top;
        f.style.transition = `transform ${motion}, opacity ${motion}`;
        f.style.transform = `translateY(${dy + Math.max(0, window.innerHeight - top)}px)`;
        f.style.opacity = "0";
      } else if (f && t) {
        f.style.transition = `transform ${motion}`;
        f.style.transformOrigin = "0 0";
        f.style.transform = t;
      } else if (f && reduced) {
        // Where it is (a drag may have moved it): a plain fade.
        f.style.transition = `opacity ${motion}`;
        f.style.opacity = "0";
      }
      setTimeout(finish, MOTION_MS);
    },
    [finish, fromTransform, reduced],
  );

  useEffect(() => {
    closeBtn.current?.focus({ preventScroll: true });
    // Back closes the lightbox, not the page.
    // Once per opening (an effect run twice, as React's dev mode does, must
    // not leave a second entry behind).
    try {
      if (!(history.state as { tvlogLightbox?: boolean } | null)?.tvlogLightbox) {
        history.pushState({ ...(history.state ?? {}), tvlogLightbox: true }, "");
      }
      pushed.current = true;
    } catch {
      pushed.current = false;
    }
    const onPop = () => {
      if (!pushed.current) return;
      pushed.current = false;
      close(true);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        e.preventDefault();
        close();
      } else if (e.key === "Tab") {
        // The close button is the only stop: focus stays in the dialog.
        e.preventDefault();
        closeBtn.current?.focus();
      }
    };
    window.addEventListener("popstate", onPop);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("popstate", onPop);
      window.removeEventListener("keydown", onKey);
    };
  }, [close]);

  // Swipe up or down to close: the frame follows the finger; past the
  // threshold, or on a flick, it closes on the way it was going.
  const drag = useRef<{
    id: number;
    x: number;
    y: number;
    dy: number;
    lastY: number;
    lastT: number;
    v: number;
    active: boolean;
  } | null>(null);
  const setDim = (v: number) => dialog.current?.style.setProperty("--lb-dim", String(v));
  const onPointerDown = (e: React.PointerEvent) => {
    if (closingRef.current || (e.pointerType === "mouse" && e.button !== 0)) return;
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, dy: 0, lastY: e.clientY, lastT: e.timeStamp, v: 0, active: false };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    const f = frame.current;
    if (!d || d.id !== e.pointerId || !f || closingRef.current) return;
    const dy = e.clientY - d.y;
    if (!d.active) {
      if (Math.abs(dy) <= DRAG_START_PX || Math.abs(dy) <= Math.abs(e.clientX - d.x)) return;
      d.active = true;
      try {
        dialog.current?.setPointerCapture(d.id);
      } catch {
        // Not a live pointer (a synthetic event): the dialog still gets its moves.
      }
      f.style.transition = "none";
      f.style.animation = "none";
      if (backdrop.current) backdrop.current.style.transition = "none";
    }
    const dt = e.timeStamp - d.lastT;
    if (dt > 0) {
      d.v = (e.clientY - d.lastY) / dt;
      d.lastY = e.clientY;
      d.lastT = e.timeStamp;
    }
    d.dy = dy;
    f.style.transform = `translateY(${dy}px)`;
    setDim(Math.max(0.3, 1 - Math.abs(dy) / 400));
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    const f = frame.current;
    if (!f) return;
    if (dialog.current?.hasPointerCapture(d.id)) dialog.current.releasePointerCapture(d.id);
    if (d.active) {
      e.preventDefault();
      const flicked = Math.abs(d.v) > FLICK_PX_PER_MS && Math.abs(d.dy) > FLICK_MIN_PX && Math.sign(d.v) === Math.sign(d.dy);
      if (Math.abs(d.dy) > SWIPE_CLOSE_PX || flicked) {
        close(false, { dy: d.dy });
        return;
      }
      // A short drag: spring back, and it was not a tap.
      f.style.transition = SPRING_BACK;
      f.style.transform = "";
      if (backdrop.current) backdrop.current.style.transition = "opacity .2s cubic-bezier(.32,.72,0,1)";
      setDim(1);
      return;
    }
    // A tap anywhere (backdrop or poster) closes; the close button handles its own.
    if (!(e.target as Element).closest("[data-lightbox-close]")) close();
  };
  const onPointerCancel = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    if (!d.active || closingRef.current || !frame.current) return;
    frame.current.style.transition = SPRING_BACK;
    frame.current.style.transform = "";
    setDim(1);
  };

  return createPortal(
    <div
      ref={dialog}
      role="dialog"
      aria-modal="true"
      aria-label={alt}
      data-poster-lightbox={closing ? "closing" : "open"}
      className="fixed inset-0 z-[100] touch-none select-none [-webkit-touch-callout:none]"
      style={{ ["--lb-dim" as string]: "1" }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
    >
      <div
        ref={backdrop}
        aria-hidden
        className="absolute inset-0 bg-black/90 transition-opacity duration-200"
        style={{
          opacity: "var(--lb-dim)",
          animation: reduced ? undefined : "sheetBackdrop .2s ease-out",
        }}
      />
      <div className="absolute inset-0 flex items-center justify-center px-4 pb-[max(16px,env(safe-area-inset-bottom))] pt-[max(16px,env(safe-area-inset-top))]">
        <div
          ref={frame}
          className="relative aspect-[2/3] w-[min(100%,calc((100dvh-32px-env(safe-area-inset-top)-env(safe-area-inset-bottom))*2/3))] overflow-hidden rounded-lg bg-raised shadow-2xl"
          style={{
            opacity: reduced && closing ? 0 : undefined,
            transition: reduced ? "opacity 200ms" : undefined,
            animation: reduced ? "sheetBackdrop .2s ease-out" : undefined,
          }}
        >
          {small && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={small} alt="" draggable={false} className="absolute inset-0 h-full w-full object-cover" />
          )}
          {largeUrl && (
            // Straight from TMDB's CDN (not the optimizer): no load on tvlog.
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={largeUrl}
              alt={alt}
              draggable={false}
              decoding="async"
              onLoad={() => setLargeReady(true)}
              className="absolute inset-0 h-full w-full object-cover transition-opacity duration-200"
              style={{ opacity: largeReady ? 1 : 0 }}
              data-lightbox-large={largeReady ? "loaded" : "loading"}
            />
          )}
        </div>
      </div>
      <button
        ref={closeBtn}
        type="button"
        data-lightbox-close
        onClick={() => close()}
        aria-label="Close"
        className="absolute right-[max(8px,env(safe-area-inset-right))] top-[max(8px,env(safe-area-inset-top))] flex h-11 w-11 items-center justify-center rounded-full text-gray-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
        style={{ opacity: closing ? 0 : 1, transition: "opacity 150ms" }}
      >
        <span className="flex h-8 w-8 items-center justify-center rounded-full bg-black/55">
          <CloseIcon className="h-4 w-4" strokeWidth={2.25} />
        </span>
      </button>
    </div>,
    document.body,
  );
}
