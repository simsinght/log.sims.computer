"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { HEADER_POSTER_BOX, Poster } from "@/components/ui/Poster";
import { CloseIcon } from "@/components/ui/icons/CloseIcon";
import { useScrollLock } from "@/lib/useScrollLock";

/** Dragged down further than this (CSS px), the lightbox closes on release. */
const SWIPE_CLOSE_PX = 90;
/** The open/close motion. */
const MOTION_MS = 220;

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
 * a downward swipe, or Back (the open pushes a history entry: Back pops it
 * instead of leaving the page; closing any other way pops it). Focus stays
 * on the close button while open and returns to the poster after. The page
 * doesn't scroll behind it (useScrollLock).
 *
 * Press feedback: a slight dim and shrink on :active. iOS Safari only
 * applies :active to an element when some touchstart listener is registered
 * on it (or an ancestor), so the button carries a no-op one.
 */
export default function PosterLightbox({
  url,
  largeUrl,
  alt,
}: {
  url: string;
  largeUrl: string | null;
  alt: string;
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
        <Poster url={url} alt="" sizes="128px" box={HEADER_POSTER_BOX} priority />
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
  const fromTransform = useCallback((): string | null => {
    const f = frame.current;
    if (!from || !f || reduced) return null;
    const a = from.getBoundingClientRect();
    const b = f.getBoundingClientRect();
    if (!b.width || !b.height) return null;
    return `translate(${a.left - b.left}px, ${a.top - b.top}px) scale(${a.width / b.width}, ${a.height / b.height})`;
  }, [from, reduced]);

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

  const close = useCallback(
    (viaHistory = false) => {
      if (closingRef.current) return;
      closingRef.current = true;
      setClosing(true);
      // Ours on the history stack: take it off (unless Back already did).
      if (pushed.current && !viaHistory) {
        pushed.current = false;
        history.back();
      }
      const f = frame.current;
      const t = fromTransform();
      if (f && t) {
        f.style.transition = `transform ${MOTION_MS}ms cubic-bezier(.2,.8,.2,1)`;
        f.style.transformOrigin = "0 0";
        f.style.transform = t;
      }
      setTimeout(finish, MOTION_MS);
    },
    [finish, fromTransform],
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

  // Swipe down to close: the frame follows the finger; past the threshold it closes.
  const drag = useRef<{ y: number; dy: number; id: number } | null>(null);
  const onPointerDown = (e: React.PointerEvent) => {
    if (closingRef.current || (e.pointerType === "mouse" && e.button !== 0)) return;
    drag.current = { y: e.clientY, dy: 0, id: e.pointerId };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    const f = frame.current;
    if (!d || d.id !== e.pointerId || !f) return;
    d.dy = Math.max(0, e.clientY - d.y);
    if (d.dy > 4) {
      f.style.transition = "";
      f.style.transform = `translateY(${d.dy}px)`;
      if (dialog.current) dialog.current.style.setProperty("--lb-dim", String(Math.max(0.3, 1 - d.dy / 400)));
    }
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    const f = frame.current;
    if (!d || !f) return;
    if (d.dy >= SWIPE_CLOSE_PX) {
      close();
      return;
    }
    if (d.dy > 4) {
      // A short drag: spring back, and it was not a tap.
      f.style.transition = `transform ${MOTION_MS}ms ease-out`;
      f.style.transform = "";
      dialog.current?.style.setProperty("--lb-dim", "1");
      e.preventDefault();
      return;
    }
    // A tap anywhere (backdrop or poster) closes; the close button handles its own.
    if (!(e.target as Element).closest("[data-lightbox-close]")) close();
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
      onPointerCancel={() => {
        drag.current = null;
        if (frame.current) frame.current.style.transform = "";
      }}
    >
      <div
        aria-hidden
        className="absolute inset-0 bg-black/90 transition-opacity duration-200"
        style={{
          opacity: closing ? 0 : "var(--lb-dim)",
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
