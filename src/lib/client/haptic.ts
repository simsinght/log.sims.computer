/**
 * A light tap of haptic feedback, where the platform gives the web one.
 *
 *  - Android (and anything with the Vibration API): navigator.vibrate(10).
 *  - iOS Safari / the installed app (no Vibration API): toggling a native
 *    switch (`<input type="checkbox" switch>`, iOS 17.4+) plays the system
 *    switch haptic, so a hidden one is toggled through its label. WebKit may
 *    only play it inside a user-activation window (a tap's release, a key
 *    press); called from a timer while a finger is held down, it may be
 *    silent. Only a real iPhone can tell.
 *  - Anything else: nothing.
 *
 * Never throws, never visible, never focusable, hidden from assistive tech.
 * The hidden label carries data-haptic so click-swallowing code can let its
 * click through (a prevented click would not toggle the switch).
 */

let label: HTMLLabelElement | null = null;

function switchLabel(): HTMLLabelElement | null {
  if (label && label.isConnected) return label;
  if (typeof document === "undefined" || !document.body) return null;
  const input = document.createElement("input");
  input.type = "checkbox";
  input.setAttribute("switch", "");
  input.tabIndex = -1;
  input.setAttribute("aria-hidden", "true");
  label = document.createElement("label");
  label.setAttribute("aria-hidden", "true");
  label.setAttribute("data-haptic", "");
  label.style.cssText =
    "position:fixed;left:-9999px;top:0;width:1px;height:1px;overflow:hidden;opacity:0;pointer-events:none;";
  label.appendChild(input);
  document.body.appendChild(label);
  return label;
}

export function haptic(): void {
  try {
    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
      navigator.vibrate(10);
      return;
    }
    const l = switchLabel();
    if (!l) return;
    // Keep focus where it is: a label click can move it to the input.
    const had = document.activeElement as HTMLElement | null;
    l.click();
    const input = l.querySelector("input");
    if (document.activeElement === input) {
      if (had && had !== document.body) had.focus({ preventScroll: true });
      else input?.blur();
    }
  } catch {
    // no haptics here
  }
}
