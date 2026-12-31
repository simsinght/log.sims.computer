"use client";

/**
 * Two design switches on the sign-in screen, for comparing on a phone:
 *  - `?signin=` how the screen says which accounts work: "info" (the
 *    default; a small (i) inside the field's right edge that opens a short
 *    note under it) or "line" (no button; the same note as a quiet line
 *    always under the field).
 *  - `?ph=` the field's placeholder, after the "@": "name" (the default,
 *    "your handle"), "bsky" ("name.bsky.social") or "both"
 *    ("name.bsky.social or your domain").
 * Like `?vis=` (noteVisPlacement.ts): only a value in the URL changes it,
 * and that value is kept for the tab in sessionStorage; any other value, or
 * none, is the default.
 */
export type SigninInfo = "info" | "line";
export type SigninPlaceholder = "name" | "bsky" | "both";

export const SIGNIN_PLACEHOLDERS: Record<SigninPlaceholder, string> = {
  name: "your handle",
  bsky: "name.bsky.social",
  both: "name.bsky.social or your domain",
};

function sticky(param: string, key: string): string | null {
  try {
    const v = new URLSearchParams(window.location.search).get(param);
    if (v !== null) sessionStorage.setItem(key, v);
    return v ?? sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

export function signinInfo(): SigninInfo {
  return sticky("signin", "tvlog:signin") === "line" ? "line" : "info";
}

export function signinPlaceholder(): SigninPlaceholder {
  const v = sticky("ph", "tvlog:ph");
  return v === "bsky" || v === "both" ? v : "name";
}
