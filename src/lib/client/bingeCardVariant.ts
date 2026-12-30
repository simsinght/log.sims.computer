"use client";

import { useSyncExternalStore } from "react";

/**
 * Where a home Activity card puts its binge word when it also has a label
 * ("Season 2", "Finished") or a count ("5 eps"). Prototype switches to
 * compare on the phone (the log sheet's ?vis= pattern: the query value is
 * kept for the tab in sessionStorage; `?bcard=lead` goes back):
 *  - "lead" (the default): the word leads what they did, "binged Season 2".
 *  - "a": the label first, then the word, "Season 2 · binged".
 *  - "b": the word on the picture, at its foot on the right; the line is
 *    the person and "Season 2".
 *  - "d2": two lines: the person and the word, then what under the name
 *    ("5 eps", "Season 2", "Seasons 1–3", "Finished"), in the line every
 *    run card keeps empty; "d2x": that second line at the card's edge;
 *    "d2f": as d2, with nothing on it for "Finished" (the word says it).
 *  - "e1": one line; the word takes the place of "Finished" ("Mo binged"),
 *    and leads a season label ("binged Season 2").
 * Plain runs say "binged 5 eps" in lead and e1; a, b and d place it as they place a label.
 * Server render and hydration always use "lead"; the switch applies right after.
 */
export type BingeCardVariant = "lead" | "a" | "b" | "d2" | "d2x" | "d2f" | "e1";

const KEY = "tvlog:bcard";
const VARIANTS: readonly BingeCardVariant[] = ["lead", "a", "b", "d2", "d2x", "d2f", "e1"];

function read(): BingeCardVariant {
  try {
    const param = new URLSearchParams(window.location.search).get("bcard");
    if (param !== null) sessionStorage.setItem(KEY, param);
    const v = param ?? sessionStorage.getItem(KEY);
    return VARIANTS.includes(v as BingeCardVariant) ? (v as BingeCardVariant) : "lead";
  } catch {
    return "lead";
  }
}

const subscribe = () => () => {};

export function useBingeCardVariant(): BingeCardVariant {
  return useSyncExternalStore(subscribe, read, () => "lead");
}
