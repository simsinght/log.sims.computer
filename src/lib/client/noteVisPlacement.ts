"use client";

/**
 * Where the log sheet puts the note's Public / Friends / Private control.
 * The default is "menu": a line above the note's text ("Note", then
 * "Visibility" and a compact "Public ⌄" that opens the three words in
 * place), from the first character on. Two switches stay for comparing:
 * `?vis=inline` (the three words on that line) and `?vis=row` (the old line
 * under the text, hidden while writing). Only a `?vis=` in the URL changes
 * it; that value is kept for the tab in sessionStorage so it survives moving
 * between pages (`?vis=menu` goes back to the default). With nothing in the
 * URL or the tab, or any other value, it is "menu".
 */
export type NoteVisPlacement = "row" | "menu" | "inline";

const KEY = "tvlog:vis";

export function noteVisPlacement(): NoteVisPlacement {
  try {
    const param = new URLSearchParams(window.location.search).get("vis");
    if (param !== null) sessionStorage.setItem(KEY, param);
    const v = param ?? sessionStorage.getItem(KEY);
    return v === "row" || v === "inline" ? v : "menu";
  } catch {
    return "menu";
  }
}
