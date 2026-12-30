"use client";

/**
 * Where the log sheet puts the note's Public / Friends / Private control: a
 * design switch to try the options on a phone. `?vis=menu` (a compact
 * "Public ⌄" above the note's text, opening a small menu) or `?vis=inline`
 * (the three words above the text); kept for the tab in sessionStorage, so
 * it survives moving between pages; `?vis=row` (or any other value) is
 * today's line under the text, the default.
 */
export type NoteVisPlacement = "row" | "menu" | "inline";

const KEY = "tvlog:vis";

export function noteVisPlacement(): NoteVisPlacement {
  try {
    const param = new URLSearchParams(window.location.search).get("vis");
    if (param !== null) sessionStorage.setItem(KEY, param);
    const v = param ?? sessionStorage.getItem(KEY);
    return v === "menu" || v === "inline" ? v : "row";
  } catch {
    return "row";
  }
}
