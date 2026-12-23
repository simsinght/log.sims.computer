"use client";

/**
 * Keyboard diagnostics for bottom sheets, for a phone nobody can attach a
 * debugger to. Off unless the URL has `?kbdebug=1` or `?kbdebug=2` (kept for
 * the tab in sessionStorage; `?kbdebug=0` turns it off). Inert otherwise.
 *
 *  1: while a sheet is open, loud layer colours (html red, body blue, the
 *     panel's tail green, theme-color magenta; globals.css `.kbdebug-1`)
 *     in place of the sheet-open canvas colour, plus the readout.
 *  2: the readout only, with the normal colours.
 *
 * The readout is a small monospace block at the top of the panel, written by
 * useSheetKeyboard on the events it already measures on.
 */
const KEY = "tvlog:kbdebug";

export function kbDebugMode(): 0 | 1 | 2 {
  try {
    const param = new URLSearchParams(window.location.search).get("kbdebug");
    if (param !== null) sessionStorage.setItem(KEY, param);
    const v = param ?? sessionStorage.getItem(KEY);
    return v === "1" ? 1 : v === "2" ? 2 : 0;
  } catch {
    return 0;
  }
}

/** Mode 1's colours on <html> (and theme-color) while a sheet is open; returns the undo. */
export function kbDebugColours(): () => void {
  if (kbDebugMode() !== 1) return () => {};
  const html = document.documentElement;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  const theme = meta?.content;
  html.classList.add("kbdebug-1");
  if (meta) meta.content = "#ff00ff";
  return () => {
    html.classList.remove("kbdebug-1");
    if (meta && theme !== undefined) meta.content = theme;
  };
}

/** The readout inside `panel` (modes 1 and 2), or null; called without fields it redraws the last ones. */
export function kbDebugReadout(panel: HTMLElement | null): ((fields?: Record<string, unknown>) => void) | null {
  if (!panel || kbDebugMode() === 0) return null;
  const pre = document.createElement("pre");
  pre.dataset.kbdebug = "";
  pre.style.cssText =
    "position:absolute;top:2px;left:4px;z-index:5;margin:0;padding:2px 4px;font:9px/1.25 ui-monospace,monospace;color:#9f9;background:rgba(0,0,0,.8);pointer-events:none;white-space:pre";
  panel.style.position = "relative";
  panel.appendChild(pre);
  let last: Record<string, unknown> = {};
  return (fields = last) => {
    if (!pre.isConnected) return;
    last = fields;
    const r = panel.getBoundingClientRect();
    const vv = window.visualViewport;
    const all: Record<string, unknown> = {
      mode: kbDebugMode(),
      innerH: window.innerHeight,
      vvH: vv?.height.toFixed(1),
      vvTop: vv?.offsetTop.toFixed(1),
      vvPageTop: vv?.pageTop.toFixed(1),
      scrollY: window.scrollY,
      docClientH: document.documentElement.clientHeight,
      panel: `${r.top.toFixed(0)}..${r.bottom.toFixed(0)}`,
      standalone: (navigator as Navigator & { standalone?: boolean }).standalone,
      ...fields,
    };
    const cells = Object.entries(all).map(([k, v]) => `${k} ${v}`);
    pre.textContent = cells.map((c, i) => (i % 2 ? `  ${c}\n` : c)).join("");
  };
}
