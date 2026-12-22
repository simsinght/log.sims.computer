"use client";

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { isProduction } from "@/lib/config";

// After focus leaves the fields, the longest a sheet waits for the
// keyboard to report itself gone before settling anyway.
const KEYBOARD_SETTLE_MS = 400;
// After focus leaves the fields the sheet rides down with the keyboard over
// this long, iOS's sheet curve.
const KEYBOARD_LEAVE_MS = 250;

export interface SheetKeyboard {
  inset: number;
  visible: number;
  resized: number;
  leaving: boolean;
}

/**
 * A bottom sheet's handling of the on-screen keyboard (moved here unchanged
 * from the log sheet, which uses it, as does the rating sheet): measures the
 * keyboard from the visual and layout viewports while a text field has
 * focus, keeps the panel's content above it (padding and a height cap on
 * `panelRef`), and rides the sheet down with it when it goes. Returns the
 * measure (null: no keyboard) and `keyboardUp` (a keyboard is up and focus
 * is still in a field).
 */
export function useSheetKeyboard(panelRef: RefObject<HTMLDivElement | null>): {
  keyboard: SheetKeyboard | null;
  keyboardUp: boolean;
} {
  // The keyboard can show up two ways: over the page (the visual viewport
  // shrinks inside an unchanged layout viewport: Safari's tab), or by the
  // layout viewport itself shrinking (seen on iOS 27 home-screen apps, where
  // the old measure alone read no keyboard at all). `inset` is the part over
  // the layout viewport (padding); `resized` is how much the layout viewport
  // shrank since a text field took focus (measured against its height with
  // nothing being typed into). Either way, more than 120pt is a keyboard.
  // `leaving`: focus has left the fields: the keyboard is going (or gone,
  // not yet reported). The sheet is already laid out for no keyboard then.
  const [keyboard, setKeyboard] = useState<SheetKeyboard | null>(null);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    let frame = 0;
    let fullHeight = window.innerHeight;
    let fullWidth = window.innerWidth;
    const typing = () => {
      const el = document.activeElement;
      return el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && el.type !== "checkbox");
    };
    // A keyboard "session": from a text field's keyboard covering more than
    // 120pt until, after focus has left the fields, both measures are back
    // to (near) zero for two frames in a row, or KEYBOARD_SETTLE_MS have
    // passed. In between the sheet follows the keyboard's actual height,
    // also while it slides away, so nothing jumps when the session ends.
    // Assumed order on iOS: blur first, then the viewport's resize events
    // (late, often several during the slide); hence the frame-by-frame
    // watch after blur and the timeout if they never come.
    const session = { on: false, zeroFrames: 0, leftAt: 0 };
    // Development only, `?kbdebug` in the URL: a live readout of the raw
    // numbers, to see on a phone which signal lags after the keyboard goes.
    const debug =
      !isProduction() && new URLSearchParams(window.location.search).has("kbdebug")
        ? Object.assign(document.body.appendChild(document.createElement("pre")), {
            style:
              "position:fixed;top:env(safe-area-inset-top);left:4px;z-index:200;margin:0;padding:4px;font:10px/1.3 monospace;color:#9f9;background:rgba(0,0,0,.75);pointer-events:none",
          })
        : null;
    const measure = () => {
      frame = 0;
      // Pinch-zoomed: leave it where it is rather than chase the zoom.
      if (vv.scale > 1.01) return;
      const t = typing();
      // The layout height with no keyboard: taken while nothing is being
      // typed into and no keyboard session is under way (and again after a
      // rotation); during one it only ever grows.
      if ((!t && !session.on) || window.innerWidth !== fullWidth) {
        fullHeight = window.innerHeight;
        fullWidth = window.innerWidth;
      } else if (window.innerHeight > fullHeight) {
        fullHeight = window.innerHeight;
      }
      const inset = Math.max(0, Math.round(window.innerHeight - (vv.height + vv.offsetTop)));
      const resized = Math.max(0, Math.round(fullHeight - window.innerHeight));
      const visible = Math.round(vv.height);
      if (debug) {
        debug.textContent = `innerH ${window.innerHeight} full ${fullHeight}\nvv.h ${vv.height.toFixed(1)} vv.top ${vv.offsetTop.toFixed(1)}\ninset ${inset} resized ${resized} typing ${t}\nsession ${session.on} since blur ${session.leftAt ? Math.round(performance.now() - session.leftAt) : "-"}ms`;
      }
      if (!session.on) {
        if (!(t && inset + resized > 120)) {
          setKeyboard(null);
          return;
        }
        session.on = true;
        session.zeroFrames = 0;
        session.leftAt = 0;
      }
      if (t) session.leftAt = 0;
      else if (!session.leftAt) session.leftAt = performance.now();
      session.zeroFrames = inset + resized <= 2 ? session.zeroFrames + 1 : 0;
      const gone = !t && session.zeroFrames >= 2;
      const timedOut = !t && performance.now() - session.leftAt > KEYBOARD_SETTLE_MS;
      if (gone || timedOut) {
        session.on = false;
        session.zeroFrames = 0;
        session.leftAt = 0;
        fullHeight = window.innerHeight;
        setKeyboard(null);
        return;
      }
      const leaving = !t;
      setKeyboard((prev) =>
        prev && prev.inset === inset && prev.visible === visible && prev.resized === resized && prev.leaving === leaving
          ? prev
          : { inset, visible, resized, leaving },
      );
      // Focus has left the fields: watch every frame until it settles.
      if (!t) schedule();
    };
    function schedule() {
      if (!frame) frame = requestAnimationFrame(measure);
    }
    // The layout viewport growing back after the keyboard: re-pin the sheet
    // to the screen's bottom right away, in this frame (the measure above
    // runs a frame later, which showed as the sheet dipping below the edge
    // for a frame or two).
    function onWindowResize() {
      const panel = panelRef.current;
      if (panel && session.on && !typing()) {
        const resized = Math.max(0, Math.round(fullHeight - window.innerHeight));
        panel.style.marginBottom = resized ? `-${resized}px` : "";
      }
      schedule();
    }
    vv.addEventListener("resize", schedule);
    vv.addEventListener("scroll", schedule);
    window.addEventListener("resize", onWindowResize);
    window.addEventListener("focusin", schedule);
    window.addEventListener("focusout", schedule);
    schedule();
    return () => {
      if (frame) cancelAnimationFrame(frame);
      vv.removeEventListener("resize", schedule);
      vv.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", onWindowResize);
      window.removeEventListener("focusin", schedule);
      window.removeEventListener("focusout", schedule);
      debug?.remove();
    };
  }, [panelRef]);

  // With the keyboard up the panel stays anchored to the bottom of the
  // screen, its surface running on behind the keyboard and its accessory bar
  // (so the page never shows through them), while its content sits above
  // them: bottom padding of the keyboard's height, and a cap that keeps the
  // content inside the visible area with a small gap at the top.
  //
  // Once focus leaves the fields (blur comes first on iOS; the viewport
  // reports the keyboard going only later, in steps, or not at all) the
  // sheet takes its final layout at once: no keyboard padding, and if the
  // layout viewport is still shrunk, pinned to the screen's real bottom by
  // a negative margin that follows it growing back. Its footer is then
  // already in its resting place, so nothing waits for the viewport and
  // nothing is drawn mid-screen; the sheet just rides down from where it
  // was over KEYBOARD_LEAVE_MS, with the keyboard.
  const keyboardUp = keyboard !== null && !keyboard.leaving;
  const wasLeaving = useRef(false);
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    // Marks a keyboard session (also while it leaves) for the surface that
    // carries on below the panel (.sheet-panel[data-keyboard], globals.css).
    panel.toggleAttribute("data-keyboard", keyboard !== null);
    if (!keyboard) {
      panel.style.paddingBottom = "";
      panel.style.maxHeight = "";
      panel.style.marginBottom = "";
      wasLeaving.current = false;
      return;
    }
    if (keyboard.leaving) {
      // How far above its final place the content sat.
      const lift = keyboard.inset + keyboard.resized;
      panel.style.paddingBottom = "";
      panel.style.maxHeight = "";
      panel.style.marginBottom = keyboard.resized ? `-${keyboard.resized}px` : "";
      if (!wasLeaving.current && lift > 0 && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        panel.animate([{ transform: `translateY(-${lift}px)` }, { transform: "translateY(0)" }], {
          duration: KEYBOARD_LEAVE_MS,
          easing: "cubic-bezier(.32,.72,0,1)",
        });
      }
      wasLeaving.current = true;
      return;
    }
    wasLeaving.current = false;
    // A layout viewport that shrank would leave the sheet's bottom at the
    // keyboard's top edge, with the page showing through the (translucent)
    // accessory bar and around the keyboard's rounded corners. On phones the
    // sheet instead runs on to the screen's real bottom (the negative margin
    // the leaving layout above uses too), so whatever is behind the keyboard
    // is always the sheet itself, however short the sheet is; the padding
    // keeps its content above the keyboard either way. (A centred dialog, sm
    // and up, is left where it is.)
    const below = keyboard.resized && !window.matchMedia("(min-width: 640px)").matches ? keyboard.resized : 0;
    panel.style.marginBottom = below ? `-${below}px` : "";
    panel.style.paddingBottom = `${keyboard.inset + below}px`;
    panel.style.maxHeight = `${keyboard.visible + keyboard.inset + below - 8}px`;
  }, [keyboard, panelRef]);
  return { keyboard, keyboardUp };
}
